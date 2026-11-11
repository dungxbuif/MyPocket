import pytest
import asyncio
from types import SimpleNamespace

from finance_assistant import worker


@pytest.mark.asyncio
async def test_worker_ensures_schema_before_polling(monkeypatch) -> None:
    events: list[str] = []

    async def ensure_schema() -> None:
        events.append("migrate")

    async def stop_after_first_poll() -> int:
        events.append("poll")
        raise RuntimeError("stop")

    monkeypatch.setattr(worker, "migrate", ensure_schema)
    monkeypatch.setattr(worker, "run_once", stop_after_first_poll)
    monkeypatch.setattr(worker, "get_settings", lambda: SimpleNamespace(database_url="unused"))

    async def listener(*args):
        await asyncio.Event().wait()

    monkeypatch.setattr(worker, "listen_jobs", listener)

    with pytest.raises(ExceptionGroup) as raised:
        await worker.main()
    assert any(isinstance(exc, RuntimeError) and str(exc) == "stop" for exc in raised.value.exceptions)

    assert events == ["migrate", "poll"]
