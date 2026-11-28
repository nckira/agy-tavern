---
name: agy-tavern
description: Author and debug V2/V3 cards, lorebooks, regex, MVU/EJS, UI Forge, and TavernHelper in AgyTavern.
---

# AgyTavern 全能造卡与调试

## 1. MCP 工具 (+ `open_tavern`)
- `open_tavern`: 打开酒馆工作台（`cardId`, `view: 'chat' | 'forge'`；传 `view: 'forge'` 直接进入全能写卡工作台）。
- `tavern_list_templates`: 查看 4 套内置 V3 架构模板与四席专职制卡总工坊 `card-cardmaker-workshop`。
- `tavern_list_cards`: 列出卡、世界书、预设概览。
- `tavern_get_card`: 按 `cardId`/`name` 读完整角色卡及 `extensions`。
- `tavern_upsert_card`: 新建/增量更新卡，支持 `templateId`（`narrative-v3` | `mvu-core` | `mvu-rpg-hud` | `world-sim-ensemble`）、`regexScripts`/`characterBook`/`boundLorebookIds`/`depthPrompt`/`initVariables`（`mvu_init`）/`avatarFilePath`（嵌 PNG）。
- `tavern_upsert_lorebook`: 增改世界书，支持触发/位置/概率/冷却/递归字段及 EJS。
- `tavern_upsert_regex`: 按 `scope: 'card'|'preset'|'global'` 增改或按 `id` 删正则。
- `tavern_set_card_assets`: 拷 `avatarPath`/`backgroundPath`/`spritePaths` 到 `assets/`，更新 `avatarFile` 与 `agy_visuals` 并重写 V3 PNG。
- `tavern_inspect_chat`: 查楼层、分支与叶节点变量/状态；支持 `patchVariables` 热修。
- `tavern_import_export`: `.png`/`.json` 导入卡/世界书/预设，或导出 `cardId` 为 V3 PNG。

## 2. 全能写卡台 (Card Forge) & 四席制卡班底
- 顶栏一键切换 **🎭 酒馆游玩** 与 **⚒️ 全能写卡台**（含许愿三分支向导、CodeMirror 6 高亮手扣台、开场白×初始变量差分矩阵、MVU 断链雷达、UI Forge 实时沙盒、老卡无损改造舱、ST 双向兼容质检与 3 轮冒烟测试）。
- 内置 **《织梦制卡工坊》**（`card-cardmaker-workshop`）四席看板娘/匠人随时翻牌切换：
  1. **织星·零奈**（默认美少女主理）：EJS+MVU 满配与许愿式正则前端 UI 锻造；
  2. **绯夜·莉莉丝**：纯文字高张力拉扯、成年 XP 深挖与修罗场差分开场白；
  3. **白露·诺艾尔**：老卡急诊外科改造、纯 MVU 逻辑账本与防抢话除虫；
  4. **司契**（经典保留）：群像箱庭沙盘与传统骨相推演。

## 3. MVU / EJS / 双宿主正则前端
- MVU `<UpdateVariable>`: `_.set('stat_data.HP', 85); _.insert('stat_data.bag', { name: '星盘' });`
- 开场白差分变量：`extensions.greeting_patches` + 静默首楼 `<UpdateVariable>`，切开场白同步切换初始数值。
- EJS: `<% if (getvar('好感度', { defaults: 0 }) >= 60) { %>...<% } %>`
- 双端兼容 `<tavern-card>`: 同时支持 `TavernBridge.sendReply` 与原版酒馆助手 `TavernHelper.triggerSlash('/send ... | /trigger')`。
