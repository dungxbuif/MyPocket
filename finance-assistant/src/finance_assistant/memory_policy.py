from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from datetime import datetime
from typing import Any, Protocol


MEMORY_STOPWORDS = frozenset(
    {
        "a", "an", "and", "dùng", "i", "là", "mình", "muốn", "prefer", "rằng",
        "thích", "the", "that", "tôi", "use", "want",
        "daily", "monthly", "weekly", "hàng", "ngày", "tháng", "tuần",
        "email", "báo", "cảnh",
    }
)
GENERIC_OVERLAP_TOKENS = frozenset({"csv", "email"})


class MemoryLike(Protocol):
    id: str
    kind: str
    content: str


def _field(row: MemoryLike | Mapping[str, Any], name: str) -> Any:
    return row[name] if isinstance(row, Mapping) else getattr(row, name)


def tokens(value: str) -> set[str]:
    return {
        token
        for token in re.findall(r"[\wÀ-ỹ]+", value.casefold())
        if token not in MEMORY_STOPWORDS and len(token) > 1
    }


def _cadence_topic(value: str) -> str | None:
    normalized = value.casefold()
    if "email" not in normalized:
        return None
    if any(word in normalized for word in ("daily", "weekly", "monthly", "hàng ngày", "hàng tuần", "hàng tháng")):
        return "email-cadence"
    return None


def best_topic_id(
    rows: Iterable[MemoryLike | Mapping[str, Any]],
    content: str,
    kind: str,
    *,
    before: datetime | None = None,
) -> str | None:
    content_tokens = tokens(content)
    matches = []
    for index, row in enumerate(rows):
        if _field(row, "kind") != kind:
            continue
        if before is not None:
            created_at = _field(row, "created_at")
            if isinstance(created_at, datetime) and created_at > before:
                continue
        specific_overlap = (content_tokens & tokens(str(_field(row, "content")))) - GENERIC_OVERLAP_TOKENS
        cadence_match = _cadence_topic(content) is not None and _cadence_topic(str(_field(row, "content"))) == _cadence_topic(content)
        if specific_overlap or cadence_match:
            matches.append((max(1, len(specific_overlap)), index, str(_field(row, "id"))))
    relevant = max(matches, default=(0, -1, None))
    return relevant[2] if relevant[0] > 0 else None
