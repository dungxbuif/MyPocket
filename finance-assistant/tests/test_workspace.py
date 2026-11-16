from datetime import UTC, datetime
import asyncio
import uuid

from finance_assistant.memory import MemoryService
from finance_assistant.persistence import InMemoryPersistence, MemoryRecord
from finance_assistant.workspace import WorkspaceProjector


def test_workspace_projection_has_memory_and_dream_provenance(tmp_path) -> None:
    record = MemoryRecord("m1", "owner-a", "preference", "Tóm tắt ngắn", "owner_message", "event-1", 1.0, None, datetime.now(UTC))
    root = WorkspaceProjector(tmp_path).export("owner-a", [record], ["Prefer concise monthly review (sources: event-1)"])
    assert "source:owner_message:event-1" in (root / "USER.md").read_text()
    assert "sources: event-1" in (root / "DREAMS.md").read_text()
    assert oct((root / "USER.md").stat().st_mode & 0o777) == "0o600"


def test_project_all_rebuilds_only_authoritative_owner_workspaces(tmp_path) -> None:
    persistence = InMemoryPersistence()
    record = MemoryRecord(str(uuid.uuid4()), "owner-a", "preference", "Tóm tắt ngắn", "owner_message", "event-1", 1.0, None, datetime.now(UTC))
    asyncio.run(persistence.put_memory(record))
    asyncio.run(persistence.put_dream_candidate("owner-b", "dream", ["source-1"]))

    projected = asyncio.run(MemoryService(persistence, WorkspaceProjector(tmp_path)).project_all())

    assert projected == 2
    assert len(list((tmp_path / "workspaces").iterdir())) == 2
    owner_paths = list((tmp_path / "workspaces").iterdir())
    assert all((path / "USER.md").exists() for path in owner_paths)
