"""Persistent 12-core (3 cols x 4 cores) AMD Phoenix NPU coprocessor via SharedMemory."""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import sys
from dataclasses import dataclass
from multiprocessing.shared_memory import SharedMemory
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
MODELS_DIR = ROOT_DIR / "models"
XRT_DIR = ROOT_DIR / ".xrt-sdk" / "xrt"

GEMM_M = 256
GEMM_K = 768
GEMM_N = 768
TILE_M = 32
TILE_K = 64
TILE_N = 64
N_CORES_PER_COL = 4
MAX_NPU_COLS = 3
N_HEADS = 12
HEAD_DIM = 64

VISION_TOKENS = 197
TEXT_DIM = 768
EMBED_DIM = 512

# Double-buffered SharedMemory layout (all float32)
VISION_SLOT_BYTES = VISION_TOKENS * TEXT_DIM * 4
VISION_SLOT0_OFFSET = 0
VISION_SLOT1_OFFSET = VISION_SLOT_BYTES
TEXT_IN_OFFSET = 2 * VISION_SLOT_BYTES
TEXT_IN_BYTES = TEXT_DIM * 4
EMBED_SLOT0_OFFSET = TEXT_IN_OFFSET + TEXT_IN_BYTES
EMBED_SLOT_BYTES = EMBED_DIM * 4
EMBED_SLOT1_OFFSET = EMBED_SLOT0_OFFSET + EMBED_SLOT_BYTES
SHM_TOTAL_BYTES = EMBED_SLOT1_OFFSET + EMBED_SLOT_BYTES


def _find_kipudrv_dir() -> Path:
    repo = Path(r"C:\Windows\System32\DriverStore\FileRepository")
    matches = sorted(
        (p for p in repo.glob("kipudrv.inf_amd64_*") if p.is_dir()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not matches:
        raise FileNotFoundError("kipudrv.inf_amd64_* driver directory not found")
    return matches[0]


def _setup_xrt_runtime() -> None:
    drv = _find_kipudrv_dir()
    xrt_bin = XRT_DIR / "bin"
    xrt_py = XRT_DIR / "python"
    for d in (drv, XRT_DIR, xrt_bin):
        if d.is_dir():
            os.environ["PATH"] = str(d) + os.pathsep + os.environ.get("PATH", "")
            if hasattr(os, "add_dll_directory"):
                os.add_dll_directory(str(d))
    if str(xrt_py) not in sys.path:
        sys.path.insert(0, str(xrt_py))


@dataclass
class _LayerWeights:
    ln1_w: Any
    ln1_b: Any
    ln1_eps: float
    q_bo: Any
    q_b: Any
    k_bo: Any
    k_b: Any
    v_bo: Any
    v_b: Any
    q_scale: float
    k_scale: float
    out_bo: Any
    out_b: Any
    ln2_w: Any
    ln2_b: Any
    ln2_eps: float
    fc1_bos: list[Any]
    fc1_b: Any
    qg_coeff: float
    fc2_bos: list[Any]
    fc2_b: Any


class _ColumnSlot:
    """One 4-core NPU1Col1 hardware context with preallocated XRT A/C buffers."""

    def __init__(self, dev: Any, xcl: Any, kname: str, insts_bytes: bytes, pyxrt: Any, np: Any):
        self.pyxrt = pyxrt
        self.np = np
        self.ctx = pyxrt.hw_context(dev, xcl.get_uuid())
        self.kern = pyxrt.kernel(self.ctx, kname)
        self.insts_len = len(insts_bytes)

        self.bo_insts = pyxrt.bo(
            dev, self.insts_len, pyxrt.bo.cacheable, self.kern.group_id(1)
        )
        self.bo_insts.write(insts_bytes, 0)
        self.bo_insts.sync(pyxrt.xclBOSyncDirection.XCL_BO_SYNC_BO_TO_DEVICE)

        self.bo_a = pyxrt.bo(
            dev, GEMM_M * GEMM_K * 2, pyxrt.bo.host_only, self.kern.group_id(3)
        )
        self.bo_c = pyxrt.bo(
            dev, GEMM_M * GEMM_N * 4, pyxrt.bo.host_only, self.kern.group_id(5)
        )

        self.run = pyxrt.run(self.kern)
        self.run.set_arg(0, 3)
        self.run.set_arg(1, self.bo_insts)
        self.run.set_arg(2, self.insts_len)
        self.run.set_arg(3, self.bo_a)
        self.run.set_arg(5, self.bo_c)

        self._c_bytes = GEMM_M * GEMM_N * 4
        self._n_blk = GEMM_M // (N_CORES_PER_COL * TILE_M)
        self._n_tiles_n = GEMM_N // TILE_N
        self._a_bf16 = np.zeros((GEMM_M, GEMM_K), dtype=np.uint16)

    def _f32_to_bf16_u16(self, arr_f32: Any) -> Any:
        """Vectorized float32 -> bfloat16 uint16 bits."""
        np = self.np
        u32 = np.ascontiguousarray(arr_f32, dtype=np.float32).view(np.uint32)
        return ((u32 + 0x7FFF + ((u32 >> 16) & 1)) >> 16).astype(np.uint16)

    def _prepare_a(self, rows_f32: Any) -> None:
        np = self.np
        n_rows = rows_f32.shape[0]
        self._a_bf16.fill(0)
        self._a_bf16[:n_rows, :] = self._f32_to_bf16_u16(rows_f32)
        self.bo_a.write(self._a_bf16.view(np.uint8), 0)
        self.bo_a.sync(self.pyxrt.xclBOSyncDirection.XCL_BO_SYNC_BO_TO_DEVICE)

    def exec_prepared(self, bo_b: Any, valid_rows: int, valid_cols: int) -> Any:
        np = self.np
        self.run.set_arg(4, bo_b)
        self.run.start()
        state = self.run.wait()
        if state != self.pyxrt.ert_cmd_state.ERT_CMD_STATE_COMPLETED:
            raise RuntimeError(f"NPU execution failed with state: {state}")

        self.bo_c.sync(self.pyxrt.xclBOSyncDirection.XCL_BO_SYNC_BO_FROM_DEVICE)
        raw = np.frombuffer(self.bo_c.read(self._c_bytes, 0), dtype=np.float32)
        detiled = (
            raw.reshape(
                self._n_blk,
                self._n_tiles_n,
                N_CORES_PER_COL,
                TILE_M // 4,
                TILE_N // 4,
                4,
                4,
            )
            .transpose(0, 2, 3, 5, 1, 4, 6)
            .reshape(GEMM_M, GEMM_N)
        )
        return np.ascontiguousarray(detiled[:valid_rows, :valid_cols])

    def exec_gemm(
        self, rows_f32: Any, bo_b: Any, valid_rows: int, valid_cols: int, _ml_dtypes: Any = None
    ) -> Any:
        self._prepare_a(rows_f32)
        return self.exec_prepared(bo_b, valid_rows, valid_cols)

    def close(self) -> None:
        self.run = None
        self.bo_a = None
        self.bo_c = None
        self.bo_insts = None
        self.kern = None
        self.ctx = None


class PhoenixNpuWorker:
    """Executes ViT layers 6..11 + projections across up to 3x4=12 AIE2 cores."""

    def __init__(self, shm_name: str) -> None:
        _setup_xrt_runtime()
        import ml_dtypes
        import numpy as np
        import pyxrt

        self.ml_dtypes = ml_dtypes
        self.np = np
        self.pyxrt = pyxrt

        xclbin_path = MODELS_DIR / "phoenix_gemm_4c.xclbin"
        insts_path = MODELS_DIR / "phoenix_gemm_4c_insts.bin"
        weights_path = MODELS_DIR / "npu_blocks_weights.npz"
        for req in (xclbin_path, insts_path, weights_path):
            if not req.exists():
                raise FileNotFoundError(f"Missing NPU artifact: {req}")

        self.shm = SharedMemory(name=shm_name, create=False)
        self.vision_slots = [
            np.ndarray(
                (VISION_TOKENS, TEXT_DIM), dtype=np.float32, buffer=self.shm.buf, offset=off
            )
            for off in (VISION_SLOT0_OFFSET, VISION_SLOT1_OFFSET)
        ]
        self.text_in_buf = np.ndarray(
            (TEXT_DIM,), dtype=np.float32, buffer=self.shm.buf, offset=TEXT_IN_OFFSET
        )
        self.embed_slots = [
            np.ndarray((EMBED_DIM,), dtype=np.float32, buffer=self.shm.buf, offset=off)
            for off in (EMBED_SLOT0_OFFSET, EMBED_SLOT1_OFFSET)
        ]

        self.dev = pyxrt.device(0)
        self.xcl = pyxrt.xclbin(str(xclbin_path))
        self.dev.register_xclbin(self.xcl)
        kname = self.xcl.get_kernels()[0].get_name()
        insts_bytes = insts_path.read_bytes()

        self.slots: list[_ColumnSlot] = []
        for _ in range(MAX_NPU_COLS):
            try:
                self.slots.append(
                    _ColumnSlot(self.dev, self.xcl, kname, insts_bytes, pyxrt, np)
                )
            except RuntimeError:
                break
        if not self.slots:
            raise RuntimeError("No free AMD NPU column available")

        self.n_cols = len(self.slots)
        self.n_cores = self.n_cols * N_CORES_PER_COL
        self._pool = concurrent.futures.ThreadPoolExecutor(max_workers=self.n_cols)

        w = np.load(weights_path)
        self.num_layers = int(w["num_layers"])
        self.subs_per_image = self.num_layers * 12 + 1
        self._weight_bos: list[Any] = []
        self.layers: list[_LayerWeights] = []

        for idx in range(self.num_layers):
            q_bo = self._alloc_b_bo(0, w[f"L{idx}_q_w"])
            k_bo = self._alloc_b_bo(1 % self.n_cols, w[f"L{idx}_k_w"])
            v_bo = self._alloc_b_bo(2 % self.n_cols, w[f"L{idx}_v_w"])
            out_bo = self._alloc_b_bo(0, w[f"L{idx}_out_w"])

            fc1_w = np.ascontiguousarray(w[f"L{idx}_fc1_w"], dtype=np.float32)
            fc2_w = np.ascontiguousarray(w[f"L{idx}_fc2_w"], dtype=np.float32)
            fc1_bos = [
                self._alloc_b_bo(j % self.n_cols, fc1_w[:, j * 768 : (j + 1) * 768])
                for j in range(4)
            ]
            fc2_bos = [
                self._alloc_b_bo(j % self.n_cols, fc2_w[j * 768 : (j + 1) * 768, :])
                for j in range(4)
            ]
            self.layers.append(
                _LayerWeights(
                    ln1_w=np.ascontiguousarray(w[f"L{idx}_ln1_w"], dtype=np.float32),
                    ln1_b=np.ascontiguousarray(w[f"L{idx}_ln1_b"], dtype=np.float32),
                    ln1_eps=float(w[f"L{idx}_ln1_eps"]),
                    q_bo=q_bo,
                    q_b=np.ascontiguousarray(w[f"L{idx}_q_b"], dtype=np.float32),
                    k_bo=k_bo,
                    k_b=np.ascontiguousarray(w[f"L{idx}_k_b"], dtype=np.float32),
                    v_bo=v_bo,
                    v_b=np.ascontiguousarray(w[f"L{idx}_v_b"], dtype=np.float32),
                    q_scale=float(w[f"L{idx}_q_scale"]),
                    k_scale=float(w[f"L{idx}_k_scale"]),
                    out_bo=out_bo,
                    out_b=np.ascontiguousarray(w[f"L{idx}_out_b"], dtype=np.float32),
                    ln2_w=np.ascontiguousarray(w[f"L{idx}_ln2_w"], dtype=np.float32),
                    ln2_b=np.ascontiguousarray(w[f"L{idx}_ln2_b"], dtype=np.float32),
                    ln2_eps=float(w[f"L{idx}_ln2_eps"]),
                    fc1_bos=fc1_bos,
                    fc1_b=np.ascontiguousarray(w[f"L{idx}_fc1_b"], dtype=np.float32),
                    qg_coeff=float(w[f"L{idx}_qg_coeff"]),
                    fc2_bos=fc2_bos,
                    fc2_b=np.ascontiguousarray(w[f"L{idx}_fc2_b"], dtype=np.float32),
                )
            )

        self.post_ln_w = np.ascontiguousarray(w["post_ln_weight"], dtype=np.float32)
        self.post_ln_b = np.ascontiguousarray(w["post_ln_bias"], dtype=np.float32)
        self.post_ln_eps = float(w["post_ln_eps"])

        vproj_pad = np.zeros((GEMM_K, GEMM_N), dtype=np.float32)
        vproj_pad[:, :EMBED_DIM] = np.ascontiguousarray(w["visual_proj_weight"], dtype=np.float32)
        self.bo_vproj = self._alloc_b_bo(0, vproj_pad)

        tproj_pad = np.zeros((GEMM_K, GEMM_N), dtype=np.float32)
        tproj_pad[:, :EMBED_DIM] = np.ascontiguousarray(w["text_proj_weight"], dtype=np.float32)
        self.bo_tproj = self._alloc_b_bo(0, tproj_pad)

    def _alloc_b_bo(self, slot_idx: int, mat_f32: Any) -> Any:
        np = self.np
        assert mat_f32.shape == (GEMM_K, GEMM_N), f"Unexpected weight shape: {mat_f32.shape}"
        b_bf16 = np.ascontiguousarray(mat_f32, dtype=np.float32).astype(self.ml_dtypes.bfloat16)
        bo = self.pyxrt.bo(
            self.dev, b_bf16.nbytes, self.pyxrt.bo.host_only, self.slots[slot_idx].kern.group_id(4)
        )
        bo.write(b_bf16.view(np.uint8), 0)
        bo.sync(self.pyxrt.xclBOSyncDirection.XCL_BO_SYNC_BO_TO_DEVICE)
        self._weight_bos.append(bo)
        return bo

    def _exec_shared_a(
        self, rows_f32: Any, specs: list[tuple[int, Any, int, int]]
    ) -> list[Any]:
        """Prepare BF16 A-matrix once into active slots, then fire weights in parallel waves."""
        np = self.np
        n_rows = rows_f32.shape[0]
        a_u16 = self.slots[0]._f32_to_bf16_u16(rows_f32)
        used_slots = {s for s, _, _, _ in specs}
        for s_idx in used_slots:
            sl = self.slots[s_idx]
            sl._a_bf16.fill(0)
            sl._a_bf16[:n_rows, :] = a_u16
            sl.bo_a.write(sl._a_bf16.view(np.uint8), 0)
            sl.bo_a.sync(self.pyxrt.xclBOSyncDirection.XCL_BO_SYNC_BO_TO_DEVICE)

        results: list[Any] = [None] * len(specs)
        waves: list[list[tuple[int, tuple[int, Any, int, int]]]] = []
        for idx, spec in enumerate(specs):
            slot_idx = spec[0]
            placed = False
            for wave in waves:
                if all(s[0] != slot_idx for _, s in wave):
                    wave.append((idx, spec))
                    placed = True
                    break
            if not placed:
                waves.append([(idx, spec)])

        for wave in waves:
            if len(wave) == 1:
                idx, (slot_idx, bo_b, vr, vc) = wave[0]
                results[idx] = self.slots[slot_idx].exec_prepared(bo_b, vr, vc)
            else:
                futs = [
                    (idx, self._pool.submit(self.slots[slot_idx].exec_prepared, bo_b, vr, vc))
                    for idx, (slot_idx, bo_b, vr, vc) in wave
                ]
                for idx, fut in futs:
                    results[idx] = fut.result()
        return results

    def _exec_wave(self, specs: list[tuple[int, Any, Any, int, int]]) -> list[Any]:
        """Run independent GEMMs concurrently across distinct NPU column slots."""
        results: list[Any] = [None] * len(specs)
        # Group into waves where each column slot appears at most once per wave.
        waves: list[list[tuple[int, tuple[int, Any, Any, int, int]]]] = []
        for idx, spec in enumerate(specs):
            slot_idx = spec[0]
            placed = False
            for wave in waves:
                if all(s[0] != slot_idx for _, s in wave):
                    wave.append((idx, spec))
                    placed = True
                    break
            if not placed:
                waves.append([(idx, spec)])

        for wave in waves:
            if len(wave) == 1:
                idx, (slot_idx, rows_f32, bo_b, vr, vc) = wave[0]
                results[idx] = self.slots[slot_idx].exec_gemm(
                    rows_f32, bo_b, vr, vc, self.ml_dtypes
                )
            else:
                futs = [
                    (
                        idx,
                        self._pool.submit(
                            self.slots[slot_idx].exec_gemm,
                            rows_f32,
                            bo_b,
                            vr,
                            vc,
                            self.ml_dtypes,
                        ),
                    )
                    for idx, (slot_idx, rows_f32, bo_b, vr, vc) in wave
                ]
                for idx, fut in futs:
                    results[idx] = fut.result()
        return results

    @staticmethod
    def _layernorm(x: Any, weight: Any, bias: Any, eps: float) -> Any:
        import numpy as np

        mean = x.mean(axis=-1, keepdims=True)
        var = np.mean((x - mean) ** 2, axis=-1, keepdims=True)
        return ((x - mean) / np.sqrt(var + eps)) * weight + bias

    def run_vision_blocks(self, slot_id: int = 0) -> None:
        np = self.np
        x = self.vision_slots[slot_id].copy()  # [197, 768]

        for layer in self.layers:
            # 1) Attention block: LayerNorm1 -> Q, K, V (shared A broadcast, parallel across 3 cols)
            x_ln1 = self._layernorm(x, layer.ln1_w, layer.ln1_b, layer.ln1_eps)
            q_raw, k_raw, v_raw = self._exec_shared_a(
                x_ln1,
                [
                    (0, layer.q_bo, VISION_TOKENS, TEXT_DIM),
                    (1 % self.n_cols, layer.k_bo, VISION_TOKENS, TEXT_DIM),
                    (2 % self.n_cols, layer.v_bo, VISION_TOKENS, TEXT_DIM),
                ],
            )
            q = (q_raw + layer.q_b).reshape(VISION_TOKENS, N_HEADS, HEAD_DIM).transpose(1, 0, 2)
            k = (k_raw + layer.k_b).reshape(VISION_TOKENS, N_HEADS, HEAD_DIM).transpose(1, 2, 0)
            v = (v_raw + layer.v_b).reshape(VISION_TOKENS, N_HEADS, HEAD_DIM).transpose(1, 0, 2)

            scores = (q * layer.q_scale) @ (k * layer.k_scale)
            scores -= np.max(scores, axis=-1, keepdims=True)
            exp_s = np.exp(scores)
            probs = exp_s / np.sum(exp_s, axis=-1, keepdims=True)
            ctx_attn = (probs @ v).transpose(1, 0, 2).reshape(VISION_TOKENS, TEXT_DIM)

            attn_out = self._exec_wave([(0, ctx_attn, layer.out_bo, VISION_TOKENS, TEXT_DIM)])[0]
            x = x + attn_out + layer.out_b

            # 2) MLP block: LayerNorm2 -> 4x FC1 (shared A broadcast) -> QuickGELU -> 4x FC2
            x_ln2 = self._layernorm(x, layer.ln2_w, layer.ln2_b, layer.ln2_eps)
            fc1_blocks = self._exec_shared_a(
                x_ln2,
                [(j % self.n_cols, layer.fc1_bos[j], VISION_TOKENS, GEMM_N) for j in range(4)],
            )
            h = np.concatenate(fc1_blocks, axis=1) + layer.fc1_b
            scaled = np.clip(layer.qg_coeff * h, -60.0, 60.0)
            h = h * (1.0 / (1.0 + np.exp(-scaled)))

            fc2_parts = self._exec_wave(
                [
                    (
                        j % self.n_cols,
                        h[:, j * GEMM_K : (j + 1) * GEMM_K],
                        layer.fc2_bos[j],
                        VISION_TOKENS,
                        TEXT_DIM,
                    )
                    for j in range(4)
                ]
            )
            mlp_sum = fc2_parts[0] + fc2_parts[1] + fc2_parts[2] + fc2_parts[3]
            x = x + mlp_sum + layer.fc2_b

        # Final CLS post_layernorm -> visual_projection on NPU
        cls_post = self._layernorm(x[0:1, :], self.post_ln_w, self.post_ln_b, self.post_ln_eps)
        proj = self._exec_wave([(0, cls_post, self.bo_vproj, 1, EMBED_DIM)])[0][0]
        norm = float(np.linalg.norm(proj))
        if norm > 0.0:
            proj = proj / norm
        self.embed_slots[slot_id][:] = proj

    def run_text_proj(self) -> None:
        np = self.np
        cls_vec = self.text_in_buf.reshape(1, TEXT_DIM)
        proj = self._exec_wave([(0, cls_vec, self.bo_tproj, 1, EMBED_DIM)])[0][0]
        norm = float(np.linalg.norm(proj))
        if norm > 0.0:
            proj = proj / norm
        self.embed_slots[0][:] = proj

    def close(self) -> None:
        if hasattr(self, "_pool"):
            self._pool.shutdown(wait=True)
        self._weight_bos.clear()
        self.layers.clear()
        self.bo_vproj = None
        self.bo_tproj = None
        for slot in getattr(self, "slots", []):
            slot.close()
        self.slots.clear()
        self.xcl = None
        self.dev = None
        try:
            self.shm.close()
        except Exception:
            pass


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--shm-name", required=True)
    args = parser.parse_args()

    worker = PhoenixNpuWorker(args.shm_name)
    print(
        json.dumps(
            {
                "status": "ready",
                "pid": os.getpid(),
                "cols": worker.n_cols,
                "cores": worker.n_cores,
                "subs_per_image": worker.subs_per_image,
            }
        ),
        flush=True,
    )

    try:
        for raw_line in sys.stdin:
            cmd = raw_line.strip()
            if not cmd:
                continue
            if cmd == "SHUTDOWN":
                print(json.dumps({"status": "bye"}), flush=True)
                break
            if cmd == "PING":
                print(json.dumps({"status": "ok", "pid": os.getpid()}), flush=True)
                continue
            try:
                if cmd == "VISION_HEAD" or cmd.startswith("VISION_HEAD "):
                    parts = cmd.split()
                    slot_id = int(parts[1]) if len(parts) > 1 else 0
                    worker.run_vision_blocks(slot_id)
                    print(
                        json.dumps(
                            {"status": "ok", "slot": slot_id, "subs": worker.subs_per_image}
                        ),
                        flush=True,
                    )
                elif cmd == "TEXT_PROJ":
                    worker.run_text_proj()
                    print(json.dumps({"status": "ok", "subs": 1}), flush=True)
                else:
                    err_msg = f"Unknown cmd: {cmd}"
                    print(json.dumps({"status": "error", "error": err_msg}), flush=True)
            except Exception as exc:
                print(json.dumps({"status": "error", "error": str(exc)}), flush=True)
    finally:
        worker.close()


if __name__ == "__main__":
    main()
