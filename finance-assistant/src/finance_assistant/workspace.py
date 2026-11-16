from __future__ import annotations

import fcntl
import json
import os
import tempfile
from collections.abc import Iterable
from pathlib import Path

from .persistence import MemoryRecord
from .scope import owner_workspace_path


class WorkspaceProjector:
    def __init__(self, data_root: Path) -> None:
        self.data_root = data_root

    def export(
        self,
        owner_id: str,
        memories: Iterable[MemoryRecord],
        dreams: Iterable[str] = (),
        *,
        revision: int | None = None,
    ) -> Path:
        root = owner_workspace_path(self.data_root, owner_id)
        episodes = root / "memory"
        episodes.mkdir(parents=True, exist_ok=True, mode=0o700)
        lock_path = root / ".projection.lock"
        with lock_path.open("a+") as lock:
            os.fchmod(lock.fileno(), 0o600)
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
            try:
                manifest_path = root / "PROJECTION.json"
                current = self._read_manifest(manifest_path, owner_id)
                if revision is not None and current is not None and current > revision:
                    return root
                rows = list(memories)
                preferences = [row for row in rows if row.kind == "preference"]
                durable = [row for row in rows if row.kind != "preference"]
                self._atomic(root / "USER.md", self._render("User preferences", preferences))
                self._atomic(root / "MEMORY.md", self._render("Durable memory", durable))
                dream_lines = ["# Reviewed dreams", "", *[f"- {dream}" for dream in dreams]]
                self._atomic(root / "DREAMS.md", "\n".join(dream_lines).rstrip() + "\n")
                if revision is not None:
                    self._atomic(
                        manifest_path,
                        json.dumps({"owner_id": owner_id, "revision": revision}, sort_keys=True) + "\n",
                    )
            finally:
                fcntl.flock(lock.fileno(), fcntl.LOCK_UN)
        return root

    @staticmethod
    def _read_manifest(path: Path, owner_id: str) -> int | None:
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
            if payload.get("owner_id") != owner_id:
                return None
            value = payload.get("revision")
            return int(value) if isinstance(value, int) and value > 0 else None
        except (OSError, ValueError, TypeError):
            return None

    def _render(self, title: str, rows: list[MemoryRecord]) -> str:
        lines = [f"# {title}", "", "Generated projection; PostgreSQL is authoritative.", ""]
        for row in rows:
            lines.append(f"- {row.content} <!-- source:{row.source_type}:{row.source_id} confidence:{row.confidence:.2f} -->")
        return "\n".join(lines).rstrip() + "\n"

    @staticmethod
    def _atomic(path: Path, content: str) -> None:
        descriptor, temp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent, text=True)
        try:
            os.fchmod(descriptor, 0o600)
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                handle.write(content)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp_name, path)
        finally:
            if os.path.exists(temp_name):
                os.unlink(temp_name)
