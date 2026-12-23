# AI Chart Assistant & MCP Server Guide

ZoneTrading includes both an in-app **Pro AI Chatbox** and a standalone **Model Context Protocol (MCP)** server (`mcp/zonetrading-mcp`) for external coding/trading agents.

## 1. In-App Pro AI Chatbox

1. Open **http://127.0.0.1:3000/agent-console** (or the Chart Assistant sidebar on `/chart`).
2. Configure your preferred LLM provider (OpenRouter, Groq, OpenAI, Anthropic, or local Ollama/OpenAI-compatible endpoint) under **LLM Settings**.
3. Use the **Quick Prompt Starter Chips** (*Analyze current chart*, *Build Pine v6 strategy*, *Check portfolio risk*, *Explain last backtest trade*).
4. When the AI asks clarifying questions (`event: question`), click the interactive HeroUI option chips or enter a custom reply to resume the **Strategy Interview** without losing context.
5. For any generated `pine` code block or `StrategySpec`, click **Compile to Pine v6**, **Apply to Pine Editor**, or **Save to Strategies**.

## 2. Connecting External AI Agents via MCP

Generate a scoped **Agent PAT** in `/agent-console` → **Token Manager** (read-only or proposal-only; Agent PATs can never bypass Kill Switch or Human JWT live controls).

### Claude Desktop / Cursor / Codex (`stdio` MCP config)

```json
{
  "mcpServers": {
    "zonetrading": {
      "command": "node",
      "args": ["/ABS/PATH/TO/ZoneTradingApp-OSS/mcp/zonetrading-mcp/src/index.mjs"],
      "env": {
        "ZONETRADING_API_BASE": "http://127.0.0.1:3000",
        "ZONETRADING_AGENT_TOKEN": "<YOUR_SCOPED_AGENT_PAT>"
      }
    }
  }
}
```

## 3. Safety Guardrails

- **Default OFF**: `autonomyMode` defaults to `APPROVAL_REQUIRED` — AI agents create proposals in the **Proposal Inbox** with **Preview on Chart** for human review.
- **Kill Switch (`423 Locked`)**: Instantly blocks all new orders (`< 10ms`) while still permitting `reduce_only=True` protective exits.
