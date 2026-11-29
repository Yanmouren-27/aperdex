"""Compile 4-core NPU1Col1 BF16 GEMM kernel and split 6 ViT layers for 12-core hybrid NPU."""

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
MODELS_DIR = ROOT_DIR / "models"
NPU_PY = ROOT_DIR / ".npu-py313" / "python.exe"
XRT_DIR = ROOT_DIR / ".xrt-sdk" / "xrt"

XCLBIN_OUT = MODELS_DIR / "phoenix_gemm_4c.xclbin"
INSTS_OUT = MODELS_DIR / "phoenix_gemm_4c_insts.bin"
VISION_BACKBONE_OUT = MODELS_DIR / "vision_backbone_npu2.onnx"
TEXT_BACKBONE_OUT = MODELS_DIR / "text_backbone_npu.onnx"
WEIGHTS_OUT = MODELS_DIR / "npu_blocks_weights.npz"

GEMM_M = 256
GEMM_K = 768
GEMM_N = 768
TILE_M = 32
TILE_K = 64
TILE_N = 64
N_CORES = 4

NPU_START_LAYER = 10
NPU_END_LAYER = 12
VISION_SPLIT_TENSOR = "/vision_model/encoder/layers.9/Add_1_output_0"
TEXT_SPLIT_TENSOR = "/Gather_output_0"


def _find_kipudrv_dir() -> Path:
    repo = Path(r"C:\Windows\System32\DriverStore\FileRepository")
    matches = sorted(
        (p for p in repo.glob("kipudrv.inf_amd64_*") if p.is_dir()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not matches:
        raise FileNotFoundError("kipudrv.inf_amd64_* not found in DriverStore")
    return matches[0]


def _setup_npu_env_for_py313() -> None:
    drv = _find_kipudrv_dir()
    xrt_bin = XRT_DIR / "bin"
    xrt_py = XRT_DIR / "python"
    xclbinutil = XRT_DIR / "xclbinutil.exe"
    site_pkg = NPU_PY.parent / "Lib" / "site-packages"
    peano_dir = site_pkg / "llvm-aie"
    if not peano_dir.is_dir():
        peano_dir = site_pkg / "llvm_aie"
    mlir_bin = site_pkg / "mlir_aie" / "bin"
    scripts_dir = NPU_PY.parent / "Scripts"

    os.environ["PEANO_INSTALL_DIR"] = str(peano_dir)
    if xclbinutil.exists():
        os.environ["AIE_XCLBINUTIL"] = str(xclbinutil)
    for d in (drv, XRT_DIR, xrt_bin, mlir_bin, scripts_dir, peano_dir / "bin"):
        if d.is_dir():
            os.environ["PATH"] = str(d) + os.pathsep + os.environ.get("PATH", "")
            if hasattr(os, "add_dll_directory"):
                os.add_dll_directory(str(d))
    if str(xrt_py) not in sys.path:
        sys.path.insert(0, str(xrt_py))


def _detile_4core(raw_flat) -> "object":
    n_blk = GEMM_M // (N_CORES * TILE_M)
    n_tiles_n = GEMM_N // TILE_N
    return (
        raw_flat.reshape(n_blk, n_tiles_n, N_CORES, TILE_M // 4, TILE_N // 4, 4, 4)
        .transpose(0, 2, 3, 5, 1, 4, 6)
        .reshape(GEMM_M, GEMM_N)
    )


def stage_compile_and_verify_kernel() -> None:
    """Under .npu-py313: compile 4-core NPU1Col1 BF16->FP32 GEMM and verify on Phoenix silicon."""
    _setup_npu_env_for_py313()

    import aie.iron as iron
    import aie.iron.kernels as kernels
    import ml_dtypes
    import numpy as np
    import pyxrt
    from aie.helpers.taplib import TensorAccessPattern
    from aie.iron import (
        CompileTime,
        In,
        ObjectFifo,
        Out,
        Program,
        Runtime,
        TaskGroup,
        Worker,
    )
    from aie.iron.controlflow import range_
    from aie.iron.device.device import NPU1Col1

    @iron.jit
    def gemm_4core_1col_bf16_f32(
        A: In,
        B: In,
        C: Out,
        *,
        M: CompileTime[int],
        K: CompileTime[int],
        N: CompileTime[int],
        m: CompileTime[int],
        k: CompileTime[int],
        n: CompileTime[int],
        n_cores: CompileTime[int],
    ):
        dtype_in = ml_dtypes.bfloat16
        dtype_out = np.float32

        matmul_kernel = kernels.mm(
            dim_m=m,
            dim_k=k,
            dim_n=n,
            input_dtype=dtype_in,
            output_dtype=dtype_out,
            b_col_maj=False,
            use_chess=False,
        )
        zero_kernel = kernels.zero(m * n, dtype_out, use_chess=False)
        r, s, t = matmul_kernel.mac_dims
        assert M % (m * n_cores) == 0 and K % k == 0 and N % n == 0
        assert m % r == 0 and k % s == 0 and n % t == 0

        M_div_m_block = M // (m * n_cores)
        K_div_k = K // k
        N_div_n = N // n
        tiles_per_core = M_div_m_block * N_div_n

        A_ty = np.ndarray[(M * K,), np.dtype[dtype_in]]
        B_ty = np.ndarray[(K * N,), np.dtype[dtype_in]]
        C_ty = np.ndarray[(M * N,), np.dtype[dtype_out]]
        a_big_ty = np.ndarray[(n_cores * m, k), np.dtype[dtype_in]]
        a_ty = np.ndarray[(m, k), np.dtype[dtype_in]]
        b_ty = np.ndarray[(k, n), np.dtype[dtype_in]]
        c_ty = np.ndarray[(m, n), np.dtype[dtype_out]]
        c_big_ty = np.ndarray[(n_cores * m, n), np.dtype[dtype_out]]

        dims = matmul_kernel.stream_dims

        inA = ObjectFifo(a_big_ty, name="inA", depth=2)
        memA_fifos = inA.cons().split(
            offsets=[i * m * k for i in range(n_cores)],
            obj_types=[a_ty] * n_cores,
            names=[f"memA_{i}" for i in range(n_cores)],
            to_stream=[dims.A] * n_cores,
        )

        inB = ObjectFifo(b_ty, name="inB", depth=2)
        memB = inB.cons().forward(name="memB", to_stream=dims.B)

        outC = ObjectFifo(c_big_ty, name="outC", depth=2)
        memC_fifos = outC.prod().join(
            offsets=[i * m * n for i in range(n_cores)],
            obj_types=[c_ty] * n_cores,
            names=[f"memC_{i}" for i in range(n_cores)],
        )

        def core_fn(of_a, of_b, of_c, zero, matmul):
            for _ in range_(tiles_per_core) if tiles_per_core > 1 else range(1):
                elem_out = of_c.acquire(1)
                zero(elem_out)
                for _ in range_(K_div_k) if K_div_k > 1 else range(1):
                    elem_in_a = of_a.acquire(1)
                    elem_in_b = of_b.acquire(1)
                    matmul(elem_in_a, elem_in_b, elem_out)
                    of_a.release(1)
                    of_b.release(1)
                of_c.release(1)

        workers = [
            Worker(
                core_fn,
                [
                    memA_fifos[i].cons(),
                    memB.cons(),
                    memC_fifos[i].prod(),
                    zero_kernel,
                    matmul_kernel,
                ],
                stack_size=0xD00,
            )
            for i in range(n_cores)
        ]

        A_tiles = TensorAccessPattern.full((M, K)).tile((n_cores * m, k))
        b_tap = TensorAccessPattern.full((K, N)).tile((k, n)).permute((1, 0, 2, 3))
        C_linear = TensorAccessPattern.full((M_div_m_block, N_div_n * n_cores * m * n))

        def sequence(A, B, C, inA_h, inB_h, outC_h):
            tgs = []
            for blk in range(M_div_m_block):
                tgs.append(TaskGroup())
                a_tap = A_tiles[blk].repeat(N_div_n)
                inA_h.fill(A, tap=a_tap, group=tgs[-1])
                inB_h.fill(B, tap=b_tap, group=tgs[-1])
                c_tap = C_linear[blk : blk + 1]
                outC_h.drain(C, tap=c_tap, group=tgs[-1], wait=True)
                if blk > 0:
                    tgs[-2].finish()
                    del tgs[-2]
            tgs[-1].finish()
            del tgs[-1]

        rt = Runtime(sequence, [A_ty, B_ty, C_ty, inA.prod(), inB.prod(), outC.cons()])
        prog = Program(NPU1Col1(), rt, workers=workers)
        return prog.resolve_program()

    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    if not XCLBIN_OUT.exists() or not INSTS_OUT.exists():
        print(
            f"Compiling 4-core NPU1Col1 BF16->FP32 GEMM ({GEMM_M}x{GEMM_K}x{GEMM_N}) ...",
            flush=True,
        )
        iron.set_current_device(NPU1Col1())
        design = gemm_4core_1col_bf16_f32.specialize(
            M=GEMM_M,
            K=GEMM_K,
            N=GEMM_N,
            m=TILE_M,
            k=TILE_K,
            n=TILE_N,
            n_cores=N_CORES,
        )
        design.compile(xclbin_path=str(XCLBIN_OUT), inst_path=str(INSTS_OUT))
        print(f"Compiled -> {XCLBIN_OUT} ({XCLBIN_OUT.stat().st_size} B), {INSTS_OUT}", flush=True)
    else:
        print(f"[cached] {XCLBIN_OUT} & {INSTS_OUT} exist, testing on NPU...", flush=True)

    # Verify compiled xclbin + insts on real Phoenix hardware via pyxrt
    dev = pyxrt.device(0)
    xcl = pyxrt.xclbin(str(XCLBIN_OUT))
    dev.register_xclbin(xcl)
    ctx = pyxrt.hw_context(dev, xcl.get_uuid())
    kernels_meta = [(k.get_name(), k.get_num_args()) for k in xcl.get_kernels()]
    kname, _ = kernels_meta[0]
    kern = pyxrt.kernel(ctx, kname)
    print(f"Loaded NPU HW context & kernel {kname!r} (pid={os.getpid()})", flush=True)

    insts_bytes = INSTS_OUT.read_bytes()
    bo_insts = pyxrt.bo(dev, len(insts_bytes), pyxrt.bo.cacheable, kern.group_id(1))
    bo_insts.write(insts_bytes, 0)
    bo_insts.sync(pyxrt.xclBOSyncDirection.XCL_BO_SYNC_BO_TO_DEVICE)

    rng = np.random.default_rng(42)
    a_f32 = (rng.standard_normal((GEMM_M, GEMM_K)) * 0.5).astype(np.float32)
    b_f32 = (rng.standard_normal((GEMM_K, GEMM_N)) * 0.5).astype(np.float32)
    a_bf16 = a_f32.astype(ml_dtypes.bfloat16)
    b_bf16 = b_f32.astype(ml_dtypes.bfloat16)

    bo_a = pyxrt.bo(dev, a_bf16.nbytes, pyxrt.bo.host_only, kern.group_id(3))
    bo_b = pyxrt.bo(dev, b_bf16.nbytes, pyxrt.bo.host_only, kern.group_id(4))
    bo_c = pyxrt.bo(dev, GEMM_M * GEMM_N * 4, pyxrt.bo.host_only, kern.group_id(5))

    bo_a.write(np.ascontiguousarray(a_bf16).view(np.uint8), 0)
    bo_b.write(np.ascontiguousarray(b_bf16).view(np.uint8), 0)
    bo_a.sync(pyxrt.xclBOSyncDirection.XCL_BO_SYNC_BO_TO_DEVICE)
    bo_b.sync(pyxrt.xclBOSyncDirection.XCL_BO_SYNC_BO_TO_DEVICE)

    run = pyxrt.run(kern)
    run.set_arg(0, 3)
    run.set_arg(1, bo_insts)
    run.set_arg(2, len(insts_bytes))
    run.set_arg(3, bo_a)
    run.set_arg(4, bo_b)
    run.set_arg(5, bo_c)
    run.start()
    state = run.wait()
    assert state == pyxrt.ert_cmd_state.ERT_CMD_STATE_COMPLETED, f"NPU failed: {state}"

    bo_c.sync(pyxrt.xclBOSyncDirection.XCL_BO_SYNC_BO_FROM_DEVICE)
    c_raw = np.frombuffer(bo_c.read(GEMM_M * GEMM_N * 4, 0), dtype=np.float32)
    c_npu = _detile_4core(c_raw)
    c_ref = a_bf16.astype(np.float32) @ b_bf16.astype(np.float32)
    cos = float(
        np.dot(c_npu.ravel(), c_ref.ravel())
        / (np.linalg.norm(c_npu.ravel()) * np.linalg.norm(c_ref.ravel()) + 1e-12)
    )
    max_diff = float(np.max(np.abs(c_npu - c_ref)))
    print(
        f"NPU 4-core GEMM silicon check PASSED: cos={cos:.6f}, max_diff={max_diff:.5f}",
        flush=True,
    )
    assert cos >= 0.9999, f"Low NPU GEMM cosine similarity: {cos}"

    # Verify xrt-smi shows live submission on current process PID
    xrt_smi = _find_kipudrv_dir() / "xrt-smi.exe"
    with tempfile.NamedTemporaryFile(suffix=".json", delete=False) as tf:
        rep_path = Path(tf.name)
    try:
        subprocess.run(
            [
                str(xrt_smi),
                "examine",
                "-r",
                "aie-partitions",
                "-f",
                "JSON",
                "-o",
                str(rep_path),
                "--force",
            ],
            check=True,
            capture_output=True,
        )
        import json

        rep = json.loads(rep_path.read_text(encoding="utf-8"))
        pid_subs = 0
        for d in rep.get("devices", []):
            for p in d.get("aie_partitions", {}).get("partitions", []):
                for ctx_info in p.get("hw_contexts", []):
                    if str(ctx_info.get("pid", "")) == str(os.getpid()):
                        pid_subs += int(ctx_info.get("command_submissions", 0) or 0)
        print(f"xrt-smi live submissions for PID {os.getpid()}: {pid_subs}", flush=True)
        assert pid_subs >= 1, "Expected >= 1 xrt-smi command submission on NPU Phoenix"
    finally:
        rep_path.unlink(missing_ok=True)
        del run, bo_a, bo_b, bo_c, bo_insts, kern, ctx, xcl, dev


def _find_onnx_python() -> str:
    """Locate a Python interpreter where `import onnx` works cleanly with its NumPy."""
    candidates = [
        r"C:\Program Files\Python312\python.exe",
        shutil.which("python") or "",
    ]
    for cand in candidates:
        if not cand or not Path(cand).exists():
            continue
        chk = subprocess.run(
            [cand, "-c", "import onnx; from onnx import numpy_helper, utils"],
            capture_output=True,
            text=True,
        )
        if chk.returncode == 0:
            return cand
    raise RuntimeError("No Python interpreter with working `onnx` found.")


def split_clip_models() -> None:
    """Extract 6-layer vision backbone ONNX and layers.6..11 + projection weights."""
    py_onnx = _find_onnx_python()
    extract_script = f"""
import numpy as np
import onnx
from onnx import numpy_helper, utils

vision_src = r"{MODELS_DIR / 'vision_encoder.onnx'}"
text_src = r"{MODELS_DIR / 'text_encoder.onnx'}"

print(
    "Splitting vision_encoder.onnx (layers 0..9 -> iGPU, layers 10..11 + proj -> NPU) ...",
    flush=True,
)
utils.extract_model(
    vision_src,
    r"{VISION_BACKBONE_OUT}",
    ["pixel_values"],
    [r"{VISION_SPLIT_TENSOR}"],
)

print("Splitting text_encoder.onnx ...", flush=True)
utils.extract_model(
    text_src,
    r"{TEXT_BACKBONE_OUT}",
    ["input_ids", "attention_mask"],
    [r"{TEXT_SPLIT_TENSOR}"],
)

mv = onnx.load(vision_src)
v_inits = {{
    init.name: numpy_helper.to_array(init).astype(np.float32)
    for init in mv.graph.initializer
}}
v_nodes = {{n.name: n for n in mv.graph.node}}

def _node_eps(name, default=1e-5):
    n = v_nodes.get(name)
    if n is None:
        return np.float32(default)
    for a in n.attribute:
        if a.name == "epsilon":
            return np.float32(a.f)
    return np.float32(default)

def _const_scalar(name):
    n = v_nodes[name]
    attr = next(a for a in n.attribute if a.name == "value")
    return np.float32(numpy_helper.to_array(attr.t).item() if attr.type == 4 else attr.f)

payload = {{
    "num_layers": np.int32({NPU_END_LAYER - NPU_START_LAYER}),
}}

for idx, layer_id in enumerate(range({NPU_START_LAYER}, {NPU_END_LAYER})):
    lp = f"/vision_model/encoder/layers.{{layer_id}}"
    wp = f"vision_model.encoder.layers.{{layer_id}}"
    payload[f"L{{idx}}_ln1_w"] = v_inits[f"{{wp}}.layer_norm1.weight"]
    payload[f"L{{idx}}_ln1_b"] = v_inits[f"{{wp}}.layer_norm1.bias"]
    payload[f"L{{idx}}_ln1_eps"] = _node_eps(f"{{lp}}/layer_norm1/LayerNormalization")

    for pname in ("q_proj", "k_proj", "v_proj", "out_proj"):
        mm_node = v_nodes[f"{{lp}}/self_attn/{{pname}}/MatMul"]
        short = pname.replace("_proj", "")
        payload[f"L{{idx}}_{{short}}_w"] = v_inits[mm_node.input[1]]
        payload[f"L{{idx}}_{{short}}_b"] = v_inits[f"{{wp}}.self_attn.{{pname}}.bias"]

    payload[f"L{{idx}}_q_scale"] = _const_scalar(f"{{lp}}/self_attn/Constant_3")
    payload[f"L{{idx}}_k_scale"] = _const_scalar(f"{{lp}}/self_attn/Constant_4")

    payload[f"L{{idx}}_ln2_w"] = v_inits[f"{{wp}}.layer_norm2.weight"]
    payload[f"L{{idx}}_ln2_b"] = v_inits[f"{{wp}}.layer_norm2.bias"]
    payload[f"L{{idx}}_ln2_eps"] = _node_eps(f"{{lp}}/layer_norm2/LayerNormalization")

    fc1_node = v_nodes[f"{{lp}}/mlp/fc1/MatMul"]
    fc2_node = v_nodes[f"{{lp}}/mlp/fc2/MatMul"]
    payload[f"L{{idx}}_fc1_w"] = v_inits[fc1_node.input[1]]
    payload[f"L{{idx}}_fc1_b"] = v_inits[f"{{wp}}.mlp.fc1.bias"]
    payload[f"L{{idx}}_qg_coeff"] = _const_scalar(f"{{lp}}/mlp/activation_fn/Constant")
    payload[f"L{{idx}}_fc2_w"] = v_inits[fc2_node.input[1]]
    payload[f"L{{idx}}_fc2_b"] = v_inits[f"{{wp}}.mlp.fc2.bias"]

vp_node = v_nodes["/visual_projection/MatMul"]
mt = onnx.load(text_src)
t_inits = {{
    init.name: numpy_helper.to_array(init).astype(np.float32)
    for init in mt.graph.initializer
}}
t_nodes = {{n.name: n for n in mt.graph.node}}
tp_node = t_nodes["/text_projection/MatMul"]

payload["post_ln_weight"] = v_inits["vision_model.post_layernorm.weight"]
payload["post_ln_bias"] = v_inits["vision_model.post_layernorm.bias"]
payload["post_ln_eps"] = _node_eps("/vision_model/post_layernorm/LayerNormalization")
payload["visual_proj_weight"] = v_inits[vp_node.input[1]]
payload["text_proj_weight"] = t_inits[tp_node.input[1]]

np.savez(r"{WEIGHTS_OUT}", **payload)
print(f"Saved {{len(payload)}} NPU block tensors cleanly.", flush=True)
"""
    subprocess.run([py_onnx, "-c", extract_script], check=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--stage-compile", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()

    if args.stage_compile:
        stage_compile_and_verify_kernel()
        return

    if not NPU_PY.exists():
        raise FileNotFoundError(f"Missing {NPU_PY}; run scripts/setup_iron_npu.py first.")

    subprocess.run([str(NPU_PY), __file__, "--stage-compile"], check=True)
    split_clip_models()


if __name__ == "__main__":
    main()
