import asyncio
from datetime import UTC, datetime

import pytest

from finance_assistant.memory import DreamWorker, MemoryService
from finance_assistant.persistence import InMemoryPersistence, MemoryRecord, MessageRecord
from finance_assistant.workspace import WorkspaceProjector


class CapturingDreamer:
    def __init__(self) -> None:
        self.messages = []

    async def propose(self, messages):
        self.messages = messages
        return ["prefers concise summaries"]


@pytest.mark.asyncio
async def test_dream_candidates_persist_and_never_use_assistant_output_as_source(tmp_path) -> None:
    persistence = InMemoryPersistence()
    now = datetime.now(UTC)
    await persistence.append_message(MessageRecord("owner-a", "app", "main", "user", "I prefer concise summaries", now))
    await persistence.append_message(MessageRecord("owner-a", "app", "main", "assistant", "You have a billion dollars", now))
    memory = MemoryService(persistence, WorkspaceProjector(tmp_path))
    dreamer = CapturingDreamer()
    worker = DreamWorker(persistence, memory, dreamer)

    await worker.review_owner("owner-a", "app", "main")
    await memory.remember_explicit("owner-a", "Remember that reports use VND", "m2")

    assert dreamer.messages == [{"role": "user", "content": "I prefer concise summaries"}]
    assert len(await persistence.list_dream_candidates("owner-a")) == 1
    workspace = next((tmp_path / "workspaces").iterdir())
    assert "prefers concise summaries" in (workspace / "DREAMS.md").read_text()
    assert "billion dollars" not in (workspace / "DREAMS.md").read_text()


@pytest.mark.asyncio
async def test_concurrent_owner_corrections_keep_one_active_memory(tmp_path) -> None:
    persistence = InMemoryPersistence()
    memory = MemoryService(persistence, WorkspaceProjector(tmp_path))

    await asyncio.gather(
        memory.remember_explicit("owner-a", "Nhớ rằng tôi thích báo cáo ngắn", "m1"),
        memory.remember_explicit("owner-a", "Từ giờ tôi thích báo cáo chi tiết", "m2"),
    )

    active = await persistence.list_memories("owner-a", limit=10)
    assert len(active) == 1
    assert active[0].content in {"tôi thích báo cáo ngắn", "tôi thích báo cáo chi tiết"}


@pytest.mark.asyncio
async def test_atomic_memory_replacement_is_owner_scoped() -> None:
    persistence = InMemoryPersistence()
    now = datetime.now(UTC)
    first = MemoryRecord("m1", "owner-a", "preference", "short", "owner_correction", "m1", 1.0, None, now)
    second = MemoryRecord("m2", "owner-a", "preference", "detailed", "owner_correction", "m2", 1.0, None, now)

    await persistence.put_memory(first)
    await asyncio.gather(
        persistence.put_memory(second, supersede_id=first.id),
        persistence.put_memory(
            MemoryRecord("m3", "owner-b", "preference", "other", "owner_correction", "m3", 1.0, None, now),
            supersede_id=None,
        ),
    )

    assert [row.content for row in await persistence.list_memories("owner-a")] == ["detailed"]
    assert [row.content for row in await persistence.list_memories("owner-b")] == ["other"]


@pytest.mark.asyncio
async def test_correction_supersedes_only_the_latest_relevant_memory(tmp_path) -> None:
    persistence = InMemoryPersistence()
    memory = MemoryService(persistence, WorkspaceProjector(tmp_path))

    await memory.remember_explicit("owner-a", "Nhớ rằng tôi thích báo cáo ngắn", "m1")
    await memory.remember_explicit("owner-a", "Nhớ rằng tôi muốn dùng VND", "m2")
    await memory.remember_explicit("owner-a", "Từ giờ tôi thích báo cáo chi tiết", "m3")

    assert [row.content for row in await persistence.list_memories("owner-a", limit=10)] == [
        "tôi muốn dùng VND",
        "tôi thích báo cáo chi tiết",
    ]


@pytest.mark.asyncio
async def test_correction_does_not_match_on_generic_preference_words(tmp_path) -> None:
    persistence = InMemoryPersistence()
    memory = MemoryService(persistence, WorkspaceProjector(tmp_path))

    await memory.remember_explicit("owner-a", "Nhớ rằng tôi thích cà phê", "m1")
    await memory.remember_explicit("owner-a", "Actually I prefer SMS alerts", "m2")

    assert [row.content for row in await persistence.list_memories("owner-a", limit=10)] == [
        "tôi thích cà phê",
        "I prefer SMS alerts",
    ]


@pytest.mark.asyncio
async def test_persistence_topic_selection_is_owner_scoped() -> None:
    persistence = InMemoryPersistence()
    now = datetime.now(UTC)
    await persistence.put_memory(
        MemoryRecord("a-old", "owner-a", "preference", "báo cáo ngắn", "owner_message", "a-1", 1.0, None, now)
    )
    await persistence.put_memory(
        MemoryRecord("b-old", "owner-b", "preference", "báo cáo ngắn", "owner_message", "b-1", 1.0, None, now)
    )

    await persistence.put_memory(
        MemoryRecord("a-new", "owner-a", "preference", "báo cáo chi tiết", "owner_correction", "a-2", 1.0, None, now),
        supersede_kind="preference",
        supersede_text="tôi thích báo cáo chi tiết",
    )

    assert [row.content for row in await persistence.list_memories("owner-a")] == ["báo cáo chi tiết"]
    assert [row.content for row in await persistence.list_memories("owner-b")] == ["báo cáo ngắn"]


@pytest.mark.asyncio
async def test_correction_ignores_superseded_higher_overlap(tmp_path) -> None:
    persistence = InMemoryPersistence()
    memory = MemoryService(persistence, WorkspaceProjector(tmp_path))

    await memory.remember_explicit("owner-a", "Nhớ rằng tôi thích báo cáo tuần VND chi tiết", "m1")
    await memory.remember_explicit("owner-a", "Từ giờ tôi thích báo cáo tháng USD", "m2")
    await memory.remember_explicit("owner-a", "Từ giờ tôi thích báo cáo chi tiết EUR", "m3")

    assert [row.content for row in await persistence.list_memories("owner-a")] == ["tôi thích báo cáo chi tiết EUR"]


@pytest.mark.asyncio
async def test_correction_does_not_match_shared_temporal_word(tmp_path) -> None:
    persistence = InMemoryPersistence()
    memory = MemoryService(persistence, WorkspaceProjector(tmp_path))

    await memory.remember_explicit("owner-a", "Nhớ rằng tôi thích báo cáo hàng tháng", "m1")
    await memory.remember_explicit("owner-a", "Actually I prefer cảnh báo hàng tháng", "m2")

    assert [row.content for row in await persistence.list_memories("owner-a")] == [
        "tôi thích báo cáo hàng tháng",
        "I prefer cảnh báo hàng tháng",
    ]


@pytest.mark.asyncio
async def test_correction_does_not_match_generic_format_token(tmp_path) -> None:
    persistence = InMemoryPersistence()
    memory = MemoryService(persistence, WorkspaceProjector(tmp_path))

    await memory.remember_explicit("owner-a", "Nhớ rằng tôi muốn CSV exports", "m1")
    await memory.remember_explicit("owner-a", "Actually I want CSV imports", "m2")

    assert [row.content for row in await persistence.list_memories("owner-a")] == [
        "tôi muốn CSV exports",
        "I want CSV imports",
    ]


@pytest.mark.asyncio
async def test_correction_matches_email_cadence_and_does_not_let_older_intake_win(tmp_path) -> None:
    persistence = InMemoryPersistence()
    memory = MemoryService(persistence, WorkspaceProjector(tmp_path))
    first = datetime(2026, 11, 17, 1, 0, tzinfo=UTC)
    second = datetime(2026, 11, 17, 1, 1, tzinfo=UTC)

    await memory.remember_explicit("owner-a", "Nhớ rằng tôi muốn daily email", "m1", created_at=first)
    await memory.remember_explicit("owner-a", "Từ giờ tôi muốn weekly email", "m2", created_at=second)

    assert [row.content for row in await persistence.list_memories("owner-a")] == ["tôi muốn weekly email"]

    await memory.remember_explicit("owner-a", "Từ giờ tôi muốn daily email", "m3", created_at=first)
    assert [row.content for row in await persistence.list_memories("owner-a")] == ["tôi muốn weekly email"]
