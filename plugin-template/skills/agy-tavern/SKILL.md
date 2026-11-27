---
name: agy-tavern
description: Author and debug V2/V3 cards, lorebooks, regex, MVU/EJS, and TavernHelper in AgyTavern.
---

# AgyTavern 造卡与调试

## 1. MCP 工具 (+ `open_tavern`)
- `open_tavern`: 打开工作台（`cardId`, `view`）。
- `tavern_list_templates`: 查看内置 3 套开源 V3 制卡模板与专职制卡卡 `card-cardmaker-workshop`。
- `tavern_list_cards`: 列出卡、世界书、预设概览。
- `tavern_get_card`: 按 `cardId`/`name` 读完整角色卡及 `extensions`。
- `tavern_upsert_card`: 新建/增量更新卡，支持 `templateId`（`narrative-v3` | `mvu-rpg-hud` | `world-sim-ensemble`）、`regexScripts`/`characterBook`/`boundLorebookIds`/`depthPrompt`/`initVariables`（`mvu_init`）/`avatarFilePath`（嵌 PNG）。
- `tavern_upsert_lorebook`: 增改世界书，支持触发/位置/概率/冷却/递归字段及 EJS。
- `tavern_upsert_regex`: 按 `scope: 'card'|'preset'|'global'` 增改或按 `id` 删正则。
- `tavern_set_card_assets`: 拷 `avatarPath`/`backgroundPath`/`spritePaths` 到 `assets/`，更新 `avatarFile` 与 `agy_visuals` 并重写 V3 PNG。
- `tavern_inspect_chat`: 查楼层、分支与叶节点变量/状态；支持 `patchVariables` 热修。
- `tavern_import_export`: `.png`/`.json` 导入卡/世界书/预设，或导出 `cardId` 为 V3 PNG。

## 2. 专职制卡卡 & 模板体系
- 酒馆内置 **《织梦制卡工坊 · 司契》**（`card-cardmaker-workshop`）：4 条制卡专席开场，借助 MVU `stat_data.draft` 实时渲染蓝图工作台，支持在前端面板直接点 **「✨ 一键铸卡入库」/「🚀 铸卡并立即试玩」**（调用 `TavernBridge.saveCardDraft`）。
- 3 套模板：`narrative-v3`（纯净叙事与防抢话）、`mvu-rpg-hud`（MVU 养成树 + EJS 关系分阶 + 自适应 `<status-hud />`）、`world-sim-ensemble`（群像/箱庭模拟器 + `<world-hud />`）。

## 3. MVU / EJS / `TavernHelper`
- MVU `<UpdateVariable>`: `_.set('stat_data.HP', 85); _.insert('stat_data.bag', { name: '星盘' });`
- EJS: `<% if (getvar('好感度', { defaults: 0 }) >= 60) { %>...<% } %>`（`setvar`/`addvar`/`getwi`/`_`）
- `TavernHelper`: `markdownOnly` 正则渲染 `<tavern-card>`，可用 `TavernHelper` 与 `TavernBridge`（`sendReply`/`getVar`/`setVar`/`roll`/`saveCardDraft`）。

## 4. `image-generator` 流程
生图（头像/背景/立绘）→ `tavern_upsert_card`（可传 `templateId`）与 `initVariables` → `tavern_set_card_assets` 绑资产 → `tavern_upsert_lorebook`/`tavern_upsert_regex` 补 EJS 与前端卡 → `tavern_inspect_chat` 调试 → `tavern_import_export` 导出 PNG。
