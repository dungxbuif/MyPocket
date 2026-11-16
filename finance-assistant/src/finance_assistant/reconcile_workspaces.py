"""Rebuild owner Markdown projections from PostgreSQL authority."""

from __future__ import annotations

import asyncio

from .config import get_settings
from .memory import MemoryService
from .persistence import PostgresPersistence
from .workspace import WorkspaceProjector


async def reconcile() -> int:
    settings = get_settings()
    persistence = PostgresPersistence(settings.database_url, settings.database_schema)
    await persistence.open()
    try:
        memory = MemoryService(persistence, WorkspaceProjector(settings.data_root))
        return await memory.project_all()
    finally:
        await persistence.close()


def main() -> None:
    print(f"projected_owner_workspaces={asyncio.run(reconcile())}")


if __name__ == "__main__":
    main()
