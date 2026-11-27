# AgyTavern

SillyTavern 开源生态兼容的 **Antigravity 原生 MCP App 角色扮演工作台**。无需独立浏览器或外部部署，即可在 Antigravity 全局工作台或对话辅助面板内体验完整酒馆工作流，并支持一键打包分发。

## 核心特性

- **完整 V2 / V3 角色卡与 PNG 元数据编解码**：支持拖放导入、导出 `.png` / `.json`，保留多开场白（Swipes）、`depth_prompt`、`extensions` 与内嵌世界书。
- **递归 World Info & EJS 动态模板**：支持关键词、二级选择逻辑、多步递归、Sticky/Cooldown 时序追踪，并兼容 `<% getvar() / setvar() / getwi() / _ %>` 动态模板求值。
- **MVU 结构化状态树 (`stat_data`) & 抽屉检视器**：解析 `<UpdateVariable>`（`_.set` / `_.insert` / `_.assign` / `_.add` / `_.unset`）与 `<JSONPatch>`，提供可视化嵌套状态树编辑器。
- **`TavernHelper` 沙盒面板 & `/STscript` 管线**：隔离的 `<tavern-card>` iframe 沙盒注入 `window.TavernHelper`、`window.Mvu`、`window._` 与 `TavernBridge`，支持 `/send`、`/trigger`、`/setvar`、`/roll` 等管道脚本。
- **三套开源 V3 制卡模板 + 专职制卡母卡《织梦制卡工坊 · 司契》**：
  - `narrative-v3`（纯净沉浸叙事 + 防抢话深度提示）
  - `mvu-rpg-hud`（MVU 养成变量树 + EJS 分阶逻辑 + 自适应暗亮色状态栏）
  - `world-sim-ensemble`（多角色群像 / 箱庭世界模拟器）
  - 内置母卡 **司契** 支持 4 条制卡专席开场与前端 **「✨ 一键铸卡入库 / 🚀 立即试玩」**。
- **视觉舞台 & DAG 分支树 & 长期记忆插件**：背景光影与情绪差分立绘联动、全树拓扑分支可视化切换与派分叉、轻量上下文摘要记忆。
- **9 个 MCP 造卡与调试工具**：`tavern_list_templates`、`tavern_list_cards`、`tavern_get_card`、`tavern_upsert_card`、`tavern_upsert_lorebook`、`tavern_upsert_regex`、`tavern_set_card_assets`、`tavern_inspect_chat`、`tavern_import_export`。
- **多驱动热切**：支持 OpenAI 兼容端点、DeepSeek、Google Gemini、Anthropic Claude、本地 Ollama，以及免 Key 的 Antigravity 原生宿主桥接（带 10 分钟动态活动续命与「重新捕捉宿主回复」）。

## 快速开始

```bash
npm install
npm run typecheck
npm run build
npm run deploy:plugin   # 部署至 ~/.gemini/config/plugins/agy-tavern
npm test                # 运行全套 Vitest 测试（含已部署插件的 MCP + SSE 冒烟测试）
```

## 打包插件成品包 & 同步更新

```bash
npm run pack:plugin                   # 在 release/agy-tavern-plugin.zip 生成可分发插件 ZIP
npm run sync:github -- "feat: ..."    # 一键跑测、构建、部署并提交推送至 GitHub
```

每次推送至 `main` 分支，GitHub Actions（`.github/workflows/ci-release.yml`）会自动运行全部验证并构建最新插件压缩包上传为 Workflow Artifact（打 `v*` 标签时自动发布 GitHub Release）。

## 版权与开源预设说明

本仓库仅包含开源引擎代码、内置示范角色卡与原创 V3 制卡模板，**不包含任何第三方未授权的付费/闭源/限传播预设或角色卡**。用户可在工作台右侧「Prompt 预设」面板自行导入标准 SillyTavern JSON 预设使用。
