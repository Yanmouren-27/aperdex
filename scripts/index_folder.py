"""Generic CLI indexer for scanning any local photo and video folders into SQLite."""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from app.face_analyzer import FaceAnalyzer  # noqa: E402
from app.indexer import PhotoIndexer  # noqa: E402
from app.npu_engine import NpuClipEngine  # noqa: E402

DATA_DIR = ROOT_DIR / "data"


def _on_progress(prog: dict) -> None:
    print(
        f"  [{prog.get('processed', 0)}/{prog.get('total', 0)}] "
        f"{prog.get('current_album', '')} | "
        f"{prog.get('speed_per_sec', 0)} /s | ETA {prog.get('eta_seconds', 0)}s",
        flush=True,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="索引本地照片、人物与视频画面到本机数据库")
    parser.add_argument("folders", nargs="+", help="要扫描的一个或多个本地照片文件夹路径")
    parser.add_argument("--skip-analysis", action="store_true", help="跳过人脸识别与瑕疵筛查")
    parser.add_argument("--skip-videos", action="store_true", help="跳过本地视频画面抽帧索引")
    args = parser.parse_args()

    targets: list[Path] = []
    for raw in args.folders:
        p = Path(raw).expanduser().resolve()
        if not p.exists() or not p.is_dir():
            raise FileNotFoundError(f"文件夹不存在: {p}")
        targets.append(p)

    print("[init] 正在初始化本地视觉与人脸模型...", flush=True)
    eng = NpuClipEngine()
    print(f"[init] 当前算力: {eng.accel_label} (mode={eng.accel_mode})", flush=True)

    face_analyzer = None
    if not args.skip_analysis:
        try:
            face_analyzer = FaceAnalyzer(
                dml_device_id=eng.dml_device_id,
                force_cpu=(eng.accel_mode == "cpu_fallback"),
            )
        except Exception as exc:
            print(f"[warn] 人脸模型初始化失败，将跳过人脸归类: {exc}", flush=True)

    idx = PhotoIndexer(
        db_path=DATA_DIR / "photos.db",
        thumbs_dir=DATA_DIR / "thumbs",
        engine=eng,
        faces_dir=DATA_DIR / "faces",
        video_thumbs_dir=DATA_DIR / "video_thumbs",
        face_analyzer=face_analyzer,
    )

    try:
        t0 = time.perf_counter()
        summary = idx.sync_folders(
            folders=targets,
            progress_cb=_on_progress,
            analyze_photos=not args.skip_analysis,
            index_videos=not args.skip_videos,
        )
        elapsed = round(time.perf_counter() - t0, 1)
        if eng.accel_mode == "npu":
            snap = eng.telemetry.snapshot(force=True)
            idx.set_meta("historical_npu_submissions", str(snap.get("app_npu_submissions", 0)))
        print(f"[done] 耗时 {elapsed}s -> {summary}", flush=True)
    finally:
        eng.close()


if __name__ == "__main__":
    main()
