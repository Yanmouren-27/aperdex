"""Verify multi-column 4-core AMD NPU hardware execution, pipelining, and accuracy."""

from __future__ import annotations

import sys
import time
from pathlib import Path

import numpy as np

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from app.npu_engine import MODELS_DIR, NpuClipEngine  # noqa: E402


def main() -> None:
    ref = np.load(MODELS_DIR / "reference_embeddings.npz")
    pixel_values = ref["pixel_values"]
    ref_img_embeds = ref["image_embeds"]
    ref_txt_embeds = ref["text_embeds"]
    queries = [str(q) for q in ref["queries"]]
    img_names = [str(n) for n in ref["image_names"]]

    eng = NpuClipEngine()
    try:
        print(
            f"Accel mode: {eng.accel_mode!r}, cols={eng.npu_cols}, cores={eng.npu_cores}, "
            f"subs_per_img={eng.npu_subs_per_image}, label={eng.accel_label!r}"
        )
        assert eng.accel_mode == "npu", f"Expected accel_mode='npu', got {eng.accel_mode!r}"
        assert eng.npu_cores >= 4, f"Expected >= 4 NPU cores, got {eng.npu_cores}"

        snap0 = eng.telemetry.snapshot(force=True)
        print(
            f"Telemetry before -> active={snap0.get('app_context_active')}, "
            f"device={snap0.get('device_name')!r}, submissions={snap0.get('app_pid_submissions')}"
        )
        assert snap0.get("app_context_active") is True, "Expected active NPU HW context"
        sub0 = int(snap0.get("app_pid_submissions", 0))

        # Run 20 pipelined image inferences + 3 Chinese queries
        n_ref = len(pixel_values)
        batch_tensors = [pixel_values[i % n_ref : (i % n_ref) + 1] for i in range(20)]
        t0 = time.perf_counter()
        npu_batch_embeds, _ = eng.encode_tensors_batch(batch_tensors)
        dt = time.perf_counter() - t0
        npu_img_embeds = npu_batch_embeds[:n_ref]

        npu_txt_embeds = [eng.encode_text(q) for q in queries]

        snap1 = eng.telemetry.snapshot(force=True)
        sub1 = int(snap1.get("app_pid_submissions", 0))
        delta = sub1 - sub0
        expected_delta = 20 * eng.npu_subs_per_image + len(queries)
        print(
            f"20 pipelined runs took {dt:.3f}s ({dt / 20 * 1000:.1f} ms/img); "
            f"NPU submissions delta = {delta} (expected {expected_delta})"
        )
        assert delta == expected_delta, f"Expected {expected_delta} NPU submissions, got {delta}"

        img_corrs = [
            float(np.dot(npu_img_embeds[i], ref_img_embeds[i]))
            for i in range(len(pixel_values))
        ]
        txt_corrs = [
            float(np.dot(npu_txt_embeds[i], ref_txt_embeds[i]))
            for i in range(len(queries))
        ]
        print("Image cosine vs PyTorch ref:", [round(c, 5) for c in img_corrs])
        print("Text cosine vs PyTorch ref:", [round(c, 5) for c in txt_corrs])
        assert all(c >= 0.995 for c in img_corrs), f"Low image cosine: {img_corrs}"
        assert all(c >= 0.999 for c in txt_corrs), f"Low text cosine: {txt_corrs}"

        sim_matrix = np.stack(npu_txt_embeds, axis=0) @ np.stack(npu_img_embeds, axis=0).T
        for qi, q in enumerate(queries):
            best_idx = int(np.argmax(sim_matrix[qi]))
            print(f"Query {q!r} -> top match: {img_names[best_idx]!r}")
        print("ALL MULTI-CORE PIPELINED NPU CHECKS PASSED.")
    finally:
        eng.close()


if __name__ == "__main__":
    main()
