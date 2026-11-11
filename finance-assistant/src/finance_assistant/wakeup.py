"""Loss-tolerant wake-ups; durable job rows remain the source of truth."""
from __future__ import annotations

import asyncio
import logging

import psycopg

CHANNEL = "finance_assistant_jobs"
logger = logging.getLogger(__name__)


async def notify_jobs(connection) -> None:
    # Delivered only on commit, including the enclosing enqueue transaction.
    await connection.execute("SELECT pg_notify(%s, '')", (CHANNEL,))


async def listen_jobs(database_url: str, wake: asyncio.Event) -> None:
    while True:
        try:
            async with await psycopg.AsyncConnection.connect(database_url, autocommit=True) as conn:
                await conn.execute(f"LISTEN {CHANNEL}")
                wake.set()  # Reconcile startup/reconnect gaps after subscription.
                async for _ in conn.notifies():
                    wake.set()
        except (psycopg.Error, OSError):
            logger.warning("assistant_wakeup_reconnecting")
            wake.set()
            await asyncio.sleep(1)


async def dispatch_loop(process, wake: asyncio.Event, *, recovery_seconds: float = 5) -> None:
    while True:
        wake.clear()  # Clear before scanning so arrivals during work remain set.
        if await process():
            continue
        try:
            await asyncio.wait_for(wake.wait(), timeout=recovery_seconds)
        except TimeoutError:
            pass  # Due retries, expired leases and lost notifications.
