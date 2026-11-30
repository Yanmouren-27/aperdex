"""Real AMD NPU hardware telemetry via Windows Kipu / XRT xrt-smi."""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Optional

_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def find_driver_store_dir() -> Path:
    """Locate the newest installed kipudrv DriverStore directory."""
    repo = Path(r"C:\Windows\System32\DriverStore\FileRepository")
    matches = sorted(
        (p for p in repo.glob("kipudrv.inf_amd64_*") if p.is_dir()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not matches:
        raise FileNotFoundError("AMD NPU driver directory (kipudrv.inf_amd64_*) not found")
    return matches[0]


def _parse_size_mb(val: Any) -> float:
    if isinstance(val, (int, float)):
        return float(val) / (1024 * 1024) if val > 100_000 else float(val)
    if isinstance(val, str):
        text = val.strip().upper()
        if text.endswith("MB"):
            try:
                return float(text[:-2].strip())
            except ValueError:
                return 0.0
        if text.endswith("KB"):
            try:
                return float(text[:-2].strip()) / 1024.0
            except ValueError:
                return 0.0
        if text.endswith("GB"):
            try:
                return float(text[:-2].strip()) * 1024.0
            except ValueError:
                return 0.0
    return 0.0


def _extract_hw_stats(report: dict[str, Any], target_pids: set[int]) -> dict[str, Any]:
    app_contexts = 0
    app_pid_submissions = 0
    app_pid_completions = 0
    total_submissions = 0
    total_memory_mb = 0.0
    device_name = "AMD Ryzen AI NPU (Phoenix)"
    pid_strs = {str(p) for p in target_pids}

    for dev in report.get("devices", []):
        raw_name = dev.get("name") or dev.get("platform")
        if raw_name:
            device_name = f"AMD Ryzen AI NPU ({raw_name.replace('NPU ', '')})"
        aie = dev.get("aie_partitions", {})
        total_memory_mb += _parse_size_mb(aie.get("total_memory_usage"))
        for part in aie.get("partitions", []):
            for ctx in part.get("hw_contexts", []):
                subs = int(ctx.get("command_submissions", 0) or 0)
                comps = int(ctx.get("command_completions", 0) or 0)
                total_submissions += subs
                if str(ctx.get("pid", "")) in pid_strs:
                    app_contexts += 1
                    app_pid_submissions += subs
                    app_pid_completions += comps
                total_memory_mb += _parse_size_mb(ctx.get("memory_usage"))

    return {
        "device_name": device_name,
        "app_context_active": app_contexts > 0,
        "app_contexts": app_contexts,
        "app_pid_submissions": app_pid_submissions,
        "app_pid_completions": app_pid_completions,
        "total_device_submissions": total_submissions,
        "npu_memory_mb": round(total_memory_mb, 1),
    }


class NpuTelemetry:
    """Thread-safe cached reader for live AMD NPU hardware counters."""

    def __init__(self, cache_ttl_s: float = 1.0, base_historical_submissions: int = 0) -> None:
        self.driver_dir: Optional[Path] = None
        self.xrt_smi: Optional[Path] = None
        try:
            self.driver_dir = find_driver_store_dir()
            smi_path = self.driver_dir / "xrt-smi.exe"
            if smi_path.exists():
                self.xrt_smi = smi_path
        except FileNotFoundError:
            pass
        self.cache_ttl_s = cache_ttl_s
        self._base_historical = int(base_historical_submissions)
        self._pid = os.getpid()
        self._tracked_pids: set[int] = {self._pid}
        self._lock = threading.Lock()
        self._last_read_ts = 0.0
        self._last_snapshot: Optional[dict[str, Any]] = None
        self._peak_pid_submissions = 0

    @property
    def available(self) -> bool:
        return bool(self.xrt_smi and self.xrt_smi.exists())

    def set_tracked_pids(self, pids: set[int]) -> None:
        with self._lock:
            self._tracked_pids = {int(p) for p in pids if int(p) > 0} or {self._pid}

    def set_historical_base(self, base: int) -> None:
        with self._lock:
            self._base_historical = max(0, int(base))

    def query_raw(self) -> dict[str, Any]:
        """Run xrt-smi examine -r aie-partitions -f JSON silently into a temp file."""
        if not self.available or self.xrt_smi is None:
            raise FileNotFoundError("AMD NPU driver / xrt-smi.exe not available")
        with tempfile.NamedTemporaryFile(suffix=".json", delete=False) as tf:
            out_path = Path(tf.name)
        try:
            proc = subprocess.run(
                [
                    str(self.xrt_smi),
                    "examine",
                    "-r",
                    "aie-partitions",
                    "-f",
                    "JSON",
                    "-o",
                    str(out_path),
                    "--force",
                ],
                capture_output=True,
                text=True,
                errors="replace",
                creationflags=_NO_WINDOW,
                timeout=10,
            )
            if proc.returncode != 0:
                msg = proc.stderr or proc.stdout or f"xrt-smi exited {proc.returncode}"
                raise RuntimeError(msg)
            return json.loads(out_path.read_text(encoding="utf-8"))
        finally:
            out_path.unlink(missing_ok=True)

    @staticmethod
    def _empty_snapshot(error: str = "") -> dict[str, Any]:
        snap: dict[str, Any] = {
            "device_name": "",
            "app_context_active": False,
            "app_contexts": 0,
            "app_pid_submissions": 0,
            "app_pid_completions": 0,
            "total_device_submissions": 0,
            "npu_memory_mb": 0.0,
            "npu_driver_ok": False,
        }
        if error:
            snap["telemetry_error"] = error
        return snap

    def snapshot(self, force: bool = False) -> dict[str, Any]:
        now = time.monotonic()
        with self._lock:
            fresh = (now - self._last_read_ts) < self.cache_ttl_s
            if not force and self._last_snapshot is not None and fresh:
                return dict(self._last_snapshot)

        with self._lock:
            tracked = set(self._tracked_pids)

        if not self.available:
            parsed = self._empty_snapshot()
        else:
            try:
                rep = self.query_raw()
                parsed = _extract_hw_stats(rep, tracked)
                parsed["npu_driver_ok"] = True
            except Exception as exc:
                parsed = self._empty_snapshot(error=str(exc)[:160])

        with self._lock:
            self._peak_pid_submissions = max(
                self._peak_pid_submissions, parsed["app_pid_submissions"]
            )
            parsed["app_npu_submissions"] = self._base_historical + self._peak_pid_submissions
            parsed["pid"] = self._pid
            self._last_snapshot = parsed
            self._last_read_ts = time.monotonic()
            return dict(parsed)
