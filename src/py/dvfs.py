from typing import Any

_SNAPSHOT = None

def _set_snapshot(fn):
    global _SNAPSHOT
    _SNAPSHOT = fn


async def snapshot_to_fs(src_path: str, mount_path: str) -> None:
    if _SNAPSHOT is None:
        raise RuntimeError("dvfs snapshot not initialized")
    await _SNAPSHOT(src_path, mount_path)
