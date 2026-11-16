import asyncio
import os
import uuid
from datetime import UTC, datetime, timedelta
from importlib.resources import files

import psycopg
import pytest
import pytest_asyncio
from cryptography.fernet import Fernet
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from langgraph.store.postgres.aio import AsyncPostgresStore
from psycopg.conninfo import make_conninfo
from psycopg import sql

from finance_assistant.channel_adapters import ChannelAdapter, PostgresAdapterRepository
from finance_assistant.pairing import PostgresPairingRegistry
from finance_assistant.persistence import MemoryRecord, MessageRecord, PostgresPersistence
from finance_assistant.models import TurnRequest
from finance_assistant.run_jobs import PostgresAssistantRunQueue
from finance_assistant.telegram_jobs import PostgresTelegramJobQueue


DATABASE_URL = os.getenv("TEST_FINANCE_ASSISTANT_DATABASE_URL")
pytestmark = pytest.mark.skipif(not DATABASE_URL, reason="TEST_FINANCE_ASSISTANT_DATABASE_URL is not set")


@pytest_asyncio.fixture
async def isolated_postgres_database() -> tuple[str, str]:
    assert DATABASE_URL
    schema = f"test_{uuid.uuid4().hex}"
    async with await psycopg.AsyncConnection.connect(DATABASE_URL, autocommit=True) as conn:
        await conn.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
        await conn.execute(sql.SQL("SET search_path TO {}").format(sql.Identifier(schema)))
        await conn.execute(files("finance_assistant").joinpath("sql/0001_initial.sql").read_text(encoding="utf-8"))
    schema_dsn = make_conninfo(DATABASE_URL, options=f"-csearch_path={schema}")
    try:
        yield schema_dsn, schema
    finally:
        async with await psycopg.AsyncConnection.connect(DATABASE_URL, autocommit=True) as conn:
            await conn.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))


@pytest.mark.asyncio
async def test_postgres_survives_restart_and_isolates_owners(isolated_postgres_database: tuple[str, str]) -> None:
    database_url, schema = isolated_postgres_database

    persistence = PostgresPersistence(database_url, schema)
    await persistence.open()
    now = datetime.now(UTC)
    await persistence.append_message(MessageRecord("owner-a", "app", "main", "user", "hello", now))
    await persistence.put_memory(MemoryRecord(str(uuid.uuid4()), "owner-a", "preference", "concise", "owner_message", "e1", 1, None, now))
    run_id = str(uuid.uuid4())
    await persistence.put_run("owner-a", run_id, {"status": "completed"})
    await persistence.put_dream_candidate("owner-a", "candidate", ["app:main:1"])

    adapters = PostgresAdapterRepository(persistence.pool)
    adapter = ChannelAdapter(str(uuid.uuid4()), "owner-a", "telegram", "personal", "owner_a_bot", Fernet.generate_key(), "hash", "active", now)
    await adapters.create(adapter)
    pairings = PostgresPairingRegistry(persistence.pool, now=lambda: now)
    code = await pairings.issue("owner-a", adapter.id, ttl=timedelta(minutes=5))
    binding = await pairings.redeem(code, telegram_user_id=42, telegram_chat_id=99)
    assert binding.owner_id == "owner-a"
    jobs = PostgresTelegramJobQueue(persistence.pool)
    assert await jobs.enqueue(adapter.id, "owner-a", {"update_id": 123, "message": {"text": "hello"}})
    assert not await jobs.enqueue(adapter.id, "owner-a", {"update_id": 123, "message": {"text": "duplicate"}})
    leased = await jobs.lease("worker-a")
    assert [(job.adapter_id, job.owner_id, job.attempts) for job in leased] == [(adapter.id, "owner-a", 1)]
    await jobs.complete(leased[0], "worker-a")
    assert await jobs.lease("worker-b") == []

    run_queue = PostgresAssistantRunQueue(persistence.pool, Fernet.generate_key())
    request = TurnRequest(conversation_id="main", channel_id="app", platform_message_id="request-1", text="balance")
    accepted = await run_queue.enqueue("owner-a", request, "mpa_test.secret")
    replayed = await run_queue.enqueue("owner-a", request, "mpa_test.secret")
    assert replayed["run_id"] == accepted["run_id"]
    run_job = (await run_queue.lease("run-worker"))[0]
    assert run_job.run_id == accepted["run_id"]
    assert run_job.delegated_credential == "mpa_test.secret"
    await run_queue.cancel("owner-a", run_job.run_id)
    assert await run_queue.cancellation_requested(run_job, "run-worker")
    await run_queue.mark_cancelled(run_job, "run-worker")
    assert (await run_queue.get("owner-a", run_job.run_id))["status"] == "cancelled"
    async with persistence.pool.connection() as conn:
        encrypted = await (await conn.execute("SELECT encrypted_delegation FROM assistant_run_jobs WHERE run_id=%s", (run_job.run_id,))).fetchone()
    assert encrypted["encrypted_delegation"] is None
    await persistence.close()

    restarted = PostgresPersistence(database_url, schema)
    await restarted.open()
    assert [row.text for row in await restarted.list_messages("owner-a", "app", "main")] == ["hello"]
    assert await restarted.list_messages("owner-b", "app", "main") == []
    assert [row.content for row in await restarted.list_memories("owner-a")] == ["concise"]
    assert await restarted.get_run("owner-a", run_id) == {"status": "completed"}
    assert await restarted.get_run("owner-b", run_id) is None
    assert await restarted.list_dream_candidates("owner-a") == ["candidate"]
    assert (await PostgresPairingRegistry(restarted.pool).resolve(42, adapter.id)).owner_id == "owner-a"
    await restarted.close()

    async with AsyncPostgresSaver.from_conn_string(database_url) as checkpointer:
        await checkpointer.setup()
    async with AsyncPostgresStore.from_conn_string(database_url) as store:
        await store.setup()
        await store.aput(("memory", "owner-a"), "m1", {"content": "concise"})
        assert (await store.aget(("memory", "owner-a"), "m1")).value["content"] == "concise"


@pytest.mark.asyncio
async def test_postgres_correction_lock_and_dream_generation_are_owner_scoped() -> None:
    assert DATABASE_URL
    schema = f"test_{uuid.uuid4().hex}"
    async with await psycopg.AsyncConnection.connect(DATABASE_URL, autocommit=True) as conn:
        await conn.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
        await conn.execute(sql.SQL("SET search_path TO {}").format(sql.Identifier(schema)))
        await conn.execute(files("finance_assistant").joinpath("sql/0001_initial.sql").read_text(encoding="utf-8"))

    first = PostgresPersistence(DATABASE_URL, schema)
    second = PostgresPersistence(DATABASE_URL, schema)
    await first.open()
    await second.open()
    try:
        now = datetime.now(UTC)
        base_id = str(uuid.uuid4())
        await first.put_memory(MemoryRecord(base_id, "owner-a", "preference", "tôi thích báo cáo ngắn", "owner_message", base_id, 1.0, None, now))
        owner_b_id = str(uuid.uuid4())
        await first.put_memory(MemoryRecord(owner_b_id, "owner-b", "preference", "tôi thích báo cáo ngắn", "owner_message", owner_b_id, 1.0, None, now))

        async def correction(persistence: PostgresPersistence, memory_id: str, content: str) -> None:
            await persistence.put_memory(
                MemoryRecord(memory_id, "owner-a", "preference", content, "owner_correction", memory_id, 1.0, None, now),
                supersede_kind="preference",
                supersede_text=content,
            )

        await asyncio.gather(
            correction(first, str(uuid.uuid4()), "tôi thích báo cáo chi tiết"),
            correction(second, str(uuid.uuid4()), "tôi thích báo cáo đầy đủ"),
        )
        async with first.pool.connection() as conn:
            owner_a_rows = await (await conn.execute("SELECT content,superseded_by FROM memories WHERE owner_id=%s ORDER BY created_at,id", ("owner-a",))).fetchall()
        assert len(owner_a_rows) == 3
        active_rows = [row for row in owner_a_rows if row["superseded_by"] is None]
        assert len(active_rows) == 1
        assert active_rows[0]["content"] in {"tôi thích báo cáo chi tiết", "tôi thích báo cáo đầy đủ"}
        assert [row.content for row in await first.list_memories("owner-b")] == ["tôi thích báo cáo ngắn"]

        await first.schedule_dream("owner-a")
        async with first.pool.connection() as conn:
            await conn.execute("UPDATE dream_jobs SET available_at=now() WHERE owner_id=%s", ("owner-a",))
        leased = await first.lease_dreams("dream-worker")
        assert len(leased) == 1
        owner_id, lease_generation = leased[0]
        await first.schedule_dream(owner_id)
        await first.complete_dream(owner_id, "dream-worker", lease_generation=lease_generation)
        async with first.pool.connection() as conn:
            row = await (await conn.execute("SELECT lease_owner,generation FROM dream_jobs WHERE owner_id=%s", (owner_id,))).fetchone()
        assert row["lease_owner"] is None
        assert int(row["generation"]) > lease_generation

        await first.schedule_dream(owner_id)
        async with first.pool.connection() as conn:
            await conn.execute("UPDATE dream_jobs SET available_at=now() WHERE owner_id=%s", (owner_id,))
        retry_lease = (await first.lease_dreams("dream-worker"))[0]
        await first.complete_dream(owner_id, "dream-worker", lease_generation=retry_lease[1], retry=True)
        async with first.pool.connection() as conn:
            retry_row = await (await conn.execute("SELECT available_at,lease_owner FROM dream_jobs WHERE owner_id=%s", (owner_id,))).fetchone()
        assert retry_row["lease_owner"] is None
        assert retry_row["available_at"] > datetime.now(UTC) + timedelta(minutes=9)
    finally:
        await first.close()
        await second.close()
        async with await psycopg.AsyncConnection.connect(DATABASE_URL, autocommit=True) as conn:
            await conn.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))
