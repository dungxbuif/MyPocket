import uuid

import pytest

from finance_assistant.models import TurnResponse
from finance_assistant.pairing import PairingRegistry
from finance_assistant.telegram_adapter import TelegramAdapter


class RecordingRuntime:
    def __init__(self):
        self.requests = []

    async def run_turn(self, owner_id, request, *, delegated_credential=None):
        self.requests.append((owner_id, request, delegated_credential))
        return TurnResponse(
            run_id=request.platform_message_id,
            conversation_id=request.conversation_id,
            status="completed",
            text="ok",
        )


class RecordingTelegramAdapter(TelegramAdapter):
    def __init__(self, runtime, pairings):
        super().__init__(runtime, pairings)
        self.sent = []

    async def send(self, bot_token, chat_id, text):
        self.sent.append((bot_token, chat_id, text))


def update(update_id: int, user_id: int, chat_id: int, text: str) -> dict:
    return {
        "update_id": update_id,
        "message": {
            "from": {"id": user_id},
            "chat": {"id": chat_id, "type": "private"},
            "text": text,
        },
    }


@pytest.mark.asyncio
async def test_uuid_adapters_produce_valid_distinct_channel_scopes() -> None:
    runtime = RecordingRuntime()
    pairings = PairingRegistry()
    telegram = RecordingTelegramAdapter(runtime, pairings)
    adapters = [
        str(uuid.UUID("001b7fbd-bb19-4820-b410-2ba9fccd870c")),
        str(uuid.UUID("101b7fbd-bb19-4820-b410-2ba9fccd870c")),
    ]

    for index, adapter_id in enumerate(adapters, start=1):
        code = await pairings.issue("owner-a", adapter_id)
        await pairings.redeem(code, telegram_user_id=index, telegram_chat_id=100 + index)
        await telegram.handle_update(
            update(index, index, 100 + index, "Tôi có bao nhiêu ví?"),
            adapter_id=adapter_id,
            owner_id="owner-a",
            bot_token="test-token",
        )

    channels = [request.channel_id for _, request, _ in runtime.requests]
    assert len(channels) == 2
    assert len(set(channels)) == 2
    assert all(channel.startswith("telegram-") and len(channel) <= 40 for channel in channels)


@pytest.mark.asyncio
async def test_paired_photo_gets_media_support_message_instead_of_pairing_error() -> None:
    runtime = RecordingRuntime()
    pairings = PairingRegistry()
    telegram = RecordingTelegramAdapter(runtime, pairings)
    adapter_id = "adapter-a"
    code = await pairings.issue("owner-a", adapter_id)
    await pairings.redeem(code, telegram_user_id=42, telegram_chat_id=99)

    payload = update(1, 42, 99, "")
    payload["message"]["photo"] = [{"file_id": "photo-file", "width": 100, "height": 100}]
    await telegram.handle_update(
        payload,
        adapter_id=adapter_id,
        owner_id="owner-a",
        bot_token="test-token",
    )

    assert telegram.sent == [
        (
            "test-token",
            99,
            "Mình đã nhận ảnh, nhưng bot Telegram hiện chưa hỗ trợ đọc ảnh. Hãy gửi nội dung dạng chữ hoặc dùng ứng dụng MyPocket để phân tích ảnh.",
        )
    ]
    assert runtime.requests == []


@pytest.mark.asyncio
async def test_paired_text_uses_owner_delegated_credential() -> None:
    runtime = RecordingRuntime()
    pairings = PairingRegistry()
    telegram = RecordingTelegramAdapter(runtime, pairings)
    adapter_id = "adapter-a"
    code = await pairings.issue("owner-a", adapter_id)
    await pairings.redeem(code, telegram_user_id=42, telegram_chat_id=99)
    telegram.credential_provider = lambda owner_id: _credential(owner_id)

    await telegram.handle_update(update(2, 42, 99, "Tôi có bao nhiêu ví?"), adapter_id=adapter_id, owner_id="owner-a", bot_token="test-token")

    assert runtime.requests[0][2] == "mpa_owner-a"


@pytest.mark.asyncio
async def test_missing_delegated_credential_does_not_call_agent() -> None:
    runtime = RecordingRuntime()
    pairings = PairingRegistry()
    telegram = RecordingTelegramAdapter(runtime, pairings)
    adapter_id = "adapter-a"
    code = await pairings.issue("owner-a", adapter_id)
    await pairings.redeem(code, telegram_user_id=42, telegram_chat_id=99)

    async def missing(_owner_id: str) -> str:
        raise KeyError("delegation_missing")

    telegram.credential_provider = missing
    await telegram.handle_update(update(3, 42, 99, "Tôi có bao nhiêu ví?"), adapter_id=adapter_id, owner_id="owner-a", bot_token="test-token")

    assert runtime.requests == []
    assert telegram.sent[-1][2].startswith("Finance Assistant chưa được cấp quyền")


async def _credential(owner_id: str) -> str:
    return "mpa_" + owner_id
