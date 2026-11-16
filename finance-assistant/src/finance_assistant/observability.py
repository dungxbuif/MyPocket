"""Redacted runtime timing events.

Timing logs deliberately contain only a bounded stage name, duration and
success/failure status. They must remain safe to ship to shared logs: no owner,
conversation, prompt, credential or ledger value is included.
"""
from __future__ import annotations

import logging
import time
from contextlib import contextmanager
from collections.abc import Iterator


logger = logging.getLogger("finance_assistant.timing")
_ALLOWED_STAGES = {"queue", "turn", "model", "tool", "compaction", "delivery"}


def emit_timing(stage: str, started: float, *, status: str = "ok") -> None:
    """Emit one bounded timing event without recording request data."""
    if stage not in _ALLOWED_STAGES:
        raise ValueError("invalid_timing_stage")
    if status not in {"ok", "error", "cancelled", "timeout"}:
        raise ValueError("invalid_timing_status")
    elapsed_ms = max(0, min(int((time.perf_counter() - started) * 1000), 86_400_000))
    logger.info("assistant_timing stage=%s duration_ms=%d status=%s", stage, elapsed_ms, status)


@contextmanager
def timing(stage: str) -> Iterator[None]:
    started = time.perf_counter()
    try:
        yield
    except TimeoutError:
        emit_timing(stage, started, status="timeout")
        raise
    except BaseException as exc:
        emit_timing(stage, started, status="cancelled" if exc.__class__.__name__ == "CancelledError" else "error")
        raise
    else:
        emit_timing(stage, started)
