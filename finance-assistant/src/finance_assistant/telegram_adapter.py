from __future__ import annotations

import hashlib
import asyncio
import logging
from contextlib import asynccontextmanager, suppress
from typing import Any, Awaitable, Callable

import httpx

from .agent import AgentRuntime
from .models import TurnRequest, TurnResponse
from .observability import timing
from .pairing import PairingError, PairingRegistry


class TelegramAdapter:
    def __init__(
        self,
        runtime: AgentRuntime,
        pairings: PairingRegistry,
        credential_provider: Callable[[str], Awaitable[str]] | None = None,
    ) -> None:
        self.runtime = runtime
        self.pairings = pairings
        self.credential_provider = credential_provider

    @asynccontextmanager
    async def typing(self, bot_token: str, chat_id: int, *, interval: float = 4):
        async def heartbeat():
            async with httpx.AsyncClient(timeout=3) as client:
                while True:
                    try:
                        response = await client.post(
                            f"https://api.telegram.org/bot{bot_token}/sendChatAction",
                            json={"chat_id": chat_id, "action": "typing"},
                        )
                        response.raise_for_status()
                    except httpx.HTTPError:
                        logging.getLogger(__name__).debug("telegram_typing_unavailable")
                    await asyncio.sleep(interval)
        task = asyncio.create_task(heartbeat())
        try:
            yield
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task

    @staticmethod
    def channel_id(adapter_id: str) -> str:
        digest = hashlib.sha256(adapter_id.encode()).hexdigest()[:24]
        return f"telegram-{digest}"

    async def handle_update(self, payload: dict[str, Any], *, adapter_id: str, owner_id: str, bot_token: str) -> TurnResponse | None:
        update_id = str(payload.get("update_id", ""))
        message = payload.get("message") or payload.get("edited_message")
        if not update_id or not isinstance(message, dict):
            return None
        sender = message.get("from", {})
        chat = message.get("chat", {})
        if chat.get("type") != "private" or not isinstance(sender.get("id"), int) or not isinstance(chat.get("id"), int):
            return None
        text = str(message.get("text", "")).strip()
        if text.startswith("/start "):
            code = text.split(maxsplit=1)[1].strip()
            try:
                binding = await self.pairings.redeem(code, telegram_user_id=sender["id"], telegram_chat_id=chat["id"])
            except PairingError:
                await self.send(bot_token, chat["id"], "Liên kết đã hết hạn hoặc đã được sử dụng. Hãy tạo liên kết mới trong MyPocket.")
                return None
            if binding.adapter_id != adapter_id or binding.owner_id != owner_id:
                await self.send(bot_token, chat["id"], "Liên kết không thuộc bot này. Hãy tạo liên kết mới trong MyPocket.")
                return None
            await self.send(bot_token, chat["id"], "Đã kết nối Telegram với MyPocket.")
            return None
        binding = await self.pairings.resolve(sender["id"], adapter_id)
        if binding is None or binding.owner_id != owner_id:
            await self.send(bot_token, chat["id"], "Hãy kết nối Telegram từ ứng dụng MyPocket trước.")
            return None
        has_image = bool(message.get("photo")) or (
            isinstance(message.get("document"), dict)
            and str(message["document"].get("mime_type", "")).lower().startswith("image/")
        )
        if has_image:
            await self.send(
                bot_token,
                chat["id"],
                "Mình đã nhận ảnh, nhưng bot Telegram hiện chưa hỗ trợ đọc ảnh. Hãy gửi nội dung dạng chữ hoặc dùng ứng dụng MyPocket để phân tích ảnh.",
            )
            return None
        if not text:
            await self.send(bot_token, chat["id"], "Hãy gửi nội dung dạng chữ để mình xử lý.")
            return None
        delegated_credential: str | None = None
        if self.credential_provider is not None:
            try:
                delegated_credential = await self.credential_provider(binding.owner_id)
            except (KeyError, ValueError):
                await self.send(bot_token, chat["id"], "Finance Assistant chưa được cấp quyền đọc dữ liệu MyPocket. Hãy kết nối lại Telegram từ ứng dụng.")
                return None
        async with self.typing(bot_token, chat["id"]):
            request = TurnRequest(channel_id=self.channel_id(adapter_id), conversation_id=str(chat["id"]), platform_message_id=update_id, text=text)
            if self.credential_provider is None:
                response = await self.runtime.run_turn(binding.owner_id, request)
            else:
                response = await self.runtime.run_turn(binding.owner_id, request, delegated_credential=delegated_credential)
        with timing("delivery"):
            await self.send(bot_token, chat["id"], self.render(response))
        return response

    async def send(self, bot_token: str, chat_id: int, text: str) -> None:
        async with httpx.AsyncClient(timeout=15) as client:
            response = await client.post(f"https://api.telegram.org/bot{bot_token}/sendMessage", json={"chat_id": chat_id, "text": text})
            response.raise_for_status()

    @staticmethod
    def render(response: TurnResponse) -> str:
        lines = [response.text]
        for part in response.parts:
            if part.type == "action_draft":
                lines.append("\nXác nhận trong ứng dụng hoặc nút xác nhận an toàn của bot.")
            elif part.type == "notice" and part.data.get("text"):
                lines.append(str(part.data["text"]))
        return "\n".join(lines)[:4096]
