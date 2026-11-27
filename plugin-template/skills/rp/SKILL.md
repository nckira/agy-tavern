---
name: rp
description: >-
  Quick launcher for AgyTavern roleplay side-pane workstation. Use `/rp` to open
  AgyTavern in the current conversation, or `/rp off` to mark RP mode inactive.
---

# AgyTavern Quick Launcher (`/rp`)

## 1. Exiting RP Mode (`/rp off` / `/rp stop` / `/rp exit`)
- If the user passed `off`, `stop`, `exit`, or `close` after `/rp`, the hook has already unbound RP mode for this conversation.
- Reply in 1 concise sentence confirming RP mode is off in this window (zero tools needed).

## 2. Starting RP Mode (`/rp`)
When the user invokes `/rp` (without `off`/`stop`/`exit`/`close`):
1. Immediately call `call_mcp_tool(ServerName="agy-tavern_tavern", ToolName="open_tavern", Arguments={})` to open the AgyTavern workbench.
2. Reply concisely in 1–2 lines confirming AgyTavern is open and ready (in `director-hook` mode, turns sent in the side pane automatically dispatch a clean `tavern-writer` subagent with System-level prompt injection and live streaming).
