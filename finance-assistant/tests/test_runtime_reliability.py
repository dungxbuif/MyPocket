import asyncio

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from finance_assistant.agent import OpenAICompatibleModel
from finance_assistant.agent import AgentRuntime
from finance_assistant.memory import MemoryService
from finance_assistant.persistence import InMemoryPersistence
from finance_assistant.workspace import WorkspaceProjector
from finance_assistant.models import TurnRequest
from finance_assistant.mypocket import FinanceContextResult


@pytest.mark.asyncio
async def test_provider_observes_matching_tool_result_before_next_inference():
    class Provider:
        def bind_tools(self, tools):
            return self

        async def ainvoke(self, messages):
            if not any(isinstance(m, ToolMessage) for m in messages):
                return AIMessage(content="", tool_calls=[{
                    "id": "read-1", "name": "wallets", "args": {}, "type": "tool_call",
                }])
            tool = next(m for m in messages if isinstance(m, ToolMessage))
            assert tool.tool_call_id == "read-1"
            assert "125000" in tool.content
            return AIMessage(content="125000 VND")

    model = OpenAICompatibleModel(Provider())
    first = await model.reply([HumanMessage(content="balance")], [], [])
    assert first.message.tool_calls[0]["id"] == "read-1"
    second = await model.reply([
        HumanMessage(content="balance"), first.message,
        ToolMessage(content='{"balance":125000}', tool_call_id="read-1"),
    ], [], [])
    assert second.text == "125000 VND"


@pytest.mark.asyncio
async def test_worker_wakes_immediately_on_signal_and_drains_backlog():
    from finance_assistant.wakeup import dispatch_loop

    wake = asyncio.Event()
    calls = []
    reached = asyncio.Event()

    async def process():
        calls.append(1)
        if len(calls) == 3:
            reached.set()
        return 1 if len(calls) == 1 else 0

    task = asyncio.create_task(dispatch_loop(process, wake, recovery_seconds=60))
    try:
        await asyncio.sleep(0.01)
        assert len(calls) == 2
        wake.set()
        await asyncio.wait_for(reached.wait(), timeout=0.5)
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task


@pytest.mark.asyncio
async def test_runtime_returns_tool_result_to_provider(tmp_path):
    class Provider:
        def bind_tools(self, tools):
            return self

        async def ainvoke(self, messages):
            if any(isinstance(m, ToolMessage) for m in messages):
                return AIMessage(content="125000 VND")
            return AIMessage(content="", tool_calls=[{
                "id": "balance-1", "name": "wallets", "args": {}, "type": "tool_call",
            }])

    class Tools:
        async def execute(self, owner_id, calls, delegated_credential):
            return FinanceContextResult(['wallets: {"balance":125000}'])

    p = InMemoryPersistence()
    runtime = AgentRuntime(p, MemoryService(p, WorkspaceProjector(tmp_path)),
                           OpenAICompatibleModel(Provider()), finance_context=Tools())
    response = await runtime.run_turn("owner-a", TurnRequest(
        channel_id="app", conversation_id="main", platform_message_id="1", text="balance"))
    assert response.text == "125000 VND"


@pytest.mark.asyncio
async def test_context_summary_survives_followup_and_checkpoint_restart(tmp_path):
    from langgraph.checkpoint.memory import InMemorySaver

    class Model:
        def __init__(self):
            self.inputs = []
            self.summaries = []

        async def summarize(self, messages, previous):
            self.summaries.append((messages, previous))
            return "Owner named the savings jar Aurora."

        async def reply(self, messages, memories, ledger_context):
            self.inputs.append(messages)
            return "ok"

    p, model, saver = InMemoryPersistence(), Model(), InMemorySaver()
    memory = MemoryService(p, WorkspaceProjector(tmp_path))
    for i in range(5):
        runtime = AgentRuntime(p, memory, model, max_context_messages=4, checkpointer=saver)
        await runtime.run_turn("owner-a", TurnRequest(channel_id="app", conversation_id="main",
            platform_message_id=str(i), text="My jar is Aurora" if i == 0 else "continue"))
    assert model.summaries
    assert any("Aurora" in str(m.content) for m in model.inputs[-1])
    assert len(await p.list_messages("owner-a", "app", "main")) == 10


@pytest.mark.asyncio
async def test_repeated_native_read_is_executed_once_and_finalizes(tmp_path):
    class Provider:
        def __init__(self):
            self.calls = 0

        def bind_tools(self, tools):
            class Bound:
                async def ainvoke(inner, messages):
                    self.calls += 1
                    return AIMessage(content="", tool_calls=[{
                        "id": f"wallet-{self.calls}", "name": "wallets", "args": {}, "type": "tool_call",
                    }])
            return Bound()

        async def ainvoke(self, messages):
            assert any(isinstance(m, ToolMessage) for m in messages)
            return AIMessage(content="Balance available: 125000 VND")

    class Tools:
        def __init__(self):
            self.reads = 0

        async def execute(self, owner_id, calls, delegated_credential):
            self.reads += 1
            return FinanceContextResult(["wallets: 125000 VND"])

    p, tools = InMemoryPersistence(), Tools()
    runtime = AgentRuntime(p, MemoryService(p, WorkspaceProjector(tmp_path)),
                           OpenAICompatibleModel(Provider()), finance_context=tools)
    response = await runtime.run_turn("a", TurnRequest(channel_id="app", conversation_id="main",
        platform_message_id="repeat", text="balance"))
    assert tools.reads == 1
    assert response.text == "Balance available: 125000 VND"


@pytest.mark.asyncio
async def test_large_context_compacts_before_message_count_limit(tmp_path):
    class Model:
        summaries = 0

        async def summarize(self, messages, previous):
            self.summaries += 1
            return "Owner discussed savings."

        async def reply(self, messages, memories, ledger_context):
            return "ok"

    p, model = InMemoryPersistence(), Model()
    runtime = AgentRuntime(p, MemoryService(p, WorkspaceProjector(tmp_path)), model,
        context_budget_tokens=1024)
    for i in range(3):
        await runtime.run_turn("a", TurnRequest(channel_id="app", conversation_id="main",
            platform_message_id=str(i), text="savings " * 200))
    assert model.summaries > 0


@pytest.mark.asyncio
async def test_typing_stops_after_processing_even_on_exception():
    import httpx
    import respx
    from finance_assistant.telegram_adapter import TelegramAdapter

    with respx.mock:
        route = respx.post("https://api.telegram.org/bottest/sendChatAction").mock(
            return_value=httpx.Response(200, json={"ok": True}))
        adapter = TelegramAdapter(None, None)
        with pytest.raises(ValueError, match="turn failed"):
            async with adapter.typing("test", 42, interval=0.01):
                await asyncio.sleep(0.025)
                raise ValueError("turn failed")
        count = route.call_count
        assert count >= 1
        await asyncio.sleep(0.025)
        assert route.call_count == count
