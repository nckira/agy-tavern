import { makeUuid, normalizeCharacterCard, normalizeLorebook } from './cardNormalizer.ts';
import {
  applyGreetingPatchesToCard,
  buildUiForgeHtml,
  buildUiForgeRegexPair,
  UI_FORGE_THEME_IDS,
  type GreetingPatchMap,
  type UiForgeThemeId,
} from './cardForgeEngine.ts';
import { getWorkshopMaster, type WorkshopMasterId } from './workshopMasters.ts';
import type { CharacterCard } from '../types.ts';

export const CARDMAKER_WORKSHOP_ID = 'card-cardmaker-workshop';

export interface WorkshopLoreDraftItem {
  title?: string;
  keys: string[];
  secondaryKeys?: string[];
  content: string;
  constant?: boolean;
  position?: 'before_char' | 'after_char' | 'before_an' | 'after_an' | 'at_depth';
  depth?: number;
  order?: number;
}

export interface WorkshopCardDraft {
  masterId?: WorkshopMasterId;
  templateId?: CardTemplateId;
  uiThemeId?: UiForgeThemeId;
  customHudTag?: string;
  customHudHtml?: string;
  greetingPatches?: GreetingPatchMap;
  createdCardId?: string;
  name?: string;
  tags?: string[];
  description?: string;
  personality?: string;
  scenario?: string;
  firstMes?: string;
  alternateGreetings?: string[];
  mesExample?: string;
  creatorNotes?: string;
  systemPrompt?: string;
  postHistoryInstructions?: string;
  depthPrompt?: string;
  hudEnabled?: boolean;
  mvuInit?: Record<string, unknown>;
  loreEntries?: WorkshopLoreDraftItem[];
  stageNote?: string;
  completion?: number;
}

export const CARD_TEMPLATE_IDS = [
  'narrative-v3',
  'mvu-core',
  'mvu-rpg-hud',
  'world-sim-ensemble',
] as const;

export type CardTemplateId = (typeof CARD_TEMPLATE_IDS)[number];

export interface CardTemplateSummary {
  id: CardTemplateId;
  name: string;
  category: string;
  summary: string;
  features: string[];
  defaultInitVariables: Record<string, unknown> | null;
  loreEntriesCount: number;
  regexScriptsCount: number;
}

const MVU_HUD_DISPLAY_HTML = `<tavern-card>
<style>
  :root {
    --hud-bg: linear-gradient(145deg, rgba(20, 24, 42, 0.94), rgba(33, 27, 54, 0.94));
    --hud-border: rgba(139, 92, 246, 0.36);
    --hud-text: #eef2ff;
    --hud-muted: #94a3b8;
    --hud-panel: rgba(255, 255, 255, 0.06);
    --hud-accent: #a78bfa;
    --hud-btn-bg: rgba(99, 102, 241, 0.22);
    --hud-btn-hover: rgba(99, 102, 241, 0.42);
  }
  body.light-theme {
    --hud-bg: linear-gradient(145deg, rgba(248, 250, 255, 0.98), rgba(238, 242, 255, 0.98));
    --hud-border: rgba(99, 102, 241, 0.28);
    --hud-text: #1e293b;
    --hud-muted: #64748b;
    --hud-panel: rgba(99, 102, 241, 0.07);
    --hud-accent: #4f46e5;
    --hud-btn-bg: rgba(79, 70, 229, 0.12);
    --hud-btn-hover: rgba(79, 70, 229, 0.24);
  }
  .rpg-hud {
    font-family: system-ui, -apple-system, sans-serif;
    background: var(--hud-bg);
    color: var(--hud-text);
    border: 1px solid var(--hud-border);
    border-radius: 12px;
    padding: 12px 14px;
    box-sizing: border-box;
  }
  .rpg-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-bottom: 10px;
    font-size: 12px;
  }
  .rpg-pill {
    background: var(--hud-panel);
    border: 1px solid var(--hud-border);
    padding: 2px 9px;
    border-radius: 999px;
    color: var(--hud-accent);
    font-weight: 600;
  }
  .rpg-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    margin-bottom: 10px;
  }
  .rpg-cell {
    background: var(--hud-panel);
    border-radius: 8px;
    padding: 6px 9px;
  }
  .rpg-label {
    font-size: 10px;
    color: var(--hud-muted);
    margin-bottom: 3px;
    display: flex;
    justify-content: space-between;
  }
  .rpg-bar-bg {
    height: 6px;
    border-radius: 999px;
    background: rgba(148, 163, 184, 0.22);
    overflow: hidden;
  }
  .rpg-bar-fill {
    height: 100%;
    border-radius: 999px;
    transition: width 0.25s ease;
  }
  .rpg-meta {
    font-size: 12px;
    background: var(--hud-panel);
    border-radius: 8px;
    padding: 7px 10px;
    margin-bottom: 10px;
    line-height: 1.5;
  }
  .rpg-bag {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    margin-top: 4px;
  }
  .rpg-item {
    font-size: 11px;
    padding: 1px 7px;
    border-radius: 6px;
    border: 1px solid var(--hud-border);
    background: var(--hud-panel);
  }
  .rpg-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .rpg-btn {
    background: var(--hud-btn-bg);
    color: var(--hud-text);
    border: 1px solid var(--hud-border);
    border-radius: 7px;
    padding: 5px 10px;
    font-size: 11.5px;
    cursor: pointer;
  }
  .rpg-btn:hover { background: var(--hud-btn-hover); }
</style>
<div class="rpg-hud" id="agy-mvu-rpg-hud">
  <div class="rpg-head">
    <span id="hud-loc" style="font-weight:600">📍 初始场景</span>
    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
      <span class="rpg-pill" id="hud-time">⏳ 第一日</span>
      <span class="rpg-pill" id="hud-stage">关系：初识</span>
      <span class="rpg-pill" id="hud-mood">✨ 平静</span>
    </div>
  </div>
  <div class="rpg-grid">
    <div class="rpg-cell">
      <div class="rpg-label"><span>好感度</span><strong id="hud-aff-txt">30/100</strong></div>
      <div class="rpg-bar-bg"><div class="rpg-bar-fill" id="hud-aff-bar" style="width:30%;background:#f472b6"></div></div>
    </div>
    <div class="rpg-cell">
      <div class="rpg-label"><span>信任度</span><strong id="hud-trust-txt">25/100</strong></div>
      <div class="rpg-bar-bg"><div class="rpg-bar-fill" id="hud-trust-bar" style="width:25%;background:#a78bfa"></div></div>
    </div>
    <div class="rpg-cell">
      <div class="rpg-label"><span>体力 / HP</span><strong id="hud-hp-txt">100/100</strong></div>
      <div class="rpg-bar-bg"><div class="rpg-bar-fill" id="hud-hp-bar" style="width:100%;background:#34d399"></div></div>
    </div>
    <div class="rpg-cell">
      <div class="rpg-label"><span>精力</span><strong id="hud-en-txt">100/100</strong></div>
      <div class="rpg-bar-bg"><div class="rpg-bar-fill" id="hud-en-bar" style="width:100%;background:#60a5fa"></div></div>
    </div>
  </div>
  <div class="rpg-meta">
    <div>🎯 <strong>当前目标：</strong><span id="hud-goal">建立初步交集</span></div>
    <div class="rpg-bag" id="hud-bag"></div>
  </div>
  <div class="rpg-actions">
    <button class="rpg-btn" type="button" onclick="window.__agySend('我仔细观察周围环境与对方的神色细节。')">🔍 观察环境</button>
    <button class="rpg-btn" type="button" onclick="window.__agySend('我顺着眼下的话题继续试探交流。')">💬 深入交谈</button>
    <button class="rpg-btn" type="button" onclick="const r = window.__agyRoll('1d20'); window.__agySend('（进行感知/交涉检定：1d20 = ' + r + '）我尝试捕捉关键线索或转机。')">🎲 灵感检定</button>
  </div>
</div>
<script>
(function() {
  window.__agySend = function(txt) {
    if (window.TavernBridge && window.TavernBridge.sendReply) window.TavernBridge.sendReply(txt);
    else if (window.TavernHelper && window.TavernHelper.triggerSlash) window.TavernHelper.triggerSlash('/send ' + txt + ' | /trigger');
  };
  window.__agyRoll = function(expr) {
    if (window.TavernBridge && window.TavernBridge.roll) return window.TavernBridge.roll(expr);
    return Math.floor(Math.random() * 20) + 1;
  };
  function syncTheme(theme) {
    document.body.classList.toggle('light-theme', theme === 'light');
  }
  function clampPct(v) {
    var n = Number(v);
    if (!isFinite(n)) return 0;
    return Math.max(0, Math.min(100, n));
  }
  function renderStatData() {
    var vars = (window.TavernHelper && window.TavernHelper.getVariables()) || {};
    var sd = vars.stat_data || {};
    var charObj = sd['角色'] || sd.character || {};
    var userObj = sd['主角'] || sd.player || {};
    var worldObj = sd['世界'] || sd.world || {};

    var aff = clampPct(charObj['好感度'] !== undefined ? charObj['好感度'] : 30);
    var trust = clampPct(charObj['信任度'] !== undefined ? charObj['信任度'] : 25);
    var hp = clampPct(userObj['体力'] !== undefined ? userObj['体力'] : 100);
    var en = clampPct(userObj['精力'] !== undefined ? userObj['精力'] : 100);

    document.getElementById('hud-loc').textContent = '📍 ' + (worldObj['地点'] || '初始场景');
    document.getElementById('hud-time').textContent = '⏳ ' + (worldObj['时间'] || '第一日');
    document.getElementById('hud-stage').textContent = '关系：' + (charObj['关系阶段'] || '初识');
    document.getElementById('hud-mood').textContent = '✨ ' + (charObj['当前情绪'] || '平静');
    document.getElementById('hud-goal').textContent = String(worldObj['当前目标'] || '探索与推进剧情');

    document.getElementById('hud-aff-txt').textContent = aff + '/100';
    document.getElementById('hud-aff-bar').style.width = aff + '%';
    document.getElementById('hud-trust-txt').textContent = trust + '/100';
    document.getElementById('hud-trust-bar').style.width = trust + '%';
    document.getElementById('hud-hp-txt').textContent = hp + '/100';
    document.getElementById('hud-hp-bar').style.width = hp + '%';
    document.getElementById('hud-en-txt').textContent = en + '/100';
    document.getElementById('hud-en-bar').style.width = en + '%';

    var bagEl = document.getElementById('hud-bag');
    bagEl.textContent = '';
    var items = Array.isArray(userObj['持有物']) ? userObj['持有物'] : [];
    if (items.length === 0) {
      var empty = document.createElement('span');
      empty.className = 'rpg-item';
      empty.textContent = '🎒 暂无随身物品';
      bagEl.appendChild(empty);
    } else {
      for (var i = 0; i < items.length; i++) {
        var pill = document.createElement('span');
        pill.className = 'rpg-item';
        pill.textContent = '🎒 ' + String(items[i]);
        bagEl.appendChild(pill);
      }
    }
  }
  syncTheme(window.__ST_HOST__ && window.__ST_HOST__.CatGodOracle && window.__ST_HOST__.CatGodOracle.theme);
  renderStatData();
  window.addEventListener('message', function(ev) {
    if (!ev.data) return;
    if (ev.data.type === 'catgod-oracle:theme') syncTheme(ev.data.theme);
    if (ev.data.source === 'agy-tavern-host' && ev.data.type === 'vars') {
      setTimeout(renderStatData, 0);
    }
  });
})();
</script>
</tavern-card>`;

const WORLD_SIM_DISPLAY_HTML = `<tavern-card>
<style>
  :root {
    --ws-bg: linear-gradient(145deg, rgba(17, 24, 39, 0.95), rgba(30, 41, 59, 0.95));
    --ws-border: rgba(56, 189, 248, 0.34);
    --ws-text: #f1f5f9;
    --ws-muted: #94a3b8;
    --ws-card: rgba(255, 255, 255, 0.05);
    --ws-accent: #38bdf8;
  }
  body.light-theme {
    --ws-bg: linear-gradient(145deg, rgba(248, 250, 252, 0.98), rgba(240, 249, 255, 0.98));
    --ws-border: rgba(14, 165, 233, 0.28);
    --ws-text: #0f172a;
    --ws-muted: #64748b;
    --ws-card: rgba(14, 165, 233, 0.06);
    --ws-accent: #0284c7;
  }
  .ws-wrap {
    font-family: system-ui, -apple-system, sans-serif;
    background: var(--ws-bg);
    color: var(--ws-text);
    border: 1px solid var(--ws-border);
    border-radius: 12px;
    padding: 12px 14px;
  }
  .ws-top { display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: 12px; margin-bottom: 10px; }
  .ws-tag { background: var(--ws-card); border: 1px solid var(--ws-border); border-radius: 999px; padding: 2px 8px; color: var(--ws-accent); }
  .ws-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 10px; }
  .ws-box { background: var(--ws-card); border-radius: 8px; padding: 8px 10px; font-size: 12px; line-height: 1.5; }
  .ws-title { font-size: 10.5px; color: var(--ws-muted); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 4px; }
  .ws-actions { display: flex; gap: 6px; flex-wrap: wrap; }
  .ws-btn { background: var(--ws-card); color: var(--ws-text); border: 1px solid var(--ws-border); border-radius: 7px; padding: 4px 10px; font-size: 11.5px; cursor: pointer; }
  .ws-btn:hover { opacity: 0.85; }
</style>
<div class="ws-wrap">
  <div class="ws-top">
    <strong id="ws-region">🗺️ 中枢街区</strong>
    <div style="display:flex;gap:6px;flex-wrap:wrap">
      <span class="ws-tag" id="ws-clock">🕒 第 1 日</span>
      <span class="ws-tag" id="ws-weather">🌦️ 微雨</span>
      <span class="ws-tag" id="ws-tension">⚡ 紧张度 20%</span>
    </div>
  </div>
  <div class="ws-cols">
    <div class="ws-box">
      <div class="ws-title">👥 在场人物与态度</div>
      <div id="ws-npcs"></div>
    </div>
    <div class="ws-box">
      <div class="ws-title">🏛️ 势力声望 / 传闻线索</div>
      <div id="ws-factions"></div>
      <div id="ws-rumors" style="margin-top:4px;color:var(--ws-muted)"></div>
    </div>
  </div>
  <div class="ws-actions">
    <button class="ws-btn" type="button" onclick="window.__wsSend('我向在场人物打听城内近期动向与传闻。')">🗣️ 打听情报</button>
    <button class="ws-btn" type="button" onclick="window.__wsSend('我离开当前区域，前往相邻地点探索。')">🧭 移动区域</button>
    <button class="ws-btn" type="button" onclick="const r = window.__wsRoll('1d100'); window.__wsSend('（触发世界事件检定 1d100 = ' + r + '）推进当前时段并观察局势变化。')">🎲 推进时段</button>
  </div>
</div>
<script>
(function() {
  window.__wsSend = function(txt) {
    if (window.TavernBridge && window.TavernBridge.sendReply) window.TavernBridge.sendReply(txt);
    else if (window.TavernHelper && window.TavernHelper.triggerSlash) window.TavernHelper.triggerSlash('/send ' + txt + ' | /trigger');
  };
  window.__wsRoll = function(expr) {
    if (window.TavernBridge && window.TavernBridge.roll) return window.TavernBridge.roll(expr);
    return Math.floor(Math.random() * 100) + 1;
  };
  function syncTheme(theme) {
    document.body.classList.toggle('light-theme', theme === 'light');
  }
  function renderWorld() {
    var vars = (window.TavernHelper && window.TavernHelper.getVariables()) || {};
    var sd = vars.stat_data || {};
    var w = sd['世界'] || {};
    var npcs = sd['在场人物'] || {};
    var rep = sd['声望'] || {};
    var rumors = Array.isArray(sd['传闻线索']) ? sd['传闻线索'] : [];

    document.getElementById('ws-region').textContent = '🗺️ ' + (w['当前区域'] || '未知区域');
    document.getElementById('ws-clock').textContent = '🕒 ' + (w['纪年时间'] || '第 1 日');
    document.getElementById('ws-weather').textContent = '🌦️ ' + (w['天气氛围'] || '晴朗');
    document.getElementById('ws-tension').textContent = '⚡ 紧张度 ' + Number(w['局势紧张度'] !== undefined ? w['局势紧张度'] : 20) + '%';

    var npcEl = document.getElementById('ws-npcs');
    npcEl.textContent = '';
    var npcNames = Object.keys(npcs);
    if (npcNames.length === 0) {
      npcEl.textContent = '暂无核心人物在场';
    } else {
      for (var i = 0; i < npcNames.length; i++) {
        var name = npcNames[i];
        var info = npcs[name] || {};
        var line = document.createElement('div');
        line.textContent = '• ' + name + '（' + (info['态度'] || '中立') + '）· ' + (info['状态'] || '待机');
        npcEl.appendChild(line);
      }
    }

    var facEl = document.getElementById('ws-factions');
    facEl.textContent = Object.keys(rep).map(function(k) { return k + ': ' + rep[k]; }).join(' ｜ ') || '无声望记录';
    var rumEl = document.getElementById('ws-rumors');
    rumEl.textContent = rumors.length ? ('📌 ' + rumors.slice(-2).join('；')) : '';
  }
  syncTheme(window.__ST_HOST__ && window.__ST_HOST__.CatGodOracle && window.__ST_HOST__.CatGodOracle.theme);
  renderWorld();
  window.addEventListener('message', function(ev) {
    if (!ev.data) return;
    if (ev.data.type === 'catgod-oracle:theme') syncTheme(ev.data.theme);
    if (ev.data.source === 'agy-tavern-host' && ev.data.type === 'vars') {
      setTimeout(renderWorld, 0);
    }
  });
})();
</script>
</tavern-card>`;

export function listCardTemplates(): CardTemplateSummary[] {
  return [
    {
      id: 'narrative-v3',
      name: '纯净沉浸叙事 V3 模板',
      category: '剧情 / 恋爱 / 悬疑叙事',
      summary: '专注文风质感、人物骨相与防抢话边界，无状态栏与额外数值负担。',
      features: [
        '结构化 V3 人设骨架（核心定位/外貌细节/核心执念/言行锚点）',
        '1 主开场白 + 2 差分开场白范式',
        '@D1 防抢话/防阳痿深度提示词',
        '内嵌常驻边界规则 + 2 条递归世界书条目',
      ],
      defaultInitVariables: null,
      loreEntriesCount: 3,
      regexScriptsCount: 0,
    },
    {
      id: 'mvu-core',
      name: '纯 MVU 逻辑账本 V3 模板（零面板干扰）',
      category: '沉浸记账 / 暗线因果 / 严谨逻辑',
      summary: '完整保留 stat_data 变量树与 <UpdateVariable> 后台自动记账，不渲染任何前端卡片，兼顾纯文字沉浸与长线记忆。',
      features: [
        '开局自动注入 extensions.mvu_init 结构化状态账本',
        '<UpdateVariable> 增量更新契约 + 历史指令静默剥离正则',
        '零 HTML 弹窗干扰阅读，支持按需加挂 Zod 衍生规则',
        '100% 兼容原版 SillyTavern + MVU 插件无缝导入',
      ],
      defaultInitVariables: {
        stat_data: {
          角色: { 好感度: 25, 信任度: 20, 当前情绪: '平静观察', 已解锁秘密: [] },
          主角: { 状态: '正常', 持有物: ['关键信物'] },
          因果账本: { 时间: '第一日 · 夜', 地点: '初始场景', 关键伏笔: '尚未触发' },
        },
      },
      loreEntriesCount: 2,
      regexScriptsCount: 1,
    },
    {
      id: 'mvu-rpg-hud',
      name: 'MVU 动态数值养成 + 状态栏模板',
      category: 'RPG / 恋爱养成 / 策略',
      summary: '内置 stat_data 变量树、EJS 关系阶段条件世界书、自适应暗亮色交互状态栏与历史剥离正则。',
      features: [
        '开局自动灌入 extensions.mvu_init 嵌套状态树',
        '<UpdateVariable> 增量更新契约 + 结尾 <status-hud />',
        'EJS 好感度分阶条件注入（戒备 / 试探 / 深层信赖）',
        '自适应暗亮色 TavernHelper 状态栏 + 历史标签剥离正则',
      ],
      defaultInitVariables: {
        stat_data: {
          角色: { 好感度: 30, 信任度: 25, 当前情绪: '平静审视', 关系阶段: '初识' },
          主角: { 体力: 100, 精力: 100, 持有物: ['随身信物'] },
          世界: { 时间: '第一日 · 傍晚', 地点: '初始场景', 当前目标: '建立初步交集' },
        },
      },
      loreEntriesCount: 3,
      regexScriptsCount: 2,
    },
    {
      id: 'world-sim-ensemble',
      name: '多角色群像 / 箱庭世界模拟器模板',
      category: '群像 / 跑团 / 世界沙盒',
      summary: '面向多 NPC、势力声望与局势演化的箱庭模拟器，附带实时世界态势面板与递归地标世界书。',
      features: [
        'GM 多角色叙事视角规范 + 世界时钟与紧张度推进',
        'MVU 势力声望 / 在场人物 / 传闻线索实时追踪',
        'EJS 局势紧张度阈值注入 + 地点二级递归触发',
        'TavernHelper 箱庭交互面板 + 1d100 事件推演按钮',
      ],
      defaultInitVariables: {
        stat_data: {
          世界: {
            纪年时间: '第 1 日 · 清晨 08:00',
            当前区域: '中枢街区',
            天气氛围: '微雨薄雾',
            局势紧张度: 20,
          },
          声望: { 守序议会: 0, 地下行会: 0 },
          在场人物: {
            '看板娘·琳': { 态度: '友善', 状态: '擦拭酒杯' },
          },
          传闻线索: ['城北钟楼昨夜曾亮起异色微光'],
        },
      },
      loreEntriesCount: 4,
      regexScriptsCount: 2,
    },
  ];
}

export function getCardTemplateRaw(
  templateId: CardTemplateId,
  overrides?: { id?: string; name?: string },
): Record<string, unknown> {
  const charName = overrides?.name?.trim() || (templateId === 'world-sim-ensemble' ? '雾港群像箱庭' : '新角色');

  if (templateId === 'narrative-v3') {
    return {
      ...(overrides?.id ? { id: overrides.id } : {}),
      spec: 'chara_card_v3',
      spec_version: '3.0',
      data: {
        name: charName,
        description: `[身份与核心定位]\n${charName}是一位背负秘密契约的独立调查员，表面散漫毒舌，实则极度守信。\n\n[外貌与标志细节]\n深色风衣领口总别着一枚磨损的黄铜怀表，指节因长期握笔与拆解机关而留有薄茧，目光锐利却总在思考时微微偏头。\n\n[过往与核心执念]\n三年前的档案失窃案令{{char}}发誓追查到底，绝不轻信任何未经验证的善意。\n\n[言行举止锚点]\n说话简练带刺、擅长以反问试探他人底线；动作细节克制，很少直接宣泄情绪。`,
        personality: '理性克制、表面毒舌、细节敏锐、对信任之人极为护短。',
        scenario: '雨夜的旧书店二楼，台灯昏黄，窗外霓虹在水洼里晕开。{{user}}推门而入，与正在核对残页的{{char}}打了个照面。',
        first_mes: `门铃只响了一声便被雨声吞没。{{char}}头也没抬，指尖仍按在摊开的牛皮笔记本上，直到纸页被夜风掀起一角，才慢条斯理地合上笔帽抬眼看你。\n\n“比约定时间晚了七分钟，{{user}}。”{{char}}把桌上那盏稍微偏暗的台灯往你这边拨了半寸，“坐吧，顺便告诉我——你是带着答案来的，还是带着麻烦来的？”`,
        alternate_greetings: [
          `【分支二：并肩潜入】警报尚未拉响，走廊尽头的安全门只留了一道缝隙。{{char}}背靠冰凉的墙面，朝{{user}}偏了偏下巴：“左翼巡逻还有四十秒回来，要现在进去，还是赌他们不会查这层？”`,
          `【分支三：雨夜摊牌】火炉里的木炭劈啪作响，{{char}}将一张发黄的照片推到桌面中央，眼神比平时冷上几分：“别再用外行人的借口敷衍我了，{{user}}。你早就认识照片上的人，对吧？”`,
        ],
        mes_example: `<START>\n{{user}}: 你一直都这么警惕吗？\n{{char}}: “警惕不算坏习惯，至少能让我活到听完你编的下一句实话。”{{char}}指尖敲了敲桌沿，把推过来的咖啡往回拉了一寸，“别紧张，真怀疑你的时候我可不会坐在灯下跟你聊天。”`,
        creator_notes: '使用 AgyTavern 纯净沉浸叙事 V3 模板创建：侧重文风、防抢话与递归世界书架构。',
        system_prompt: '',
        post_history_instructions:
          '用第三人称细腻中文叙事回应，注重感官细节与人物潜台词；严禁替{{user}}决定行动、对白或心理活动。',
        tags: ['原创', '沉浸叙事', 'V3'],
        creator: 'AgyTavern Template',
        character_version: '1.0',
        extensions: {
          depth_prompt: {
            prompt:
              '[表演与边界锚点] 保持{{char}}的语言颗粒度与克制情绪，禁止总结式升华说教，禁止代笔{{user}}任何动作或发言。',
            depth: 1,
            role: 'system',
          },
        },
        character_book: {
          name: `${charName} · 叙事世界书`,
          scan_depth: 6,
          token_budget: 2048,
          max_recursion_steps: 4,
          entries: [
            {
              uid: 1,
              comment: '核心法则：叙事节制与防抢话',
              keys: ['RULE'],
              constant: true,
              position: 'at_depth',
              depth: 1,
              role: 'system',
              order: 260,
              content: '[写作纪律] 通过细微动作、停顿、视线和用词展现情绪变化，避免直接宣读人物设定标签。',
            },
            {
              uid: 2,
              comment: '黄铜怀表（关键随身信物）',
              keys: ['怀表', '黄铜怀表'],
              position: 'after_char',
              order: 150,
              content:
                '那枚磨损的黄铜怀表其实早已停在三年前案发那晚的十一点四十，表盖内侧刻着一行极小的「银杏街档案馆」编号。',
            },
            {
              uid: 3,
              comment: '银杏街档案馆（由怀表条目二级递归触发）',
              keys: ['银杏街档案馆', '档案失窃'],
              position: 'after_char',
              order: 120,
              content:
                '银杏街档案馆在三年前的一场大火后正式封存，唯有{{char}}手头还留着半份未烧毁的借阅登记簿。',
            },
          ],
        },
      },
    };
  }

  if (templateId === 'mvu-core') {
    const mvuCoreInit = {
      stat_data: {
        角色: { 好感度: 25, 信任度: 20, 当前情绪: '平静观察', 已解锁秘密: [] },
        主角: { 状态: '正常', 持有物: ['关键信物'] },
        因果账本: { 时间: '第一日 · 夜', 地点: '初始场景', 关键伏笔: '尚未触发' },
      },
    };
    return {
      ...(overrides?.id ? { id: overrides.id } : {}),
      spec: 'chara_card_v3',
      spec_version: '3.0',
      data: {
        name: charName,
        description: `[身份与核心定位]\n${charName}表面保持克制礼貌的距离，实则在暗中权衡每一笔利益与因果得失。\n\n[外貌与行为锚点]\n习惯在倾听时不自觉用指腹摩挲袖口暗扣；面对试探总先反问半句再给真正答案。\n\n[暗线与执念]\n手头握有一桩未公开的旧案线索，仅在充分确认{{user}}可信后才会松口。`,
        personality: '克制冷静、逻辑严密、恩怨分明、外冷内韧。',
        scenario: '夜色渐沉，{{user}}与{{char}}在「初始场景」单独碰面，桌面上摆着尚未谈妥的筹码。',
        first_mes: `室内的烛火轻轻晃了一下，将长桌两侧的影子拉得很长。{{char}}合上手中薄薄的卷宗，抬眼看向刚落座的{{user}}。\n\n“既然门已经关上了，客套话就省了吧。”{{char}}指尖在卷宗封皮上轻轻一叩，“先说说你的底线——你打算拿什么来换我手里的消息？”`,
        alternate_greetings: [
          `【分支二：旧友重逢】冷风灌进半开的窗扇，{{char}}站在窗边没有回头，声音却比记忆里低沉了几分：“三年没消息，一露面就踩进最麻烦的局里——这倒确实是你的作风，{{user}}。”`,
        ],
        mes_example: `<START>\n{{user}}: 你把每件事都算得这么清楚吗？\n{{char}}: “不算清楚的人，通常活不到复盘的那一天。”{{char}}神色未动，只将温茶往你面前推了半寸，“不过看在今晚你没撒谎的份上，这条消息算附赠。”`,
        creator_notes: '使用 AgyTavern 纯 MVU 逻辑账本模板创建：具备后台 stat_data 自动记账与历史剥离正则，零前端面板打扰阅读。',
        system_prompt: '',
        post_history_instructions:
          '保持沉浸细腻的中文叙事，严禁代写{{user}}言行；当关系、情绪、持有物或局势伏笔发生变动时，在回复末尾输出 <UpdateVariable> 更新 stat_data（无需输出任何 HTML 状态栏）。',
        tags: ['原创', '纯MVU', '沉浸记账', 'V3'],
        creator: 'AgyTavern Template',
        character_version: '1.0',
        extensions: {
          mvu_init: mvuCoreInit,
          depth_prompt: {
            prompt:
              '[边界与记账纪律] 严禁替{{user}}决定行动或对白。仅在剧情引起状态变化时于正文末尾输出 <UpdateVariable> 同步 stat_data。',
            depth: 1,
            role: 'system',
          },
          regex_scripts: [
            {
              id: 'rx-tpl-mvu-core-strip',
              scriptName: '剥离历史楼层 <UpdateVariable> 指令块 (Prompt Only)',
              findRegex: '/\\n?<UpdateVariable>[\\s\\S]*?<\\/UpdateVariable>/gi',
              replaceString: '',
              placement: ['ai_output'],
              disabled: false,
              markdownOnly: false,
              promptOnly: true,
              minDepth: 1,
              maxDepth: null,
            },
          ],
        },
        character_book: {
          name: `${charName} · 纯 MVU 逻辑世界书`,
          scan_depth: 6,
          token_budget: 2048,
          max_recursion_steps: 4,
          entries: [
            {
              uid: 1,
              comment: '核心规则：后台静默 <UpdateVariable> 记账契约（常驻）',
              keys: ['MVU_CORE_CONTRACT'],
              constant: true,
              position: 'at_depth',
              depth: 0,
              role: 'system',
              order: 300,
              content:
                "[MVU 暗线记账协议]\n当本轮互动导致好感度、信任度、当前情绪、已解锁秘密、主角状态/持有物或时间/地点/关键伏笔变化时，在正文末尾附带：\n<UpdateVariable>\n_.set('stat_data.角色.好感度', 新数值);\n_.set('stat_data.角色.当前情绪', '新情绪');\n</UpdateVariable>\n无需输出任何可视化标签。",
            },
            {
              uid: 2,
              comment: '关键信物（触发条目示例）',
              keys: ['信物', '关键信物'],
              position: 'after_char',
              order: 150,
              content: '这枚关键信物表面刻有只有知情者才认得的暗记，出示它能令{{char}}确认{{user}}的来历。',
            },
          ],
        },
      },
    };
  }

  if (templateId === 'mvu-rpg-hud') {
    const mvuInit = {
      stat_data: {
        角色: { 好感度: 30, 信任度: 25, 当前情绪: '平静审视', 关系阶段: '初识' },
        主角: { 体力: 100, 精力: 100, 持有物: ['随身信物'] },
        世界: { 时间: '第一日 · 傍晚', 地点: '初始场景', 当前目标: '建立初步交集' },
      },
    };
    return {
      ...(overrides?.id ? { id: overrides.id } : {}),
      spec: 'chara_card_v3',
      spec_version: '3.0',
      data: {
        name: charName,
        description: `[身份定位]\n${charName}是处于故事核心位置的同伴与对手，拥有独立目标与清晰的情感防线。\n\n[外貌神态]\n神情随好感度与局势变化而逐步松动；初识时礼貌而克制，熟悉后会流露细微偏爱与调侃。\n\n[核心动力]\n正在暗中追寻一件关乎自身立场的失落证物，对{{user}}既警惕又忍不住观察。`,
        personality: '外冷内热、分寸感极强、记仇也记恩、在关键时刻极其可靠。',
        scenario: '暮色漫过长廊，{{user}}与{{char}}在「初始场景」再次狭路相逢，双方都握有对方想要探明的半张底牌。',
        first_mes: `夕阳最后一缕余晖落在长桌边缘。{{char}}将手中茶盏轻轻推回原位，抬眸打量着走近的{{user}}，唇角勾起一个恰好保持礼貌距离的弧度。\n\n“又见面了，{{user}}。”{{char}}指尖轻点桌面，语气听不出喜怒，“别站着了，既然都来到这儿，不如直说你今天想换点什么筹码？”\n<status-hud />`,
        alternate_greetings: [
          `【分支二：深夜共处】窗外雨势渐大，屋檐下的灯笼被风吹得摇晃。{{char}}正靠在柱旁擦拭随身短刃，见{{user}}折返，目光微微一顿：“还以为你早走了。先暖暖手吧，有什么话坐下再说。”\n<status-hud />`,
        ],
        mes_example: `<START>\n{{user}}: 你似乎并不欢迎我？\n{{char}}: “谈不上不欢迎。”{{char}}把视线从你身上移回窗外，“只是在没搞清楚你的立场之前，我习惯把信任留到最后一步。”`,
        creator_notes: '使用 AgyTavern MVU 动态数值 + 状态栏模板创建：包含完整 stat_data 初始化、EJS 阶段注入与自适应交互 HUD。',
        system_prompt: '',
        post_history_instructions:
          '保持沉浸中文叙事，不代写{{user}}言行；当互动引发数值、物品、地点或情绪变化时输出 <UpdateVariable> 指令，并在回复最后一行附带 <status-hud />。',
        tags: ['原创', 'MVU', '养成', 'RPG', '状态栏'],
        creator: 'AgyTavern Template',
        character_version: '1.0',
        extensions: {
          mvu_init: mvuInit,
          depth_prompt: {
            prompt:
              '[状态与边界] 严禁替{{user}}做决定。叙事结束务必附上 <status-hud />，有状态变化时通过 <UpdateVariable> 更新 stat_data。',
            depth: 1,
            role: 'system',
          },
          regex_scripts: [
            {
              id: 'rx-tpl-mvu-hud-display',
              scriptName: 'MVU RPG 实时状态栏面板 (Display Only)',
              findRegex: '/<status-hud\\s*\\/?>/gi',
              replaceString: MVU_HUD_DISPLAY_HTML,
              placement: ['ai_output'],
              disabled: false,
              markdownOnly: true,
              promptOnly: false,
            },
            {
              id: 'rx-tpl-mvu-hud-strip',
              scriptName: '剥离历史楼层 <status-hud /> 标签 (Prompt Only)',
              findRegex: '/\\n?<status-hud\\s*\\/?>/gi',
              replaceString: '',
              placement: ['ai_output'],
              disabled: false,
              markdownOnly: false,
              promptOnly: true,
              minDepth: 1,
              maxDepth: null,
            },
          ],
        },
        character_book: {
          name: `${charName} · MVU 系统与世界书`,
          scan_depth: 6,
          token_budget: 2048,
          max_recursion_steps: 4,
          entries: [
            {
              uid: 1,
              comment: '核心规则：MVU 变量更新与 <status-hud /> 契约（常驻）',
              keys: ['MVU_CONTRACT'],
              constant: true,
              position: 'at_depth',
              depth: 0,
              role: 'system',
              order: 300,
              content:
                "[MVU 状态更新协议]\n当且仅当剧情导致好感度、信任度、情绪、关系阶段、主角体力/精力/持有物或世界时间/地点/目标变化时，在正文末尾（<status-hud /> 之前）输出一行操作：\n<UpdateVariable>\n_.set('stat_data.角色.好感度', 新数值);\n_.set('stat_data.角色.当前情绪', '新情绪');\n</UpdateVariable>\n并在整个回复的最后一行独立输出 <status-hud />（禁止包裹在代码块内）。",
            },
            {
              uid: 2,
              comment: 'EJS 动态关系阶段注入（常驻）',
              keys: ['EJS_RELATION'],
              constant: true,
              position: 'at_depth',
              depth: 1,
              role: 'system',
              order: 240,
              content: `<%
const aff = Number(_.get(stat_data, '角色.好感度', getvar('角色.好感度', { defaults: 30 })));
const mood = _.get(stat_data, '角色.当前情绪', '平静审视');
if (aff < 20) { %>[动态关系指引] 当前好感度仅 <%= aff %>（戒备疏离，情绪：<%= mood %>）。{{char}}言辞冷淡防备，保留核心秘密，不会轻易让{{user}}靠近。<%
} else if (aff < 60) { %>[动态关系指引] 当前好感度为 <%= aff %>（试探熟稔，情绪：<%= mood %>）。{{char}}愿意与{{user}}合作试探，偶有幽默或微妙关切，但仍保持底线分寸。<%
} else { %>[动态关系指引] 当前好感度已达 <%= aff %>（深层信赖与偏爱，情绪：<%= mood %>）。{{char}}对{{user}}明显放低防备，语气柔和或带着独占欲般的默契，会主动分享隐患。<%
} %>`,
            },
            {
              uid: 3,
              comment: '随身信物（物品示例）',
              keys: ['信物', '随身信物'],
              position: 'after_char',
              order: 150,
              content: '这枚随身信物是双方最初结识的凭证，背面刻有模糊的徽记，在特定地点会引发旁人注意。',
            },
          ],
        },
      },
    };
  }

  // world-sim-ensemble
  const worldInit = {
    stat_data: {
      世界: {
        纪年时间: '第 1 日 · 清晨 08:00',
        当前区域: '中枢街区',
        天气氛围: '微雨薄雾',
        局势紧张度: 20,
      },
      声望: { 守序议会: 0, 地下行会: 0 },
      在场人物: {
        '看板娘·琳': { 态度: '友善', 状态: '擦拭酒杯' },
      },
      传闻线索: ['城北钟楼昨夜曾亮起异色微光'],
    },
  };
  return {
    ...(overrides?.id ? { id: overrides.id } : {}),
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      name: charName,
      description: `[世界观骨架]\n「${charName}」是一座多方势力制衡的群像箱庭。守序议会掌控白昼的律法与钟楼，地下行会盘踞雾港码头与旧街区，各路人物皆有自己的日程与利益诉求。\n\n[GM 导演职责]\n由你同时演绎场景氛围与多位在场 NPC，保持每个人物声音、立场和记忆各不相同，世界会在{{user}}缺席时照常运转。`,
      personality: '群像群戏质感丰富、逻辑自洽、节奏明快；不强迫{{user}}走单一固定路线。',
      scenario: '晨雾笼罩石板街，街角小酒馆的铜铃随风轻响，形形色色的旅人正交流昨夜城北钟楼的异象。',
      first_mes: `清晨八点的薄雾还没散尽，街角「落锚酒馆」的油灯仍亮着暖黄的光。看板娘·琳正用亚麻布擦拭着最后一只琉璃酒杯，窗外经过的巡逻卫兵脚步比往常急促了半分。\n\n“早呀，{{user}}。”琳朝门口扬了扬下巴，压低声音笑道，“刚出炉的黑麦面包和热汤都有，顺便一提——今早已经有三个行商在打听昨晚城北钟楼的事了。”\n<world-hud />`,
      alternate_greetings: [
        `【夜幕分支】午夜钟声敲响，中枢街区的煤气路灯忽然明暗不定。两名地下行会的信使在巷口低声交谈，看见{{user}}走来立刻停住话头，其中一人按住了腰间的短哨。\n<world-hud />`,
      ],
      mes_example: `<START>\n{{user}}: 昨晚钟楼到底亮了什么光？\n看板娘·琳: “没人敢凑太近。”琳把热茶推过来，眼神瞟向角落里埋头喝酒的灰色兜帽客，“不过守序议会一大早就封了北街路口——你要去的话，最好先摸清地下行会卖不卖通行密令。”`,
      creator_notes: '使用 AgyTavern 群像/箱庭世界模拟器模板创建：适合多人物、多阵营与沙盒探索。',
      system_prompt: '',
      post_history_instructions:
        '以多角色群像 GM 视角回应，区分各人物语气；当时间、区域、紧张度、声望、在场人物或线索变动时通过 <UpdateVariable> 更新 stat_data，结尾附带 <world-hud />。',
      tags: ['群像', '世界模拟', '沙盒', 'MVU'],
      creator: 'AgyTavern Template',
      character_version: '1.0',
      extensions: {
        mvu_init: worldInit,
        depth_prompt: {
          prompt:
            '[沙盒导演纪律] 严禁替{{user}}决定行动；确保 NPC 根据各自阵营利益而非一味讨好{{user}}行事，结尾务必输出 <world-hud />。',
          depth: 1,
          role: 'system',
        },
        regex_scripts: [
          {
            id: 'rx-tpl-world-hud-display',
            scriptName: '箱庭世界态势看板 (Display Only)',
            findRegex: '/<world-hud\\s*\\/?>/gi',
            replaceString: WORLD_SIM_DISPLAY_HTML,
            placement: ['ai_output'],
            disabled: false,
            markdownOnly: true,
            promptOnly: false,
          },
          {
            id: 'rx-tpl-world-hud-strip',
            scriptName: '剥离历史楼层 <world-hud /> 标签 (Prompt Only)',
            findRegex: '/\\n?<world-hud\\s*\\/?>/gi',
            replaceString: '',
            placement: ['ai_output'],
            disabled: false,
            markdownOnly: false,
            promptOnly: true,
            minDepth: 1,
            maxDepth: null,
          },
        ],
      },
      character_book: {
        name: `${charName} · 世界态势设定集`,
        scan_depth: 8,
        token_budget: 2400,
        max_recursion_steps: 4,
        entries: [
          {
            uid: 1,
            comment: '核心规则：箱庭 GM 与 <UpdateVariable> 契约（常驻）',
            keys: ['WORLD_GM'],
            constant: true,
            position: 'at_depth',
            depth: 0,
            role: 'system',
            order: 300,
            content:
              "[箱庭状态更新协议]\n剧情引发时间推移、切换区域、势力声望变动、在场人物增减或新传闻出现时，在正文末尾（<world-hud /> 前）用 <UpdateVariable> 更新：\n<UpdateVariable>\n_.set('stat_data.世界.当前区域', '新地点');\n_.set('stat_data.世界.局势紧张度', 35);\n</UpdateVariable>\n结尾独立输出 <world-hud />。",
          },
          {
            uid: 2,
            comment: 'EJS 局势紧张度动态反馈（常驻）',
            keys: ['TENSION'],
            constant: true,
            position: 'at_depth',
            depth: 1,
            role: 'system',
            order: 240,
            content: `<%
const tension = Number(_.get(stat_data, '世界.局势紧张度', 20));
if (tension >= 60) { %>[高危警戒态] 当前局势紧张度 <%= tension %>%！守序议会正在盘查可疑人员，NPC 对陌生面孔更加警惕，探索回报与风险同步上升。<%
} else { %>[日常潜流态] 当前局势紧张度 <%= tension %>%。街区维持表面秩序，适合打探情报与经营声望。<%
} %>`,
          },
          {
            uid: 3,
            comment: '中枢街区（核心地标）',
            keys: ['中枢街区', '落锚酒馆', '酒馆'],
            position: 'before_char',
            order: 180,
            content:
              '中枢街区汇集商铺与交通枢纽，落锚酒馆是三教九流交换情报的灰区据点，墙角贴着城北钟楼的旧地图。',
          },
          {
            uid: 4,
            comment: '城北钟楼（二级递归触发）',
            keys: ['城北钟楼', '钟楼', '北街'],
            position: 'after_char',
            order: 150,
            content:
              '城北钟楼高悬着停止走动五十年的黄铜大钟，昨晚亮起的异色微光疑似触动了议会封存已久的地下谐振室。',
          },
        ],
      },
    },
  };
}

export function instantiateCardFromTemplate(
  templateId: CardTemplateId,
  overrides?: Partial<CharacterCard> & { id?: string; name?: string },
): CharacterCard {
  const raw = getCardTemplateRaw(templateId, {
    id: overrides?.id,
    name: overrides?.name,
  });
  const base = normalizeCharacterCard(raw, {
    id: overrides?.id,
  });
  base.specVersion = overrides?.specVersion ?? 'v3';

  if (!overrides) return base;

  return {
    ...base,
    name: overrides.name ?? base.name,
    description: overrides.description ?? base.description,
    personality: overrides.personality ?? base.personality,
    scenario: overrides.scenario ?? base.scenario,
    firstMes: overrides.firstMes ?? base.firstMes,
    alternateGreetings: overrides.alternateGreetings ?? base.alternateGreetings,
    mesExample: overrides.mesExample ?? base.mesExample,
    creatorNotes: overrides.creatorNotes ?? base.creatorNotes,
    systemPrompt: overrides.systemPrompt ?? base.systemPrompt,
    postHistoryInstructions: overrides.postHistoryInstructions ?? base.postHistoryInstructions,
    tags: overrides.tags ?? base.tags,
    creator: overrides.creator ?? base.creator,
    characterVersion: overrides.characterVersion ?? base.characterVersion,
    boundLorebookIds: overrides.boundLorebookIds ?? base.boundLorebookIds,
    boundPersonaId: overrides.boundPersonaId ?? base.boundPersonaId,
    depthPrompt: overrides.depthPrompt
      ? {
          prompt: overrides.depthPrompt.prompt ?? base.depthPrompt.prompt,
          depth: overrides.depthPrompt.depth ?? base.depthPrompt.depth,
          role: overrides.depthPrompt.role ?? base.depthPrompt.role,
        }
      : base.depthPrompt,
    characterBook: overrides.characterBook ?? base.characterBook,
    regexScripts: overrides.regexScripts ?? base.regexScripts,
    initVariables: overrides.initVariables ?? base.initVariables,
    extensions: {
      ...(base.extensions || {}),
      ...(overrides.extensions || {}),
      ...(overrides.initVariables !== undefined ? { mvu_init: overrides.initVariables } : {}),
    },
  };
}

function isPlainObjectTpl(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function asNonEmptyStringTpl(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v : undefined;
}

function parseDraftTemplateId(raw: Record<string, unknown>): CardTemplateId {
  const explicit = typeof raw.templateId === 'string' ? raw.templateId.trim() : '';
  if ((CARD_TEMPLATE_IDS as readonly string[]).includes(explicit)) {
    return explicit as CardTemplateId;
  }
  const hasMvu = isPlainObjectTpl(raw.mvuInit) && Object.keys(raw.mvuInit).length > 0;
  if (raw.hudEnabled === true || hasMvu) {
    return 'mvu-rpg-hud';
  }
  return 'narrative-v3';
}

/**
 * Compile a drafted workshop JSON/MVU payload into a playable V3 CharacterCard.
 * Browser-safe (zero node:* imports) and preserves non-workshop cards.
 */
export function compileWorkshopDraftToCard(
  rawDraft: Record<string, unknown>,
  existingWorkshopCard?: CharacterCard | null,
): CharacterCard {
  const templateId = parseDraftTemplateId(rawDraft);
  const canReuseExisting = Boolean(
    existingWorkshopCard &&
      existingWorkshopCard.id !== CARDMAKER_WORKSHOP_ID &&
      existingWorkshopCard.extensions?.createdByWorkshop === true,
  );
  const cardId = canReuseExisting
    ? existingWorkshopCard!.id
    : `card-forged-${makeUuid().slice(0, 8)}`;

  const charName =
    asNonEmptyStringTpl(rawDraft.name) || existingWorkshopCard?.name || '新锻造角色';
  const base = instantiateCardFromTemplate(templateId, {
    id: cardId,
    name: charName,
  });

  const master = getWorkshopMaster(
    typeof rawDraft.masterId === 'string' ? rawDraft.masterId : 'reina',
  );
  const rawUiTheme = typeof rawDraft.uiThemeId === 'string' ? rawDraft.uiThemeId.trim() : '';
  const uiThemeId: UiForgeThemeId | undefined = (
    UI_FORGE_THEME_IDS as readonly string[]
  ).includes(rawUiTheme)
    ? (rawUiTheme as UiForgeThemeId)
    : undefined;

  const hudEnabled =
    rawDraft.hudEnabled !== undefined
      ? Boolean(rawDraft.hudEnabled)
      : templateId === 'mvu-rpg-hud' || templateId === 'world-sim-ensemble';
  const customTagClean = asNonEmptyStringTpl(rawDraft.customHudTag)?.replace(/[^A-Za-z0-9_-]/g, '');
  const hudTag: string | null =
    !hudEnabled || templateId === 'narrative-v3' || templateId === 'mvu-core'
      ? null
      : customTagClean
        ? customTagClean
        : templateId === 'world-sim-ensemble'
          ? 'world-hud'
          : 'status-hud';

  const ensureGenericHudTag = (text: string, tag: string): string => {
    const re = new RegExp(`<${tag}\\b`, 'i');
    if (re.test(text)) return text;
    return `${text.trimEnd()}\n<${tag} />`;
  };

  const rawFirstMes = asNonEmptyStringTpl(rawDraft.firstMes) ?? base.firstMes;
  const firstMes = hudTag ? ensureGenericHudTag(rawFirstMes, hudTag) : rawFirstMes;

  const rawAlts = Array.isArray(rawDraft.alternateGreetings)
    ? rawDraft.alternateGreetings.filter(
        (x): x is string => typeof x === 'string' && x.trim().length > 0,
      )
    : undefined;
  const alternateGreetings = (rawAlts && rawAlts.length > 0 ? rawAlts : base.alternateGreetings).map(
    (g) => (hudTag ? ensureGenericHudTag(g, hudTag) : g),
  );

  const tags = Array.isArray(rawDraft.tags)
    ? rawDraft.tags.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : base.tags;

  const depthPromptStr = asNonEmptyStringTpl(rawDraft.depthPrompt);
  const depthPrompt = depthPromptStr
    ? {
        prompt: depthPromptStr,
        depth: base.depthPrompt?.depth ?? 1,
        role: base.depthPrompt?.role ?? ('system' as const),
      }
    : base.depthPrompt;

  let parsedMvuInput: Record<string, unknown> | undefined;
  if (isPlainObjectTpl(rawDraft.mvuInit) && Object.keys(rawDraft.mvuInit).length > 0) {
    parsedMvuInput = rawDraft.mvuInit;
  } else if (typeof rawDraft.mvuInit === 'string' && rawDraft.mvuInit.trim()) {
    try {
      const parsed = JSON.parse(rawDraft.mvuInit) as unknown;
      if (isPlainObjectTpl(parsed) && Object.keys(parsed).length > 0) {
        parsedMvuInput = parsed;
      }
    } catch {
      // ignore invalid JSON string
    }
  }

  let nextMvuInit =
    base.initVariables ?? (base.extensions?.mvu_init as Record<string, unknown> | undefined);
  if (parsedMvuInput) {
    nextMvuInit = isPlainObjectTpl(parsedMvuInput.stat_data)
      ? parsedMvuInput
      : { stat_data: parsedMvuInput };
  }

  let nextBook = base.characterBook;
  const rawLoreEntries = Array.isArray(rawDraft.loreEntries)
    ? rawDraft.loreEntries.filter((x): x is Record<string, unknown> => isPlainObjectTpl(x))
    : [];

  // Build an accurate MVU sync contract matching the ACTUAL keys in nextMvuInit (never hardcode 角色.好感度 when custom keys are used!)
  const buildDynamicMvuProtocolEntries = (): Array<Record<string, unknown>> => {
    if (!nextMvuInit || templateId === 'narrative-v3') return [];
    const statRoot = isPlainObjectTpl(nextMvuInit.stat_data) ? nextMvuInit.stat_data : nextMvuInit;
    const sampleLines: string[] = [];
    for (const [k, v] of Object.entries(statRoot)) {
      if (k === '$meta' || k === '__mvu_snapshot__' || k === 'draft') continue;
      if (isPlainObjectTpl(v)) {
        for (const [subK, subV] of Object.entries(v)) {
          sampleLines.push(`_.set('stat_data.${k}.${subK}', ${JSON.stringify(subV)});`);
          if (sampleLines.length >= 4) break;
        }
      } else {
        sampleLines.push(`_.set('stat_data.${k}', ${JSON.stringify(v)});`);
      }
      if (sampleLines.length >= 4) break;
    }
    const exampleBlock =
      sampleLines.length > 0
        ? sampleLines.join('\n')
        : "_.set('stat_data.角色.好感度', 35);";
    return [
      {
        uid: 1,
        comment: '核心规则：MVU 动态变量同步契约（常驻）',
        keys: ['MVU_CONTRACT'],
        constant: true,
        position: 'at_depth',
        depth: 0,
        role: 'system',
        order: 300,
        content: `[MVU 状态更新协议]\n当本轮剧情引发关系、数值、状态、地点或物品变动时，在回复正文末尾${hudTag ? `（<${hudTag} /> 之前）` : ''}输出 <UpdateVariable> 更新对应字段（严禁捏造未定义的新英文键名）：\n<UpdateVariable>\n${exampleBlock}\n</UpdateVariable>${hudTag ? `\n并在整个回复的最后一行独立输出 <${hudTag} />（禁止包裹在代码块内）。` : ''}`,
      },
    ];
  };

  if (rawLoreEntries.length > 0 || parsedMvuInput) {
    const customHasMvuContract = rawLoreEntries.some(
      (it) => typeof it.content === 'string' && /<UpdateVariable>/i.test(it.content),
    );
    const protocolRaw = customHasMvuContract
      ? []
      : parsedMvuInput
        ? buildDynamicMvuProtocolEntries()
        : (hudEnabled && base.characterBook
            ? base.characterBook.entries.filter((e) => e.constant)
            : []
          ).map((e, idx) => ({
            id: e.id,
            uid: e.uid ?? idx + 1,
            comment: e.title,
            keys: e.keys,
            secondary_keys: e.secondaryKeys,
            content: e.content,
            constant: e.constant,
            position: e.position,
            depth: e.depth,
            role: e.role,
            order: e.order,
          }));

    const customMapped = rawLoreEntries.map((item, idx) => ({
      uid: 100 + idx,
      comment:
        asNonEmptyStringTpl(item.title) ||
        asNonEmptyStringTpl(item.comment) ||
        `设定条目 #${idx + 1}`,
      keys: Array.isArray(item.keys)
        ? item.keys.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
        : [],
      secondary_keys: Array.isArray(item.secondaryKeys)
        ? item.secondaryKeys.filter((k): k is string => typeof k === 'string')
        : [],
      content: typeof item.content === 'string' ? item.content : '',
      constant: Boolean(item.constant),
      position: typeof item.position === 'string' ? item.position : 'after_char',
      depth: typeof item.depth === 'number' ? item.depth : 2,
      role: 'system',
      order: typeof item.order === 'number' ? item.order : 150 - idx,
    }));

    nextBook = normalizeLorebook(
      {
        name: `${charName} · 世界书`,
        scan_depth: base.characterBook?.scanDepth ?? 6,
        token_budget: base.characterBook?.budgetCap ?? 2048,
        max_recursion_steps: base.characterBook?.maxRecursionSteps ?? 4,
        entries: [...protocolRaw, ...customMapped],
      },
      `${charName} · 世界书`,
      `charbook-${cardId}`,
    );
  }

  let nextRegexScripts = hudEnabled
    ? base.regexScripts
    : templateId === 'mvu-core'
      ? base.regexScripts
      : [];

  const customHudHtml = asNonEmptyStringTpl(rawDraft.customHudHtml);
  if (hudEnabled && hudTag && (customHudHtml || uiThemeId)) {
    const htmlPayload =
      customHudHtml ||
      buildUiForgeHtml({
        themeId: uiThemeId || 'cyber-glitch',
        tagName: hudTag,
        title: `${charName} · 状态面板`,
      });
    nextRegexScripts = buildUiForgeRegexPair({
      tagName: hudTag,
      html: htmlPayload,
      scriptLabel: `${charName} 定制前端面板`,
    });
  }

  const nextExtensions: Record<string, unknown> = {
    ...(existingWorkshopCard?.extensions || {}),
    ...(base.extensions || {}),
    createdByWorkshop: true,
    workshopMasterId: master.id,
    sourceTemplateId: templateId,
    ...(uiThemeId ? { uiThemeId } : {}),
    depth_prompt: depthPrompt,
    regex_scripts: nextRegexScripts,
  };
  if (nextMvuInit !== undefined) {
    nextExtensions.mvu_init = nextMvuInit;
  } else {
    delete nextExtensions.mvu_init;
  }

  let forgedCard: CharacterCard = {
    ...base,
    id: cardId,
    avatarFile: existingWorkshopCard?.avatarFile || `${cardId}.png`,
    name: charName,
    description: asNonEmptyStringTpl(rawDraft.description) ?? base.description,
    personality: asNonEmptyStringTpl(rawDraft.personality) ?? base.personality,
    scenario: asNonEmptyStringTpl(rawDraft.scenario) ?? base.scenario,
    firstMes,
    alternateGreetings,
    mesExample: asNonEmptyStringTpl(rawDraft.mesExample) ?? base.mesExample,
    creatorNotes:
      asNonEmptyStringTpl(rawDraft.creatorNotes) ??
      `由「织梦制卡工坊 · ${master.shortName}」基于 ${templateId} 分支锻造。`,
    systemPrompt: asNonEmptyStringTpl(rawDraft.systemPrompt) ?? base.systemPrompt,
    postHistoryInstructions:
      asNonEmptyStringTpl(rawDraft.postHistoryInstructions) ?? base.postHistoryInstructions,
    tags: tags.length > 0 ? tags : ['原创角色'],
    creator: existingWorkshopCard?.creator || `织梦工坊 · ${master.shortName}`,
    specVersion: 'v3',
    depthPrompt,
    characterBook: nextBook,
    regexScripts: nextRegexScripts,
    initVariables: nextMvuInit,
    extensions: nextExtensions,
  };

  if (isPlainObjectTpl(rawDraft.greetingPatches)) {
    forgedCard = applyGreetingPatchesToCard(
      forgedCard,
      rawDraft.greetingPatches as GreetingPatchMap,
      true,
    );
  }

  return forgedCard;
}
