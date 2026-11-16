from __future__ import annotations

import asyncio
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime
import hashlib
import uuid
from typing import Any, Protocol

from psycopg import sql
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg_pool import AsyncConnectionPool

from .memory_policy import best_topic_id


@dataclass(frozen=True, slots=True)
class MessageRecord:
    owner_id: str
    channel_id: str
    conversation_id: str
    role: str
    text: str
    created_at: datetime
    parts: list[dict[str, Any]] = field(default_factory=list)
    platform_message_id: str | None = None


@dataclass(frozen=True, slots=True)
class MemoryRecord:
    id: str
    owner_id: str
    kind: str
    content: str
    source_type: str
    source_id: str
    confidence: float
    superseded_by: str | None
    created_at: datetime


class Persistence(Protocol):
    async def list_owner_ids(self) -> list[str]: ...
    async def get_memory_revision(self, owner_id: str) -> int: ...
    async def accept_event(self, owner_id: str, channel_id: str, platform_message_id: str) -> bool: ...
    async def release_event(self, owner_id: str, channel_id: str, platform_message_id: str) -> None: ...
    async def append_message(self, record: MessageRecord) -> None: ...
    async def event_response(self, owner_id: str, channel_id: str, platform_message_id: str) -> MessageRecord | None: ...
    async def list_messages(self, owner_id: str, channel_id: str, conversation_id: str, limit: int = 50) -> list[MessageRecord]: ...
    async def reset_messages(self, owner_id: str, channel_id: str, conversation_id: str) -> None: ...
    async def reset_channel(self, owner_id: str, channel_id: str) -> None: ...
    async def put_memory(self, record: MemoryRecord, *, supersede_id: str | None = None, supersede_kind: str | None = None, supersede_text: str | None = None) -> None: ...
    async def list_memories(self, owner_id: str, limit: int = 50) -> list[MemoryRecord]: ...
    async def supersede_memory(self, owner_id: str, memory_id: str, replacement_id: str) -> None: ...
    async def schedule_dream(self, owner_id: str) -> None: ...
    async def put_dream_candidate(self, owner_id: str, content: str, source_refs: list[str]) -> None: ...
    async def list_dream_candidates(self, owner_id: str, limit: int = 100) -> list[str]: ...
    async def lease_dreams(self, worker_id: str, limit: int = 10) -> list[tuple[str, int]]: ...
    async def complete_dream(self, owner_id: str, worker_id: str, *, lease_generation: int | None = None, retry: bool = False) -> None: ...
    async def put_run(self, owner_id: str, run_id: str, payload: dict[str, Any]) -> None: ...
    async def get_run(self, owner_id: str, run_id: str) -> dict[str, Any] | None: ...


class InMemoryPersistence:
    def __init__(self) -> None:
        self.events: set[tuple[str, str, str]] = set()
        self.messages: list[MessageRecord] = []
        self.memories: list[MemoryRecord] = []
        self.runs: dict[tuple[str, str], dict[str, Any]] = {}
        self.dream_candidates: dict[str, list[str]] = defaultdict(list)
        self.memory_revisions: dict[str, int] = defaultdict(int)
        self._lock = asyncio.Lock()

    async def accept_event(self, owner_id: str, channel_id: str, platform_message_id: str) -> bool:
        key = (owner_id, channel_id, platform_message_id)
        async with self._lock:
            if key in self.events:
                return False
            self.events.add(key)
            return True

    async def list_owner_ids(self) -> list[str]:
        owners = {row.owner_id for row in self.messages}
        owners.update(row.owner_id for row in self.memories)
        owners.update(self.dream_candidates)
        owners.update(owner_id for owner_id, _ in self.runs)
        return sorted(owners)

    async def get_memory_revision(self, owner_id: str) -> int:
        return self.memory_revisions.get(owner_id, 0)

    async def release_event(self, owner_id: str, channel_id: str, platform_message_id: str) -> None:
        async with self._lock:
            self.events.discard((owner_id, channel_id, platform_message_id))

    async def append_message(self, record: MessageRecord) -> None:
        async with self._lock:
            if record.platform_message_id and any(
                row.owner_id == record.owner_id
                and row.channel_id == record.channel_id
                and row.platform_message_id == record.platform_message_id
                and row.role == record.role
                for row in self.messages
            ):
                return
            self.messages.append(record)

    async def event_response(self, owner_id: str, channel_id: str, platform_message_id: str) -> MessageRecord | None:
        return next((
            row for row in reversed(self.messages)
            if row.owner_id == owner_id and row.channel_id == channel_id
            and row.platform_message_id == platform_message_id and row.role == "assistant"
        ), None)

    async def list_messages(self, owner_id: str, channel_id: str, conversation_id: str, limit: int = 50) -> list[MessageRecord]:
        rows = [row for row in self.messages if row.owner_id == owner_id and row.channel_id == channel_id and row.conversation_id == conversation_id]
        return rows[-limit:]

    async def reset_messages(self, owner_id: str, channel_id: str, conversation_id: str) -> None:
        async with self._lock:
            self.messages = [row for row in self.messages if (row.owner_id, row.channel_id, row.conversation_id) != (owner_id, channel_id, conversation_id)]

    async def reset_channel(self, owner_id: str, channel_id: str) -> None:
        async with self._lock:
            self.messages = [row for row in self.messages if (row.owner_id, row.channel_id) != (owner_id, channel_id)]

    async def put_memory(self, record: MemoryRecord, *, supersede_id: str | None = None, supersede_kind: str | None = None, supersede_text: str | None = None) -> None:
        async with self._lock:
            if supersede_id is not None and (supersede_kind is not None or supersede_text is not None):
                raise ValueError("memory_supersession_modes_conflict")
            if supersede_id:
                candidates = [
                    index
                    for index, row in enumerate(self.memories)
                    if row.owner_id == record.owner_id
                    and row.id == supersede_id
                    and row.superseded_by is None
                    and row.id != record.id
                ]
                if candidates:
                    index = candidates[0]
                    row = self.memories[index]
                    self.memories[index] = MemoryRecord(
                        row.id,
                        row.owner_id,
                        row.kind,
                        row.content,
                        row.source_type,
                        row.source_id,
                        row.confidence,
                        record.id,
                        row.created_at,
                    )
                elif supersede_id:
                    raise ValueError("memory_supersession_conflict")
            if supersede_kind and supersede_text:
                candidates = [
                    row
                    for row in self.memories
                    if row.owner_id == record.owner_id
                    and row.superseded_by is None
                    and row.id != record.id
                ]
                target_id = best_topic_id(
                    candidates,
                    supersede_text,
                    supersede_kind,
                    before=record.created_at,
                )
                if target_id is None and best_topic_id(candidates, supersede_text, supersede_kind) is not None:
                    return
                if target_id and target_id != record.id:
                    for index, row in enumerate(self.memories):
                        if row.owner_id == record.owner_id and row.id == target_id and row.superseded_by is None:
                            self.memories[index] = MemoryRecord(
                                row.id,
                                row.owner_id,
                                row.kind,
                                row.content,
                                row.source_type,
                                row.source_id,
                                row.confidence,
                                record.id,
                                row.created_at,
                            )
                            break
            self.memories.append(record)
            self.memory_revisions[record.owner_id] += 1

    async def list_memories(self, owner_id: str, limit: int = 50) -> list[MemoryRecord]:
        return [row for row in self.memories if row.owner_id == owner_id and row.superseded_by is None][-limit:]

    async def supersede_memory(self, owner_id: str, memory_id: str, replacement_id: str) -> None:
        async with self._lock:
            self.memories = [
                MemoryRecord(row.id, row.owner_id, row.kind, row.content, row.source_type, row.source_id, row.confidence, replacement_id, row.created_at)
                if row.owner_id == owner_id and row.id == memory_id else row
                for row in self.memories
            ]
            self.memory_revisions[owner_id] += 1

    async def schedule_dream(self, owner_id: str) -> None:
        return None

    async def put_dream_candidate(self, owner_id: str, content: str, source_refs: list[str]) -> None:
        async with self._lock:
            if content not in self.dream_candidates[owner_id]:
                self.dream_candidates[owner_id].append(content)
                self.memory_revisions[owner_id] += 1

    async def list_dream_candidates(self, owner_id: str, limit: int = 100) -> list[str]:
        return self.dream_candidates[owner_id][-limit:]

    async def put_run(self, owner_id: str, run_id: str, payload: dict[str, Any]) -> None:
        async with self._lock:
            self.runs[(owner_id, run_id)] = dict(payload)

    async def get_run(self, owner_id: str, run_id: str) -> dict[str, Any] | None:
        value = self.runs.get((owner_id, run_id))
        return dict(value) if value is not None else None


class PostgresPersistence:
    def __init__(self, database_url: str, database_schema: str = "public") -> None:
        async def configure_connection(connection) -> None:
            await connection.execute(
                sql.SQL("SET search_path TO {}").format(
                    sql.Identifier(database_schema)
                )
            )

        self.pool = AsyncConnectionPool(
            database_url,
            open=False,
            configure=configure_connection,
            kwargs={
                "autocommit": True,
                "row_factory": dict_row,
                "options": f"-csearch_path={database_schema}",
            },
        )

    async def open(self) -> None:
        await self.pool.open()

    async def list_owner_ids(self) -> list[str]:
        async with self.pool.connection() as conn:
            result = await conn.execute(
                "SELECT owner_id FROM ("
                "SELECT owner_id FROM conversation_messages "
                "UNION SELECT owner_id FROM agent_runs "
                "UNION SELECT owner_id FROM memories "
                "UNION SELECT owner_id FROM dream_candidates"
                ") owners ORDER BY owner_id"
            )
            rows = await result.fetchall()
        return [str(row["owner_id"]) for row in rows]

    async def get_memory_revision(self, owner_id: str) -> int:
        async with self.pool.connection() as conn:
            result = await conn.execute(
                "SELECT revision FROM memory_projection_revisions WHERE owner_id=%s",
                (owner_id,),
            )
            row = await result.fetchone()
        return int(row["revision"]) if row else 0

    async def close(self) -> None:
        await self.pool.close()

    async def accept_event(self, owner_id: str, channel_id: str, platform_message_id: str) -> bool:
        async with self.pool.connection() as conn:
            result = await conn.execute(
                "INSERT INTO inbound_events(owner_id, channel_id, platform_message_id) VALUES (%s,%s,%s) ON CONFLICT DO NOTHING RETURNING id",
                (owner_id, channel_id, platform_message_id),
            )
            return await result.fetchone() is not None

    async def release_event(self, owner_id: str, channel_id: str, platform_message_id: str) -> None:
        async with self.pool.connection() as conn:
            await conn.execute(
                "DELETE FROM inbound_events WHERE owner_id=%s AND channel_id=%s AND platform_message_id=%s",
                (owner_id, channel_id, platform_message_id),
            )

    async def append_message(self, record: MessageRecord) -> None:
        async with self.pool.connection() as conn:
            await conn.execute(
                "INSERT INTO conversation_messages(owner_id,channel_id,conversation_id,role,text,created_at,parts,platform_message_id) "
                "VALUES (%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT(owner_id,channel_id,platform_message_id,role) "
                "WHERE platform_message_id IS NOT NULL DO NOTHING",
                (record.owner_id, record.channel_id, record.conversation_id, record.role, record.text, record.created_at, Jsonb(record.parts), record.platform_message_id),
            )

    async def event_response(self, owner_id: str, channel_id: str, platform_message_id: str) -> MessageRecord | None:
        async with self.pool.connection() as conn:
            result = await conn.execute(
                "SELECT owner_id,channel_id,conversation_id,role,text,created_at,parts,platform_message_id "
                "FROM conversation_messages WHERE owner_id=%s AND channel_id=%s AND platform_message_id=%s "
                "AND role='assistant' ORDER BY seq DESC LIMIT 1",
                (owner_id, channel_id, platform_message_id),
            )
            row = await result.fetchone()
        return MessageRecord(**row) if row else None

    async def list_messages(self, owner_id: str, channel_id: str, conversation_id: str, limit: int = 50) -> list[MessageRecord]:
        async with self.pool.connection() as conn:
            result = await conn.execute(
                "SELECT owner_id,channel_id,conversation_id,role,text,created_at,parts,platform_message_id FROM conversation_messages WHERE owner_id=%s AND channel_id=%s AND conversation_id=%s ORDER BY seq DESC LIMIT %s",
                (owner_id, channel_id, conversation_id, limit),
            )
            rows = list(reversed(await result.fetchall()))
        return [MessageRecord(**row) for row in rows]

    async def reset_messages(self, owner_id: str, channel_id: str, conversation_id: str) -> None:
        async with self.pool.connection() as conn:
            await conn.execute("DELETE FROM conversation_messages WHERE owner_id=%s AND channel_id=%s AND conversation_id=%s", (owner_id, channel_id, conversation_id))

    async def reset_channel(self, owner_id: str, channel_id: str) -> None:
        async with self.pool.connection() as conn:
            await conn.execute(
                "DELETE FROM conversation_messages WHERE owner_id=%s AND channel_id=%s",
                (owner_id, channel_id),
            )

    async def put_memory(self, record: MemoryRecord, *, supersede_id: str | None = None, supersede_kind: str | None = None, supersede_text: str | None = None) -> None:
        async with self.pool.connection() as conn:
            async with conn.transaction():
                if supersede_id is not None and (supersede_kind is not None or supersede_text is not None):
                    raise ValueError("memory_supersession_modes_conflict")
                await conn.execute(
                    "SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))",
                    (record.owner_id,),
                )
                result = await conn.execute(
                    "INSERT INTO memories(id,owner_id,kind,content,source_type,source_id,confidence,superseded_by,created_at) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT(id) DO UPDATE SET content=excluded.content,confidence=excluded.confidence,superseded_by=excluded.superseded_by WHERE memories.owner_id=excluded.owner_id",
                    (record.id, record.owner_id, record.kind, record.content, record.source_type, record.source_id, record.confidence, record.superseded_by, record.created_at),
                )
                if result.rowcount == 0:
                    raise ValueError("memory_owner_conflict")
                if supersede_id:
                    updated = await conn.execute(
                        "UPDATE memories SET superseded_by=%s WHERE owner_id=%s AND id=%s AND superseded_by IS NULL",
                        (record.id, record.owner_id, supersede_id),
                    )
                    if updated.rowcount == 0:
                        raise ValueError("memory_supersession_conflict")
                if supersede_kind and supersede_text:
                    rows_result = await conn.execute(
                        "SELECT id,kind,content,created_at FROM memories WHERE owner_id=%s AND kind=%s AND superseded_by IS NULL AND id<>%s ORDER BY created_at ASC, id ASC FOR UPDATE",
                        (record.owner_id, supersede_kind, record.id),
                    )
                    rows = await rows_result.fetchall()
                    target_id = best_topic_id(rows, supersede_text, supersede_kind, before=record.created_at)
                    if target_id is None and best_topic_id(rows, supersede_text, supersede_kind) is not None:
                        await conn.execute("DELETE FROM memories WHERE owner_id=%s AND id=%s", (record.owner_id, record.id))
                        return
                    if target_id is not None:
                        await conn.execute(
                            "UPDATE memories SET superseded_by=%s WHERE owner_id=%s AND id=%s AND superseded_by IS NULL",
                            (record.id, record.owner_id, target_id),
                        )
                await conn.execute(
                    "INSERT INTO memory_projection_revisions(owner_id,revision,updated_at) VALUES (%s,1,now()) "
                    "ON CONFLICT(owner_id) DO UPDATE SET revision=memory_projection_revisions.revision+1,updated_at=now()",
                    (record.owner_id,),
                )

    async def list_memories(self, owner_id: str, limit: int = 50) -> list[MemoryRecord]:
        async with self.pool.connection() as conn:
            result = await conn.execute(
                "SELECT id,owner_id,kind,content,source_type,source_id,confidence,superseded_by,created_at FROM memories WHERE owner_id=%s AND superseded_by IS NULL ORDER BY created_at DESC LIMIT %s",
                (owner_id, limit),
            )
            rows = await result.fetchall()
        return [MemoryRecord(**row) for row in reversed(rows)]

    async def supersede_memory(self, owner_id: str, memory_id: str, replacement_id: str) -> None:
        async with self.pool.connection() as conn:
            async with conn.transaction():
                result = await conn.execute("UPDATE memories SET superseded_by=%s WHERE owner_id=%s AND id=%s AND superseded_by IS NULL", (replacement_id, owner_id, memory_id))
                if result.rowcount:
                    await conn.execute(
                        "INSERT INTO memory_projection_revisions(owner_id,revision,updated_at) VALUES (%s,1,now()) "
                        "ON CONFLICT(owner_id) DO UPDATE SET revision=memory_projection_revisions.revision+1,updated_at=now()",
                        (owner_id,),
                    )

    async def schedule_dream(self, owner_id: str) -> None:
        async with self.pool.connection() as conn:
            await conn.execute(
                "INSERT INTO dream_jobs(owner_id,available_at,updated_at) VALUES (%s,now() + interval '2 minutes',now()) ON CONFLICT(owner_id) DO UPDATE SET available_at=excluded.available_at,generation=dream_jobs.generation+1,updated_at=now()",
                (owner_id,),
            )

    async def put_dream_candidate(self, owner_id: str, content: str, source_refs: list[str]) -> None:
        content_hash = hashlib.sha256(content.encode()).hexdigest()
        async with self.pool.connection() as conn:
            async with conn.transaction():
                await conn.execute(
                    "INSERT INTO dream_candidates(id,owner_id,content,content_hash,source_refs,status) VALUES (%s,%s,%s,%s,%s,'pending') ON CONFLICT(owner_id,content_hash) DO UPDATE SET source_refs=excluded.source_refs,updated_at=now()",
                    (str(uuid.uuid4()), owner_id, content, content_hash, Jsonb(source_refs)),
                )
                await conn.execute(
                    "INSERT INTO memory_projection_revisions(owner_id,revision,updated_at) VALUES (%s,1,now()) "
                    "ON CONFLICT(owner_id) DO UPDATE SET revision=memory_projection_revisions.revision+1,updated_at=now()",
                    (owner_id,),
                )

    async def list_dream_candidates(self, owner_id: str, limit: int = 100) -> list[str]:
        async with self.pool.connection() as conn:
            result = await conn.execute(
                "SELECT content FROM dream_candidates WHERE owner_id=%s AND status='pending' ORDER BY updated_at,id LIMIT %s",
                (owner_id, limit),
            )
            rows = await result.fetchall()
        return [str(row["content"]) for row in rows]

    async def put_run(self, owner_id: str, run_id: str, payload: dict[str, Any]) -> None:
        async with self.pool.connection() as conn:
            await conn.execute(
                "INSERT INTO agent_runs(id,owner_id,payload,updated_at) VALUES (%s,%s,%s,now()) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=now() WHERE agent_runs.owner_id=excluded.owner_id",
                (run_id, owner_id, Jsonb(payload)),
            )

    async def get_run(self, owner_id: str, run_id: str) -> dict[str, Any] | None:
        async with self.pool.connection() as conn:
            result = await conn.execute(
                "SELECT payload FROM agent_runs WHERE id=%s AND owner_id=%s",
                (run_id, owner_id),
            )
            row = await result.fetchone()
        return dict(row["payload"]) if row else None

    async def lease_dreams(self, worker_id: str, limit: int = 10) -> list[tuple[str, int]]:
        async with self.pool.connection() as conn:
            result = await conn.execute(
                "WITH candidates AS (SELECT owner_id FROM dream_jobs WHERE available_at<=now() AND (lease_until IS NULL OR lease_until<now()) ORDER BY available_at FOR UPDATE SKIP LOCKED LIMIT %s) UPDATE dream_jobs d SET lease_owner=%s,lease_until=now()+interval '5 minutes',attempts=d.attempts+1,generation=d.generation+1,updated_at=now() FROM candidates c WHERE d.owner_id=c.owner_id RETURNING d.owner_id,d.generation",
                (limit, worker_id),
            )
            rows = await result.fetchall()
        return [(str(row["owner_id"]), int(row["generation"])) for row in rows]

    async def recent_conversations(self, owner_id: str, limit: int = 5) -> list[tuple[str, str]]:
        async with self.pool.connection() as conn:
            result = await conn.execute(
                "SELECT channel_id,conversation_id,max(created_at) AS last_at FROM conversation_messages WHERE owner_id=%s GROUP BY channel_id,conversation_id ORDER BY last_at DESC LIMIT %s",
                (owner_id, limit),
            )
            rows = await result.fetchall()
        return [(str(row["channel_id"]), str(row["conversation_id"])) for row in rows]

    async def complete_dream(self, owner_id: str, worker_id: str, *, lease_generation: int | None = None, retry: bool = False) -> None:
        async with self.pool.connection() as conn:
            async with conn.transaction():
                row_result = await conn.execute(
                    "SELECT available_at,generation FROM dream_jobs WHERE owner_id=%s AND lease_owner=%s FOR UPDATE",
                    (owner_id, worker_id),
                )
                row = await row_result.fetchone()
                if row is None:
                    return
                changed_during_lease = lease_generation is not None and int(row["generation"]) != lease_generation
                if changed_during_lease:
                    await conn.execute(
                        "UPDATE dream_jobs SET lease_owner=NULL,lease_until=NULL,updated_at=now() WHERE owner_id=%s AND lease_owner=%s",
                        (owner_id, worker_id),
                    )
                elif retry:
                    await conn.execute(
                        "UPDATE dream_jobs SET available_at=now()+interval '10 minutes',lease_owner=NULL,lease_until=NULL,updated_at=now() WHERE owner_id=%s AND lease_owner=%s",
                        (owner_id, worker_id),
                    )
                else:
                    await conn.execute("DELETE FROM dream_jobs WHERE owner_id=%s AND lease_owner=%s", (owner_id, worker_id))
