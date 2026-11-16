import logging

import pytest

from finance_assistant.observability import emit_timing, timing


def test_timing_log_is_redacted_and_has_bounded_fields(caplog):
    with caplog.at_level(logging.INFO, logger="finance_assistant.timing"):
        with timing("turn"):
            pass

    message = caplog.records[-1].getMessage()
    assert message.startswith("assistant_timing stage=turn duration_ms=")
    assert "status=ok" in message
    assert "owner" not in message
    assert "credential" not in message


def test_timing_rejects_unbounded_stage_names():
    with pytest.raises(ValueError, match="invalid_timing_stage"):
        emit_timing("owner-a", 0)


def test_timing_records_timeout_status(caplog):
    with caplog.at_level(logging.INFO, logger="finance_assistant.timing"):
        with pytest.raises(TimeoutError):
            with timing("tool"):
                raise TimeoutError
    assert "stage=tool" in caplog.records[-1].getMessage()
    assert "status=timeout" in caplog.records[-1].getMessage()
