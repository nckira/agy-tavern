# AgyTavern

SillyTavern refactored as a native Antigravity MCP App plugin (`global` sidebar workstation + `aux_pane` side panel).

## Features
- **Director-Hook + Live Streaming Subagent (`tavern-writer`)**: Injects full SillyTavern context into `SessionStart` System steps of a fresh disposable subagent and streams replies live via `transcript.jsonl` with zero main-window clutter.
- SillyTavern V2/V3 PNG (`chara` / `ccv3`) & JSON card import/export, plus built-in **AI CardMaker Workshop** and MCP authoring tools
- Recursive World Info / Lorebook engine with secondary logic, probability, cooldowns, budget cap, and official ST `@D` depth/role/order injection
- Modular Prompt Manager, macro/EJS templates, YAML/JSONC `[InitVar]` & MVU Zod runtime sandbox (`MvuZodRuntimeHost`), Author's Note, and Prompt X-Ray
- DAG chat tree with alternate greetings, swipes, fork-on-edit branching, `.jsonl` import/export, and sliding-window Memory Summaries
- Prompt-only & Display-only regex pipelines, `<iframe sandbox="allow-scripts">` interactive HUD cards, and `#chat .mes_text` prose beautifier compatibility
- Hot-swappable LLM drivers: Antigravity Native Director-Hook / Host Bridge (no external API key required), OpenAI-compatible, Gemini API, and Anthropic Claude

## Acknowledgments
AgyTavern is a clean-room implementation compatible with open SillyTavern community formats and conventions. Special thanks to:
- **SillyTavern** (character card V2/V3, World Info, presets, and regex specifications)
- **MagVarUpdate (MVU)**, **ST-Prompt-Template (EJS)**, and **JS-Slash-Runner** (`TavernHelper` / Zod schema conventions)
- **TavernInAGY** (Apache-2.0 — referenced with author permission for Antigravity `SessionStart`/`PreInvocation` hook routing and community ST compatibility patterns)
