import type { CharacterCard, LorebookEntry, RegexScript } from '../types.ts';
import { makeUuid, normalizeLorebook } from './cardNormalizer.ts';
import { evaluateEjsTemplate } from '../prompt/ejsEngine.ts';
import { expandMacros } from '../prompt/macroEngine.ts';
import { countTokens as estimateTokens } from '../tokenizer.ts';
import {
  deepClone,
  deepMergeMvuObjects,
  extractStructuredState,
  isPlainObject,
  serializeStructuredToFlat,
} from '../mvu/mvuEngine.ts';

// ============================================================================
// 1. UI Forge Themes & Dual-Host (<tavern-card> + ST TavernHelper) Builder
// ============================================================================

export const UI_FORGE_THEME_IDS = [
  'cyber-glitch',
  'glass-phone',
  'parchment-trpg',
  'abyss-noir',
  'minimal-pill',
] as const;

export type UiForgeThemeId = (typeof UI_FORGE_THEME_IDS)[number];

export interface UiForgeThemeMeta {
  id: UiForgeThemeId;
  name: string;
  badge: string;
  description: string;
  defaultTag: string;
  defaultQuickActions: Array<{ label: string; prompt: string; dice?: string }>;
}

export const UI_FORGE_THEMES: UiForgeThemeMeta[] = [
  {
    id: 'cyber-glitch',
    name: '赛博霓虹终端 (Cyber HUD)',
    badge: '⚡ 霓虹扫描 / 战术仪表',
    description: '高对比青紫霓虹边框、动态数值能量槽与折叠背包抽屉，适合科幻/都市异能/战斗养成卡。',
    defaultTag: 'status-hud',
    defaultQuickActions: [
      { label: '⚡ 扫描四周态势', prompt: '我开启感知仔细观察周围环境与对方的细微反应。' },
      { label: '💬 切入核心话题', prompt: '我顺着对方的话头继续追问关键细节。' },
      { label: '🎲 战术检定', prompt: '我尝试抓住眼前的破绽采取行动。', dice: '1d20' },
    ],
  },
  {
    id: 'glass-phone',
    name: '微光琉璃终端 (Glass Link)',
    badge: '💎 恋与风 / 现代日常情感',
    description: '通透毛玻璃拟态卡片、柔和粉紫心动进度条与心声胶囊，适合恋爱/现代都市/双人拉扯卡。',
    defaultTag: 'status-hud',
    defaultQuickActions: [
      { label: '👀 观察神情细节', prompt: '我不动声色地留意着对方眼神与小动作的变化。' },
      { label: '✨ 试探拉近距离', prompt: '我故意凑近半步，带着几分调侃试探对方的反应。' },
      { label: '📱 查看随身线索', prompt: '我确认手头掌握的物品与当下的处境。' },
    ],
  },
  {
    id: 'parchment-trpg',
    name: '烫金羊皮卷轴 (Arcane Scroll)',
    badge: '📜 奇幻跑团 / 古风修仙',
    description: '温润羊皮金线纹章、古典属性铭牌与 D20 命运检定按钮，适合西幻/修仙/跑团冒险箱庭。',
    defaultTag: 'status-hud',
    defaultQuickActions: [
      { label: '🕯️ 探查秘境线索', prompt: '我环顾四周，留意器物纹路与空气中的异常气息。' },
      { label: '🗣️ 交涉打探', prompt: '我稳住语气，向对方探问此事背后的隐情。' },
      { label: '🎲 命运检定 (1d20)', prompt: '我凭直觉与身手做出应对检定。', dice: '1d20' },
    ],
  },
  {
    id: 'abyss-noir',
    name: '绯夜暗黑档案 (Abyss File)',
    badge: '🍷 修罗场 / 悬疑哥特高张力',
    description: '暗红黑丝绒质感、危险阈值警示条与机密档案分栏，适合高尺度拉扯/病娇悬疑/暗黑题材。',
    defaultTag: 'status-hud',
    defaultQuickActions: [
      { label: '🩸 试探危险底线', prompt: '我迎着对方的视线没有退让，言语间故意试探那道底线。' },
      { label: '🗝️ 捕捉隐藏破绽', prompt: '我冷静观察着对方神色掩饰下的真实意图。' },
      { label: '🎲 理智/博弈检定', prompt: '我在暗流涌动的对峙中稳住心神寻找反制机会。', dice: '1d100' },
    ],
  },
  {
    id: 'minimal-pill',
    name: '极简折叠胶囊 (Minimal Bar)',
    badge: '🫧 轻量化 / 沉浸阅读优先',
    description: '默认仅占单行精致状态胶囊，点击可展开完整 MVU 变量与交互键，绝不打断正文沉浸感。',
    defaultTag: 'status-hud',
    defaultQuickActions: [
      { label: '🔍 留意细节', prompt: '我仔细观察眼前的细节变化。' },
      { label: '💬 继续对话', prompt: '我接着刚才的话题回应对方。' },
    ],
  },
];

const THEME_CSS_VARS: Record<UiForgeThemeId, { dark: string; light: string }> = {
  'cyber-glitch': {
    dark: '--uf-bg:linear-gradient(140deg,rgba(9,14,28,0.96),rgba(19,24,46,0.96));--uf-border:rgba(56,189,248,0.45);--uf-panel:rgba(15,23,42,0.72);--uf-text:#e0f2fe;--uf-muted:#7dd3fc;--uf-accent:#38bdf8;--uf-bar:linear-gradient(90deg,#06b6d4,#8b5cf6);--uf-radius:10px;',
    light: '--uf-bg:linear-gradient(140deg,rgba(240,249,255,0.98),rgba(224,242,254,0.98));--uf-border:rgba(2,132,199,0.35);--uf-panel:rgba(255,255,255,0.82);--uf-text:#0f172a;--uf-muted:#0369a1;--uf-accent:#0284c7;--uf-bar:linear-gradient(90deg,#0284c7,#6366f1);--uf-radius:10px;',
  },
  'glass-phone': {
    dark: '--uf-bg:linear-gradient(145deg,rgba(32,24,52,0.90),rgba(48,29,64,0.90));--uf-border:rgba(244,114,182,0.38);--uf-panel:rgba(255,255,255,0.07);--uf-text:#fdf2f8;--uf-muted:#f9a8d4;--uf-accent:#f472b6;--uf-bar:linear-gradient(90deg,#f472b6,#c084fc);--uf-radius:18px;',
    light: '--uf-bg:linear-gradient(145deg,rgba(255,245,250,0.96),rgba(250,245,255,0.96));--uf-border:rgba(236,72,153,0.28);--uf-panel:rgba(255,255,255,0.85);--uf-text:#3b0764;--uf-muted:#be185d;--uf-accent:#db2777;--uf-bar:linear-gradient(90deg,#ec4899,#a855f7);--uf-radius:18px;',
  },
  'parchment-trpg': {
    dark: '--uf-bg:linear-gradient(145deg,rgba(34,27,20,0.96),rgba(46,35,24,0.96));--uf-border:rgba(217,179,98,0.48);--uf-panel:rgba(0,0,0,0.26);--uf-text:#fef3c7;--uf-muted:#fcd34d;--uf-accent:#fbbf24;--uf-bar:linear-gradient(90deg,#d97706,#fbbf24);--uf-radius:8px;',
    light: '--uf-bg:linear-gradient(145deg,rgba(254,251,238,0.98),rgba(247,239,218,0.98));--uf-border:rgba(180,130,45,0.42);--uf-panel:rgba(180,130,45,0.08);--uf-text:#451a03;--uf-muted:#92400e;--uf-accent:#b45309;--uf-bar:linear-gradient(90deg,#b45309,#d97706);--uf-radius:8px;',
  },
  'abyss-noir': {
    dark: '--uf-bg:linear-gradient(145deg,rgba(22,11,18,0.97),rgba(38,14,26,0.97));--uf-border:rgba(225,29,72,0.45);--uf-panel:rgba(255,255,255,0.05);--uf-text:#ffe4e6;--uf-muted:#fda4af;--uf-accent:#fb7185;--uf-bar:linear-gradient(90deg,#be123c,#e879f9);--uf-radius:12px;',
    light: '--uf-bg:linear-gradient(145deg,rgba(255,241,242,0.98),rgba(253,232,238,0.98));--uf-border:rgba(190,18,60,0.32);--uf-panel:rgba(255,255,255,0.82);--uf-text:#4c0519;--uf-muted:#9f1239;--uf-accent:#e11d48;--uf-bar:linear-gradient(90deg,#e11d48,#c026d3);--uf-radius:12px;',
  },
  'minimal-pill': {
    dark: '--uf-bg:rgba(18,22,36,0.92);--uf-border:rgba(148,163,184,0.30);--uf-panel:rgba(255,255,255,0.05);--uf-text:#f1f5f9;--uf-muted:#94a3b8;--uf-accent:#a78bfa;--uf-bar:linear-gradient(90deg,#818cf8,#34d399);--uf-radius:14px;',
    light: '--uf-bg:rgba(248,250,252,0.96);--uf-border:rgba(100,116,139,0.26);--uf-panel:rgba(15,23,42,0.04);--uf-text:#1e293b;--uf-muted:#64748b;--uf-accent:#6366f1;--uf-bar:linear-gradient(90deg,#6366f1,#10b981);--uf-radius:14px;',
  },
};

export interface BuildUiForgeOptions {
  themeId: UiForgeThemeId;
  tagName?: string;
  title?: string;
  collapsibleDefaultCollapsed?: boolean;
  quickActions?: Array<{ label: string; prompt: string; dice?: string }>;
}

/**
 * Generates an adaptive, dual-host compatible (<tavern-card>) HTML + Display/Strip Regex pair.
 * Works natively in BOTH AgyTavern (TavernBridge + TavernHelper) AND vanilla SillyTavern + TavernHelper!
 */
export function buildUiForgeHtml(opts: BuildUiForgeOptions): string {
  const meta = UI_FORGE_THEMES.find((t) => t.id === opts.themeId) || UI_FORGE_THEMES[0];
  const varsCss = THEME_CSS_VARS[meta.id];
  const actions =
    opts.quickActions && opts.quickActions.length > 0 ? opts.quickActions : meta.defaultQuickActions;
  const defaultCollapsed = opts.collapsibleDefaultCollapsed ?? meta.id === 'minimal-pill';
  const headerTitle = opts.title?.trim() || '{{char}} · 状态手账';

  const actionsJson = JSON.stringify(actions);

  return `<tavern-card>
<style>
  :root { ${varsCss.dark} }
  body.light-theme { ${varsCss.light} }
  .uf-card {
    font-family: system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif;
    background: var(--uf-bg);
    color: var(--uf-text);
    border: 1px solid var(--uf-border);
    border-radius: var(--uf-radius);
    padding: 13px 15px;
    box-sizing: border-box;
    box-shadow: 0 8px 24px rgba(0,0,0,0.26);
    position: relative;
    overflow: hidden;
  }
  .uf-card::before {
    content: '';
    position: absolute;
    top: 0; left: 0; right: 0; height: 2px;
    background: var(--uf-bar);
    opacity: 0.85;
  }
  .uf-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    user-select: none;
    flex-wrap: wrap;
  }
  .uf-title { font-size: 13px; font-weight: 700; color: var(--uf-accent); display: flex; align-items: center; gap: 6px; letter-spacing: 0.02em; }
  .uf-badges { display: flex; gap: 5px; flex-wrap: wrap; align-items: center; }
  .uf-pill {
    font-size: 11px;
    padding: 2px 9px;
    border-radius: 999px;
    background: var(--uf-panel);
    border: 1px solid var(--uf-border);
    color: var(--uf-text);
    white-space: nowrap;
  }
  .uf-body { margin-top: 11px; display: flex; flex-direction: column; gap: 9px; }
  .uf-body.collapsed { display: none; }
  .uf-sec {
    background: var(--uf-panel);
    border: 1px solid rgba(255,255,255,0.05);
    border-radius: 10px;
    padding: 9px 11px;
  }
  .uf-sec-title {
    font-size: 11px;
    font-weight: 700;
    color: var(--uf-muted);
    letter-spacing: 0.04em;
    margin-bottom: 7px;
  }
  .uf-bars { display: grid; grid-template-columns: repeat(auto-fit, minmax(185px, 1fr)); gap: 9px 12px; }
  .uf-bar-item { font-size: 12px; }
  .uf-bar-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; gap: 6px; }
  .uf-bar-val { font-size: 11.5px; font-weight: 700; color: var(--uf-accent); font-variant-numeric: tabular-nums; }
  .uf-bar-track { height: 7px; border-radius: 999px; background: rgba(148,163,184,0.20); overflow: hidden; }
  .uf-bar-fill { height: 100%; border-radius: 999px; background: var(--uf-bar); transition: width 0.3s ease; }
  .uf-state-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .uf-state-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11.5px;
    padding: 4px 9px;
    border-radius: 8px;
    background: rgba(255,255,255,0.045);
    border: 1px solid var(--uf-border);
  }
  body.light-theme .uf-state-chip { background: rgba(15,23,42,0.035); }
  .uf-chip-k { color: var(--uf-muted); font-size: 11px; }
  .uf-chip-v { font-weight: 600; }
  .uf-quote-box {
    padding: 7px 11px;
    border-left: 3px solid var(--uf-accent);
    background: rgba(255,255,255,0.04);
    border-radius: 0 8px 8px 0;
    font-size: 12px;
    line-height: 1.5;
  }
  body.light-theme .uf-quote-box { background: rgba(15,23,42,0.04); }
  .uf-quote-k { font-size: 10.5px; color: var(--uf-muted); font-weight: 600; margin-bottom: 2px; }
  .uf-tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 5px; }
  .uf-tag {
    font-size: 11.5px;
    padding: 3px 8px;
    border-radius: 7px;
    border: 1px solid var(--uf-border);
    background: rgba(255,255,255,0.05);
  }
  .uf-actions { display: flex; flex-wrap: wrap; gap: 6px; padding-top: 2px; }
  .uf-btn {
    background: var(--uf-panel);
    color: var(--uf-text);
    border: 1px solid var(--uf-border);
    border-radius: 8px;
    padding: 5px 11px;
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
    transition: filter 0.15s, transform 0.1s;
  }
  .uf-btn:hover { filter: brightness(1.16); }
  .uf-btn:active { transform: scale(0.98); }
</style>
<div class="uf-card">
  <div class="uf-head" id="uf-toggle-head" title="点击折叠 / 展开状态栏">
    <div class="uf-title"><span>✦</span><span>${headerTitle}</span></div>
    <div class="uf-badges" id="uf-summary-badges"></div>
  </div>
  <div class="uf-body${defaultCollapsed ? ' collapsed' : ''}" id="uf-body">
    <div id="uf-sections" style="display:flex;flex-direction:column;gap:8px"></div>
    <div class="uf-actions" id="uf-actions"></div>
  </div>
</div>
<script>
(function() {
  var ACTIONS = ${actionsJson};
  var collapsed = ${defaultCollapsed ? 'true' : 'false'};

  var KEY_MAP = {
    affection: '💖 好感度', trust: '🤝 信任度', intimacy: '💞 亲密度', love: '💗 爱意',
    hp: '❤️ 体力', mp: '💧 精力/魔力', energy: '⚡ 精力', sanity: '🧠 理智值',
    mood: '✨ 当前心境', emotion: '✨ 当前情绪', stage: '🌙 关系阶段',
    location: '📍 当前地点', loc: '📍 当前地点', time: '⏳ 当前时间', weather: '🌦️ 天气',
    dango: '🍡 团子定金', dangofund: '🍡 团子定金', tailwag: '🐕 摇尾开心度',
    earmode: '🐾 耳朵姿态', heatgauge: '💓 心跳升温', sensitivespot: '✨ 敏感弱点',
    contractexcuse: '💬 嘴硬借口', snackpouch: '🥐 零食腰包', lostcount: '🧭 迷路记录',
    gold: '🪙 金币', coin: '🪙 铜币', level: '⭐ 等级'
  };

  function prettyLabel(k) {
    var low = String(k || '').toLowerCase();
    if (KEY_MAP[low]) return KEY_MAP[low];
    if (/^[a-zA-Z0-9_]+$/.test(k)) {
      return k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^./, function(c){ return c.toUpperCase(); });
    }
    if (/好感|心动|爱意/.test(k)) return '💖 ' + k;
    if (/信任|默契/.test(k)) return '🤝 ' + k;
    if (/体力|生命/.test(k)) return '❤️ ' + k;
    if (/精力|魔力|星髓|理智/.test(k)) return '💧 ' + k;
    if (/摇尾|开心/.test(k)) return '🐕 ' + k;
    if (/心跳|羞耻|升温|动摇|黑化|紧张/.test(k)) return '💓 ' + k;
    if (/团子|定金|存款|基金/.test(k)) return '🍡 ' + k;
    if (/地点|位置|区域/.test(k)) return '📍 ' + k;
    if (/时间|纪年|时段/.test(k)) return '⏳ ' + k;
    if (/情绪|心境|态度|状态|耳朵/.test(k)) return '✨ ' + k;
    return k;
  }

  function isCounterKey(k) {
    return /(count|times|num|day|days|lv|level|gold|coin|silver|次数|记录|天数|等级|金币|银币|铜币)$/i.test(k);
  }
  function isQuoteKey(k, valStr) {
    return /(excuse|quote|thought|mind|note|rumor|goal|借口|心声|内心|口头禅|嘟囔|台词|备忘|目标|线索)/i.test(k) ||
      (valStr.length >= 13 && /[！？…~”」]/.test(valStr));
  }
  function isBagKey(k) {
    return /(pouch|bag|items|inventory|snack|pocket|腰包|背包|持有物|携带物|零食|行囊|道具|传闻)/i.test(k);
  }

  function syncTheme(theme) {
    document.body.classList.toggle('light-theme', theme === 'light');
  }

  function rollExpr(expr) {
    if (window.TavernBridge && typeof window.TavernBridge.roll === 'function') {
      return window.TavernBridge.roll(expr);
    }
    var m = /^(\\d+)d(\\d+)$/i.exec(String(expr || '1d20').trim());
    var cnt = m ? Number(m[1]) : 1;
    var sides = m ? Number(m[2]) : 20;
    var sum = 0;
    for (var i = 0; i < cnt; i++) sum += Math.floor(Math.random() * sides) + 1;
    return sum;
  }

  function sendActionReply(text) {
    if (window.TavernBridge && typeof window.TavernBridge.sendReply === 'function') {
      window.TavernBridge.sendReply(text);
      return;
    }
    if (window.TavernHelper && typeof window.TavernHelper.triggerSlash === 'function') {
      window.TavernHelper.triggerSlash('/send ' + text + ' | /trigger');
    }
  }

  function readStatRoot() {
    var vars = (window.TavernHelper && typeof window.TavernHelper.getVariables === 'function')
      ? window.TavernHelper.getVariables({ type: 'chat' })
      : {};
    if (vars && vars.stat_data && typeof vars.stat_data === 'object') return vars.stat_data;
    return vars || {};
  }

  function renderSection(container, secTitle, obj, summaryOut) {
    var keys = Object.keys(obj || {}).filter(function(k) {
      return k !== '$meta' && k !== '__mvu_snapshot__' && k !== 'draft';
    });
    if (!keys.length) return;

    var consumed = {};
    var bars = [];
    var chips = [];
    var quotes = [];
    var bags = [];

    keys.forEach(function(k) {
      if (consumed[k]) return;
      var pairMatch = /^(.+?)(Fund|Current|Now|Val|定金|当前|进度)$/i.exec(k);
      if (pairMatch && typeof obj[k] === 'number') {
        var base = pairMatch[1];
        var capKey = keys.find(function(other) {
          return other !== k && typeof obj[other] === 'number' &&
            new RegExp('^' + base.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&') + '(Goal|Max|Target|Cap|目标|上限)$', 'i').test(other);
        });
        if (capKey) {
          consumed[k] = true;
          consumed[capKey] = true;
          var curV = Number(obj[k]);
          var maxV = Math.max(1, Number(obj[capKey]));
          bars.push({ label: prettyLabel(k), v: curV, max: maxV, text: curV + ' / ' + maxV });
          if (summaryOut.length < 2) summaryOut.push(prettyLabel(k) + ' ' + curV + '/' + maxV);
          return;
        }
      }
      if (/(Goal|Max|Target|Cap|上限)$/i.test(k) && typeof obj[k] === 'number') {
        var prefix = k.replace(/(Goal|Max|Target|Cap|上限)$/i, '');
        var hasCur = keys.some(function(other) {
          return other !== k && other.toLowerCase().indexOf(prefix.toLowerCase()) === 0;
        });
        if (hasCur) { consumed[k] = true; return; }
      }
    });

    keys.forEach(function(k) {
      if (consumed[k]) return;
      var v = obj[k];
      if (typeof v === 'number' && isFinite(v)) {
        if (isCounterKey(k)) {
          var unit = /count|times|记录|次数/i.test(k) ? ' 次' : '';
          chips.push({ k: prettyLabel(k), v: String(v) + unit });
        } else {
          var max = Math.abs(v) > 100 ? Math.ceil(Math.abs(v) / 100) * 100 : 100;
          bars.push({ label: prettyLabel(k), v: v, max: max, text: v + ' / ' + max });
          if (summaryOut.length < 2) summaryOut.push(prettyLabel(k) + ' ' + v);
        }
      } else if (typeof v === 'string' || typeof v === 'boolean') {
        var s = String(v).trim();
        if (!s) return;
        var slashNum = /^(-?\\d+(?:\\.\\d+)?)\\s*\\/\\s*(\\d+(?:\\.\\d+)?)([^0-9]*)$/.exec(s);
        if (slashNum) {
          bars.push({ label: prettyLabel(k), v: Number(slashNum[1]), max: Number(slashNum[2]) || 100, text: s });
          if (summaryOut.length < 2) summaryOut.push(prettyLabel(k) + ' ' + s);
        } else if (isBagKey(k)) {
          var splitItems = s.split(/[、，,;；]/).map(function(x){ return x.trim(); }).filter(Boolean);
          bags.push({ label: prettyLabel(k), items: splitItems });
        } else if (isQuoteKey(k, s)) {
          quotes.push({ label: prettyLabel(k), text: s });
        } else {
          chips.push({ k: prettyLabel(k), v: s });
          if (summaryOut.length < 3 && /location|loc|地点|位置|ear|情绪|心境/i.test(k) && s.length <= 12) {
            summaryOut.unshift((/location|loc|地点/.test(k) ? '📍 ' : '') + s);
          }
        }
      } else if (Array.isArray(v)) {
        bags.push({ label: prettyLabel(k), items: v });
      }
    });

    if (!bars.length && !chips.length && !quotes.length && !bags.length) return;
    var sec = document.createElement('div');
    sec.className = 'uf-sec';
    if (secTitle) {
      var hd = document.createElement('div');
      hd.className = 'uf-sec-title';
      hd.textContent = secTitle;
      sec.appendChild(hd);
    }

    if (chips.length) {
      var cWrap = document.createElement('div');
      cWrap.className = 'uf-state-chips';
      if (bars.length || quotes.length || bags.length) cWrap.style.marginBottom = '8px';
      chips.forEach(function(c) {
        var chip = document.createElement('span');
        chip.className = 'uf-state-chip';
        var ck = document.createElement('span');
        ck.className = 'uf-chip-k';
        ck.textContent = c.k;
        var cv = document.createElement('span');
        cv.className = 'uf-chip-v';
        cv.textContent = c.v;
        chip.appendChild(ck);
        chip.appendChild(cv);
        cWrap.appendChild(chip);
      });
      sec.appendChild(cWrap);
    }

    if (bars.length) {
      var bWrap = document.createElement('div');
      bWrap.className = 'uf-bars';
      bars.forEach(function(b) {
        var pct = Math.max(0, Math.min(100, Math.round((Math.max(0, b.v) / (b.max || 100)) * 100)));
        var item = document.createElement('div');
        item.className = 'uf-bar-item';
        var top = document.createElement('div');
        top.className = 'uf-bar-top';
        var ks = document.createElement('span');
        ks.textContent = b.label;
        var vs = document.createElement('span');
        vs.className = 'uf-bar-val';
        vs.textContent = b.text;
        top.appendChild(ks);
        top.appendChild(vs);
        var tr = document.createElement('div');
        tr.className = 'uf-bar-track';
        var fl = document.createElement('div');
        fl.className = 'uf-bar-fill';
        fl.style.width = pct + '%';
        tr.appendChild(fl);
        item.appendChild(top);
        item.appendChild(tr);
        bWrap.appendChild(item);
      });
      sec.appendChild(bWrap);
    }

    quotes.forEach(function(q) {
      var qBox = document.createElement('div');
      qBox.className = 'uf-quote-box';
      if (bars.length || chips.length) qBox.style.marginTop = '8px';
      var qk = document.createElement('div');
      qk.className = 'uf-quote-k';
      qk.textContent = q.label;
      var qt = document.createElement('div');
      qt.textContent = '“' + q.text.replace(/^[“「]|[”」]$/g, '') + '”';
      qBox.appendChild(qk);
      qBox.appendChild(qt);
      sec.appendChild(qBox);
    });

    bags.forEach(function(lst) {
      var lWrap = document.createElement('div');
      if (bars.length || chips.length || quotes.length) lWrap.style.marginTop = '8px';
      var lt = document.createElement('div');
      lt.style.fontSize = '11px';
      lt.style.fontWeight = '600';
      lt.style.color = 'var(--uf-muted)';
      lt.textContent = lst.label;
      var tags = document.createElement('div');
      tags.className = 'uf-tags';
      if (!lst.items.length) {
        var empty = document.createElement('span');
        empty.className = 'uf-tag';
        empty.style.opacity = '0.6';
        empty.textContent = '空空如也';
        tags.appendChild(empty);
      } else {
        lst.items.forEach(function(it) {
          var t = document.createElement('span');
          t.className = 'uf-tag';
          t.textContent = typeof it === 'object' && it !== null ? (it.name || it.title || JSON.stringify(it)) : String(it);
          tags.appendChild(t);
        });
      }
      lWrap.appendChild(lt);
      lWrap.appendChild(tags);
      sec.appendChild(lWrap);
    });
    container.appendChild(sec);
  }

  function renderAll() {
    var root = readStatRoot();
    var secHost = document.getElementById('uf-sections');
    var badgeHost = document.getElementById('uf-summary-badges');
    secHost.textContent = '';
    badgeHost.textContent = '';
    var summary = [];
    var rootPrimitives = {};
    var hasRootPrim = false;

    Object.keys(root || {}).forEach(function(k) {
      if (k === '$meta' || k === '__mvu_snapshot__' || k === 'draft') return;
      var val = root[k];
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        renderSection(secHost, k, val, summary);
      } else {
        rootPrimitives[k] = val;
        hasRootPrim = true;
      }
    });
    if (hasRootPrim) {
      renderSection(secHost, '', rootPrimitives, summary);
    }
    if (!secHost.childNodes.length) {
      var hint = document.createElement('div');
      hint.className = 'uf-sec';
      hint.style.fontSize = '11.5px';
      hint.style.opacity = '0.75';
      hint.textContent = '等待 MVU stat_data 初始化或首轮变量同步…';
      secHost.appendChild(hint);
    }

    summary.slice(0, 2).forEach(function(txt) {
      var p = document.createElement('span');
      p.className = 'uf-pill';
      p.textContent = txt;
      badgeHost.appendChild(p);
    });
    var toggleCaret = document.createElement('span');
    toggleCaret.className = 'uf-pill';
    toggleCaret.textContent = collapsed ? '展开 ▾' : '收起 ▴';
    badgeHost.appendChild(toggleCaret);
  }

  var actHost = document.getElementById('uf-actions');
  ACTIONS.forEach(function(act) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'uf-btn';
    b.textContent = act.label;
    b.addEventListener('click', function() {
      if (act.dice) {
        var r = rollExpr(act.dice);
        sendActionReply('（检定 ' + act.dice + ' = ' + r + '）' + act.prompt);
      } else {
        sendActionReply(act.prompt);
      }
    });
    actHost.appendChild(b);
  });

  document.getElementById('uf-toggle-head').addEventListener('click', function() {
    collapsed = !collapsed;
    document.getElementById('uf-body').classList.toggle('collapsed', collapsed);
    renderAll();
  });

  syncTheme(window.__ST_HOST__ && window.__ST_HOST__.CatGodOracle && window.__ST_HOST__.CatGodOracle.theme);
  renderAll();
  window.addEventListener('message', function(ev) {
    if (!ev.data) return;
    if (ev.data.type === 'catgod-oracle:theme') syncTheme(ev.data.theme);
    if (ev.data.source === 'agy-tavern-host' && ev.data.type === 'vars') {
      setTimeout(renderAll, 0);
    }
  });
})();
</script>
</tavern-card>`;
}

export function buildUiForgeRegexPair(opts: {
  tagName?: string;
  html: string;
  scriptLabel?: string;
}): RegexScript[] {
  const cleanTag = (opts.tagName || 'status-hud').replace(/[^A-Za-z0-9_-]/g, '') || 'status-hud';
  const label = opts.scriptLabel || `${cleanTag} 交互前端面板`;
  return [
    {
      id: `rx-uiforge-${cleanTag}-display`,
      scriptName: `${label} (Display Only)`,
      findRegex: `/<${cleanTag}\\s*\\/?>/gi`,
      replaceString: opts.html,
      trimStrings: [],
      placement: ['ai_output'],
      disabled: false,
      markdownOnly: true,
      promptOnly: false,
      runOnEdit: true,
      minDepth: null,
      maxDepth: null,
    },
    {
      id: `rx-uiforge-${cleanTag}-strip`,
      scriptName: `剥离历史楼层 <${cleanTag} /> 标签 (Prompt Only)`,
      findRegex: `/\\n?<${cleanTag}\\s*\\/?>/gi`,
      replaceString: '',
      trimStrings: [],
      placement: ['ai_output'],
      disabled: false,
      markdownOnly: false,
      promptOnly: true,
      runOnEdit: false,
      minDepth: 1,
      maxDepth: null,
    },
  ];
}

// ============================================================================
// 2. Mock Variable Snapshots Generator (Stress-test UI & EJS without 10 turns)
// ============================================================================

export type MockSnapshotPresetId = 'default' | 'high' | 'crisis' | 'stress';

export interface MockVariableSnapshot {
  id: MockSnapshotPresetId;
  label: string;
  description: string;
  structuredVariables: Record<string, unknown>;
  flatVariables: Record<string, string>;
}

function mutateMockTree(node: unknown, mode: MockSnapshotPresetId, keyHint = ''): unknown {
  if (mode === 'default') return deepClone(node);
  if (typeof node === 'number') {
    if (mode === 'high') return Math.min(100, Math.max(node + 45, 85));
    if (mode === 'crisis') return Math.max(0, Math.min(node - 25, 12));
    return 999;
  }
  if (typeof node === 'string') {
    const slashMatch = /^(\d+)\s*\/\s*(\d+)$/.exec(node.trim());
    if (slashMatch) {
      const max = Number(slashMatch[2]) || 100;
      if (mode === 'high') return `${max}/${max}`;
      if (mode === 'crisis') return `${Math.max(1, Math.round(max * 0.08))}/${max}`;
      return `${max * 12}/${max}`;
    }
    if (/情绪|心境|mood|态度/i.test(keyHint)) {
      if (mode === 'high') return '微醺偏爱 · 心防彻底卸下';
      if (mode === 'crisis') return '极度戒备 · 濒临失控边缘';
      return '表面冷若冰霜但耳根通红且眼神游移不定（超长状态防爆框测试文本）';
    }
    if (/阶段|关系|stage/i.test(keyHint)) {
      if (mode === 'high') return '生死共犯 / 深度依恋';
      if (mode === 'crisis') return '决裂对峙';
      return '表面契约合作实则双向隐瞒底牌第12阶段';
    }
    if (mode === 'stress') {
      return `${node}（超长边界溢出压力测试文本_ABCDEFG_1234567890）`;
    }
    return node;
  }
  if (Array.isArray(node)) {
    if (mode === 'high') return [...node, '隐藏信物·银月密钥', '私密手札'];
    if (mode === 'crisis') return [];
    return [
      ...node,
      '破损的高阶魔导怀表',
      '染血的城北钟楼通行证',
      '未拆封的火漆密信',
      '应急医疗注射剂 ×3',
      '生锈的地下金库副匙',
      '超长物品名称防溢出测试道具样本_v99',
    ];
  }
  if (isPlainObject(node)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      out[k] = mutateMockTree(v, mode, k);
    }
    return out;
  }
  return node;
}

export function buildMockSnapshotsForCard(card: CharacterCard): MockVariableSnapshot[] {
  const rawInit = isPlainObject(card.initVariables)
    ? card.initVariables
    : isPlainObject(card.extensions?.mvu_init)
      ? (card.extensions!.mvu_init as Record<string, unknown>)
      : {
          stat_data: {
            角色: { 好感度: 30, 信任度: 25, 当前情绪: '平静审视', 关系阶段: '初识' },
            主角: { 体力: '100/100', 持有物: ['随身信物'] },
            世界: { 时间: '第一日 · 傍晚', 地点: '初始场景' },
          },
        };

  const baseStruct = isPlainObject(rawInit.stat_data) ? rawInit : { stat_data: rawInit };

  const defs: Array<{ id: MockSnapshotPresetId; label: string; description: string }> = [
    { id: 'default', label: '🌱 初始默认态', description: '卡片 mvu_init 原始开局数值' },
    { id: 'high', label: '💖 高好感进阶态', description: '模拟中后期高数值解锁 EJS 隐藏分支与满格条' },
    { id: 'crisis', label: '🩸 残血/负向极端态', description: '模拟低好感戒备、空背包与濒危红线状态' },
    { id: 'stress', label: '💥 爆框压力测试', description: '超长文本 + 多物品满载，测试前端折行与溢出' },
  ];

  return defs.map((d) => {
    const struct = mutateMockTree(baseStruct, d.id) as Record<string, unknown>;
    const flat = serializeStructuredToFlat(extractStructuredState({}, struct), {});
    return {
      id: d.id,
      label: d.label,
      description: d.description,
      structuredVariables: struct,
      flatVariables: flat,
    };
  });
}

// ============================================================================
// 3. Variable Reference & Broken-Link Radar (Autocomplete + Lint)
// ============================================================================

export interface VariableReferenceItem {
  path: string;
  normalizedStatPath: string;
  sourceKind: 'lorebook' | 'regex-ui' | 'greeting' | 'prompt';
  sourceLabel: string;
}

export interface CardVariableRadarResult {
  definedPaths: string[]; // e.g. ["stat_data.角色.好感度", "stat_data.主角.体力", ...]
  definedShortPaths: string[]; // e.g. ["角色.好感度", "主角.体力", ...]
  references: VariableReferenceItem[];
  brokenReferences: VariableReferenceItem[];
  unusedPaths: string[];
}

function collectObjectPaths(
  obj: Record<string, unknown>,
  prefix = '',
  out: string[] = [],
): string[] {
  for (const [k, v] of Object.entries(obj)) {
    if (k === '$meta' || k === '__mvu_snapshot__') continue;
    const next = prefix ? `${prefix}.${k}` : k;
    out.push(next);
    if (isPlainObject(v)) {
      collectObjectPaths(v, next, out);
    }
  }
  return out;
}

function normalizeRefToShortPath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/^stat_data\./, '')
    .replace(/\[['"]([^'"]+)['"]\]/g, '.$1')
    .replace(/^\.+|\.+$/g, '');
}

function scanTextForVariableRefs(
  text: string,
  sourceKind: VariableReferenceItem['sourceKind'],
  sourceLabel: string,
): VariableReferenceItem[] {
  if (!text) return [];
  const found: VariableReferenceItem[] = [];
  const patterns: RegExp[] = [
    /\bstat_data\.([A-Za-z0-9_\u4e00-\u9fa5.]+)/g,
    /\b_\.(?:get|set|assign|insert|remove)\(\s*(?:stat_data\s*,\s*)?['"]([^'"]+)['"]/g,
    /\b(?:getvar|setvar|addvar|getVar|setVar)\(\s*['"]([^'"]+)['"]/g,
    /\{\{(?:getvar|setvar)::([^:}]+)(?:::[^}]*)?\}\}/gi,
  ];

  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const raw = m[1]?.trim();
      if (!raw || raw === 'stat_data') continue;
      const shortPath = normalizeRefToShortPath(raw);
      if (!shortPath) continue;
      found.push({
        path: raw.startsWith('stat_data.') ? raw : `stat_data.${shortPath}`,
        normalizedStatPath: shortPath,
        sourceKind,
        sourceLabel,
      });
    }
  }
  return found;
}

export function analyzeCardVariables(card: CharacterCard): CardVariableRadarResult {
  const rawInit = isPlainObject(card.initVariables)
    ? card.initVariables
    : isPlainObject(card.extensions?.mvu_init)
      ? (card.extensions!.mvu_init as Record<string, unknown>)
      : {};

  const statRoot = isPlainObject(rawInit.stat_data)
    ? (rawInit.stat_data as Record<string, unknown>)
    : rawInit;

  const definedShortPaths = collectObjectPaths(statRoot);
  const definedPaths = definedShortPaths.map((p) => `stat_data.${p}`);
  const definedSet = new Set(definedShortPaths);
  const leafDefined = definedShortPaths.filter(
    (p) => !definedShortPaths.some((other) => other !== p && other.startsWith(`${p}.`)),
  );
  const leafSet = new Set(leafDefined);

  const references: VariableReferenceItem[] = [];
  references.push(...scanTextForVariableRefs(card.firstMes, 'greeting', '主开场白 (firstMes)'));
  card.alternateGreetings.forEach((g, idx) => {
    references.push(...scanTextForVariableRefs(g, 'greeting', `备选开场白 #${idx + 1}`));
  });
  references.push(
    ...scanTextForVariableRefs(card.depthPrompt?.prompt || '', 'prompt', '深度提示词 (@D)'),
  );
  references.push(
    ...scanTextForVariableRefs(card.postHistoryInstructions || '', 'prompt', '历史后指令 (PHI)'),
  );

  for (const entry of card.characterBook?.entries || []) {
    references.push(
      ...scanTextForVariableRefs(entry.content, 'lorebook', `世界书「${entry.title}」`),
    );
  }
  for (const rx of card.regexScripts || []) {
    references.push(
      ...scanTextForVariableRefs(rx.replaceString, 'regex-ui', `正则「${rx.scriptName}」`),
    );
  }

  const hasAnyMvuDefinition = definedShortPaths.length > 0;
  const brokenReferences = hasAnyMvuDefinition
    ? references.filter((ref) => {
        const sp = ref.normalizedStatPath;
        if (definedSet.has(sp)) return false;
        // Allow accessing a parent container if children exist (e.g. stat_data.角色),
        // or dynamic sub-properties under a leaf/empty-map path (e.g. stat_data.在场人物.某NPC)
        for (const def of definedSet) {
          if (def.startsWith(`${sp}.`)) return false;
        }
        for (const leaf of leafSet) {
          if (sp.startsWith(`${leaf}.`)) return false;
        }
        return true;
      })
    : [];

  const referencedShortSet = new Set(references.map((r) => r.normalizedStatPath));
  const unusedPaths = leafDefined
    .filter((leaf) => {
      if (referencedShortSet.has(leaf)) return false;
      for (const r of referencedShortSet) {
        if (leaf.startsWith(`${r}.`) || r.startsWith(`${leaf}.`)) return false;
      }
      return true;
    })
    .map((p) => `stat_data.${p}`);

  return {
    definedPaths,
    definedShortPaths,
    references,
    brokenReferences,
    unusedPaths,
  };
}

// ============================================================================
// 4. Greeting-Bound Variable Patch Matrix (Multi-Worldline Initial State)
// ============================================================================

export type GreetingPatchMap = Record<string, Record<string, unknown>>;

const GREETING_PATCH_BLOCK_RE =
  /\n?<UpdateVariable>\s*\/\* @agy-greeting-patch \*\/[\s\S]*?<\/UpdateVariable>/gi;

export function getCardGreetingPatches(card: CharacterCard): GreetingPatchMap {
  const raw = card.extensions?.greeting_patches;
  if (!isPlainObject(raw)) return {};
  const out: GreetingPatchMap = {};
  for (const [k, v] of Object.entries(raw)) {
    if (isPlainObject(v)) out[k] = deepClone(v);
  }
  return out;
}

function flattenPatchStatements(
  obj: Record<string, unknown>,
  prefix = 'stat_data',
  lines: string[] = [],
): string[] {
  for (const [k, v] of Object.entries(obj)) {
    const nextPath = `${prefix}.${k}`;
    if (isPlainObject(v) && Object.keys(v).length > 0) {
      flattenPatchStatements(v, nextPath, lines);
    } else {
      lines.push(`_.set(${JSON.stringify(nextPath)}, ${JSON.stringify(v)});`);
    }
  }
  return lines;
}

export function embedGreetingPatchBlock(
  greetingText: string,
  patchObj?: Record<string, unknown>,
): string {
  const stripped = greetingText.replace(GREETING_PATCH_BLOCK_RE, '').trimEnd();
  if (!patchObj || Object.keys(patchObj).length === 0) {
    return stripped;
  }
  const normalizedRoot = isPlainObject(patchObj.stat_data)
    ? (patchObj.stat_data as Record<string, unknown>)
    : patchObj;
  const stmts = flattenPatchStatements(normalizedRoot, 'stat_data');
  if (stmts.length === 0) return stripped;
  const block = `<UpdateVariable>\n/* @agy-greeting-patch */\n${stmts.join('\n')}\n</UpdateVariable>`;

  // Place before trailing <status-hud /> / <world-hud /> if present
  const hudMatch = /\n(<[a-zA-Z0-9_-]+-hud\s*\/?>)\s*$/i.exec(stripped);
  if (hudMatch && hudMatch.index !== undefined) {
    const body = stripped.slice(0, hudMatch.index).trimEnd();
    return `${body}\n${block}\n${hudMatch[1]}`;
  }
  return `${stripped}\n${block}`;
}

export function applyGreetingPatchesToCard(
  card: CharacterCard,
  patches: GreetingPatchMap,
  embedForStPortability = true,
): CharacterCard {
  const cleanPatches: GreetingPatchMap = {};
  for (const [idxStr, val] of Object.entries(patches)) {
    if (isPlainObject(val) && Object.keys(val).length > 0) {
      cleanPatches[idxStr] = val;
    }
  }

  const nextFirstMes = embedForStPortability
    ? embedGreetingPatchBlock(card.firstMes, cleanPatches['0'])
    : card.firstMes.replace(GREETING_PATCH_BLOCK_RE, '');

  const nextAlts = card.alternateGreetings.map((g, i) =>
    embedForStPortability
      ? embedGreetingPatchBlock(g, cleanPatches[String(i + 1)])
      : g.replace(GREETING_PATCH_BLOCK_RE, ''),
  );

  return {
    ...card,
    firstMes: nextFirstMes,
    alternateGreetings: nextAlts,
    extensions: {
      ...(card.extensions || {}),
      greeting_patches: cleanPatches,
    },
  };
}

// ============================================================================
// 5. Legacy Card Diagnostics & Non-Destructive Surgery (Reforger)
// ============================================================================

export interface LegacyDiagnosticItem {
  id: string;
  severity: 'error' | 'warn' | 'info';
  title: string;
  detail: string;
  autoFixable: boolean;
}

const GODMODDING_PATTERNS: RegExp[] = [
  /(?:^|\n)\s*\{\{user\}\}\s*[：:]/i,
  /你(?:心里暗想|心中一惊|决定走上前|毫不犹豫地开口|忍不住说道|不由自主地点头)/,
];

export function diagnoseLegacyCard(card: CharacterCard): LegacyDiagnosticItem[] {
  const items: LegacyDiagnosticItem[] = [];

  if (card.specVersion !== 'v3') {
    items.push({
      id: 'spec-v2',
      severity: 'info',
      title: '仍为旧版 V2 卡规范',
      detail: '可无损升级至 chara_card_v3，完整启用 @D 深度提示词、内置正则与 MVU 初始化扩展。',
      autoFixable: true,
    });
  }

  const allGreetings = [card.firstMes, ...card.alternateGreetings];
  const godmodIdx = allGreetings.findIndex((g) => GODMODDING_PATTERNS.some((re) => re.test(g)));
  if (godmodIdx >= 0) {
    items.push({
      id: 'greeting-godmod',
      severity: 'error',
      title: `${godmodIdx === 0 ? '主开场白' : `备选开场白 #${godmodIdx}`} 存在代写 {{user}} 风险`,
      detail: '检测到疑似替玩家发言或决定心理活动的句式，大模型极易沿袭此习惯在后续轮次抢话。',
      autoFixable: false,
    });
  }

  if (!card.depthPrompt?.prompt?.trim()) {
    items.push({
      id: 'missing-depth-guard',
      severity: 'warn',
      title: '缺少 @D1 贴底防抢话 / 防升华护栏',
      detail: '未设置角色深度提示词（Depth Prompt），长对话中容易出现代笔 {{user}} 或结尾强行说教升华。',
      autoFixable: true,
    });
  }

  if (!card.mesExample?.trim()) {
    items.push({
      id: 'missing-mes-example',
      severity: 'info',
      title: '缺少 mes_example 语感校准样本',
      detail: '补充 1~2 段 <START> 对话样本能显著固定角色口癖与句式颗粒度，防止十轮后变成通用 AI 腔。',
      autoFixable: true,
    });
  }

  const constantEntries = (card.characterBook?.entries || []).filter((e) => e.enabled && e.constant);
  const constantTokens = constantEntries.reduce((acc, e) => acc + estimateTokens(e.content), 0);
  if (constantTokens > 900) {
    items.push({
      id: 'bloated-constant-lore',
      severity: 'warn',
      title: `常驻蓝灯世界书偏重 (${constantEntries.length} 条 / ~${constantTokens} Tokens)`,
      detail: '大量设定每轮无条件常驻会挤占历史上下文并提前剧透后期设定，建议改用关键词触发或 EJS 阶段判断。',
      autoFixable: false,
    });
  }

  const hasMvu =
    (isPlainObject(card.initVariables) && Object.keys(card.initVariables).length > 0) ||
    (isPlainObject(card.extensions?.mvu_init) &&
      Object.keys(card.extensions!.mvu_init as object).length > 0);
  if (!hasMvu) {
    items.push({
      id: 'no-mvu',
      severity: 'info',
      title: '尚未挂载 MVU 动态状态树',
      detail: '可一键外挂纯 MVU 逻辑账本或 EJS+MVU+正则交互状态栏，让关系演进与随身物品自动持久化。',
      autoFixable: true,
    });
  }

  const displayRx = (card.regexScripts || []).filter((r) => !r.disabled && r.markdownOnly);
  const stripRx = (card.regexScripts || []).filter((r) => !r.disabled && r.promptOnly);
  if (displayRx.length > 0 && stripRx.length === 0) {
    items.push({
      id: 'missing-strip-regex',
      severity: 'warn',
      title: '存在前端渲染正则但缺少历史楼层 Prompt 剥离正则',
      detail: '历史回复末尾的状态标签会原样堆积在上下文中浪费 Token，建议补齐 minDepth: 1 的剥离规则。',
      autoFixable: true,
    });
  }

  return items;
}

export interface LegacyReforgeOptions {
  addAntiOocGuardrails: boolean;
  upgradeMode: 'keep-structure' | 'add-mvu-core' | 'add-ejs-mvu-ui';
  uiThemeId?: UiForgeThemeId;
}

export interface LegacyReforgeResult {
  upgradedCard: CharacterCard;
  appliedActions: string[];
}

export function reforgeLegacyCard(
  card: CharacterCard,
  opts: LegacyReforgeOptions,
): LegacyReforgeResult {
  const next: CharacterCard = deepClone(card);
  next.specVersion = 'v3';
  const appliedActions: string[] = [];

  if (opts.addAntiOocGuardrails) {
    if (!next.depthPrompt?.prompt?.trim()) {
      next.depthPrompt = {
        prompt:
          '[表演与边界铁律] 保持{{char}}的性格棱角与说话习惯；严禁替{{user}}描写任何发言、行动决定或心理活动；禁止在段落末尾总结升华。',
        depth: 1,
        role: 'system',
      };
      appliedActions.push('注入 @D1 防抢话与防总结升华护栏');
    }
    if (!next.postHistoryInstructions?.trim()) {
      next.postHistoryInstructions =
        '以沉浸式中文叙事回应，通过具体动作细节与潜台词展现{{char}}态度，把行动选择权留给{{user}}。';
      appliedActions.push('补齐 Post-History Instructions 叙事锚点');
    }
  }

  if (opts.upgradeMode === 'add-mvu-core' || opts.upgradeMode === 'add-ejs-mvu-ui') {
    const existingInit = isPlainObject(next.initVariables)
      ? next.initVariables
      : isPlainObject(next.extensions?.mvu_init)
        ? (next.extensions!.mvu_init as Record<string, unknown>)
        : null;

    if (!existingInit || Object.keys(existingInit).length === 0) {
      const mvuSkeleton = {
        stat_data: {
          [next.name || '角色']: {
            好感度: 25,
            信任度: 20,
            当前情绪: '审视观察',
            关系阶段: '初识',
          },
          主角: {
            状态: '正常',
            持有物: [] as string[],
          },
          当前局势: {
            时间: '初遇当日',
            地点: '当前场景',
            暗线备忘: '尚未探明核心秘密',
          },
        },
      };
      next.initVariables = mvuSkeleton;
      next.extensions = { ...(next.extensions || {}), mvu_init: mvuSkeleton };
      appliedActions.push('无损挂载 stat_data 动态变量初始树');
    }

    const baseBook =
      next.characterBook ||
      normalizeLorebook(
        { name: `${next.name} · 改造世界书`, entries: [] },
        `${next.name} · 改造世界书`,
        `charbook-${next.id}`,
      );

    const hasMvuContract = baseBook.entries.some((e) => /<UpdateVariable>/i.test(e.content));
    const newEntries: LorebookEntry[] = [...baseBook.entries];
    const withUi = opts.upgradeMode === 'add-ejs-mvu-ui';
    const charKey = next.name || '角色';

    if (!hasMvuContract) {
      newEntries.unshift({
        id: `entry-reforge-mvu-${makeUuid().slice(0, 6)}`,
        uid: 900,
        title: '核心协议：MVU 动态变量更新契约',
        keys: ['MVU_SYNC'],
        secondaryKeys: [],
        selective: false,
        selectiveLogic: 'AND_ANY',
        content: `[MVU 状态同步协议]\n当本轮剧情引发关系、情绪、地点、时间或持有物变化时，在回复正文末尾输出：\n<UpdateVariable>\n_.set('stat_data.${charKey}.好感度', 新数值);\n_.set('stat_data.${charKey}.当前情绪', '新情绪');\n</UpdateVariable>${withUi ? '\n并在最后一行独立输出 <status-hud />（勿包代码块）。' : ''}`,
        enabled: true,
        constant: true,
        position: 'at_depth',
        depth: 0,
        role: 'system',
        order: 310,
        probability: 100,
        useProbability: true,
        excludeRecursion: true,
        preventRecursion: true,
        delayUntilRecursion: 0,
        sticky: 0,
        cooldown: 0,
        delay: 0,
        group: '',
        groupWeight: 100,
      });
      appliedActions.push('写入 <UpdateVariable> 自动记账世界书契约');
    }

    if (withUi) {
      const hasEjsStage = baseBook.entries.some((e) => e.content.includes('<%'));
      if (!hasEjsStage) {
        newEntries.push({
          id: `entry-reforge-ejs-${makeUuid().slice(0, 6)}`,
          uid: 901,
          title: 'EJS 关系分阶态度透视（常驻省流）',
          keys: ['EJS_STAGE'],
          secondaryKeys: [],
          selective: false,
          selectiveLogic: 'AND_ANY',
          content: `<%
const charData = _.get(stat_data, ${JSON.stringify(charKey)}, {});
const aff = Number(charData['好感度'] ?? 25);
const mood = charData['当前情绪'] || '审视';
if (aff < 25) { %>[当前阶段：戒备试探 | 好感 <%= aff %> | 情绪：<%= mood %>] {{char}}保持防御距离，绝不轻易吐露核心弱点。<%
} else if (aff < 65) { %>[当前阶段：默契升温 | 好感 <%= aff %> | 情绪：<%= mood %>] {{char}}态度明显软化，开始流露私下习惯与微妙在乎。<%
} else { %>[当前阶段：深层羁绊 | 好感 <%= aff %> | 情绪：<%= mood %>] {{char}}对{{user}}展现出极强的偏爱、信任或占有欲，愿意托付隐秘过往。<% } %>`,
          enabled: true,
          constant: true,
          position: 'at_depth',
          depth: 1,
          role: 'system',
          order: 250,
          probability: 100,
          useProbability: true,
          excludeRecursion: true,
          preventRecursion: true,
          delayUntilRecursion: 0,
          sticky: 0,
          cooldown: 0,
          delay: 0,
          group: '',
          groupWeight: 100,
        });
        appliedActions.push('注入 EJS 三阶段动态好感解锁条目');
      }

      const themeId = opts.uiThemeId || 'cyber-glitch';
      const uiHtml = buildUiForgeHtml({ themeId, tagName: 'status-hud', title: `${next.name} · 状态终端` });
      const rxPair = buildUiForgeRegexPair({ tagName: 'status-hud', html: uiHtml });
      const filteredExisting = (next.regexScripts || []).filter(
        (r) => !r.id.startsWith('rx-uiforge-status-hud-'),
      );
      next.regexScripts = [...filteredExisting, ...rxPair];

      if (!/<status-hud\b/i.test(next.firstMes)) {
        next.firstMes = `${next.firstMes.trimEnd()}\n<status-hud />`;
      }
      next.alternateGreetings = next.alternateGreetings.map((g) =>
        g.trim() && !/<status-hud\b/i.test(g) ? `${g.trimEnd()}\n<status-hud />` : g,
      );
      appliedActions.push(`装配「${themeId}」双端兼容正则前端与历史剥离规则`);
    } else {
      // Pure MVU Core: ensure <UpdateVariable> history strip regex so past turns stay clean in prompt
      const hasUpdateStrip = (next.regexScripts || []).some((r) =>
        r.findRegex.includes('UpdateVariable'),
      );
      if (!hasUpdateStrip) {
        next.regexScripts = [
          ...(next.regexScripts || []),
          {
            id: 'rx-mvu-core-strip-history',
            scriptName: '剥离历史楼层 <UpdateVariable> 指令块 (Prompt Only)',
            findRegex: '/\\n?<UpdateVariable>[\\s\\S]*?<\\/UpdateVariable>/gi',
            replaceString: '',
            trimStrings: [],
            placement: ['ai_output'],
            disabled: false,
            markdownOnly: false,
            promptOnly: true,
            runOnEdit: false,
            minDepth: 1,
            maxDepth: null,
          },
        ];
        appliedActions.push('注入纯 MVU 历史 <UpdateVariable> 静默清理正则');
      }
    }

    next.characterBook = { ...baseBook, entries: newEntries, updatedAt: Date.now() };
  }

  return {
    upgradedCard: finalizeForgedCard(next),
    appliedActions,
  };
}

// Re-preserve direct normalized fields cleanly without losing V3 properties
export function finalizeForgedCard(card: CharacterCard): CharacterCard {
  return {
    ...card,
    specVersion: 'v3',
    extensions: {
      ...(card.extensions || {}),
      depth_prompt: card.depthPrompt,
      regex_scripts: card.regexScripts,
      ...(card.initVariables !== undefined ? { mvu_init: card.initVariables } : {}),
    },
    updatedAt: Date.now(),
  };
}

// ============================================================================
// 6. EJS Live Dry-Run & SillyTavern Portability Gate
// ============================================================================

export interface EjsDryRunEntryResult {
  entryId: string;
  title: string;
  constant: boolean;
  hasEjs: boolean;
  compiledText: string;
  tokens: number;
  error?: string;
}

export function dryRunCardLorebook(
  card: CharacterCard,
  mockStructuredVars?: Record<string, unknown>,
  userName = '旅人',
): {
  entries: EjsDryRunEntryResult[];
  cardBaseTokens: {
    description: number;
    personality: number;
    scenario: number;
    firstMes: number;
    mesExample: number;
    depthPrompt: number;
    constantLore: number;
    totalPermanent: number;
  };
} {
  const struct =
    mockStructuredVars ||
    (isPlainObject(card.initVariables)
      ? card.initVariables
      : isPlainObject(card.extensions?.mvu_init)
        ? (card.extensions!.mvu_init as Record<string, unknown>)
        : {});
  const mergedStruct = deepMergeMvuObjects({}, struct);
  const flatVars = serializeStructuredToFlat(extractStructuredState({}, mergedStruct), {});

  const entries: EjsDryRunEntryResult[] = [];
  for (const entry of card.characterBook?.entries || []) {
    if (!entry.enabled) continue;
    const hasEjs = entry.content.includes('<%');
    try {
      const macroOut = expandMacros(entry.content, {
        charName: card.name,
        userName,
        charDescription: card.description,
        charPersonality: card.personality,
        scenario: card.scenario,
        chatVariables: { ...flatVars },
        globalVariables: {},
      });
      let text = macroOut.text;
      if (hasEjs) {
        const ejsOut = evaluateEjsTemplate(text, {
          charName: card.name,
          userName,
          charDescription: card.description,
          charPersonality: card.personality,
          scenario: card.scenario,
          chatVariables: macroOut.chatVariables,
          globalVariables: macroOut.globalVariables,
          structuredVariables: deepClone(mergedStruct),
          lorebooks: card.characterBook ? [card.characterBook] : [],
        });
        text = ejsOut.text;
      }
      entries.push({
        entryId: entry.id,
        title: entry.title,
        constant: entry.constant,
        hasEjs,
        compiledText: text,
        tokens: estimateTokens(text),
      });
    } catch (err) {
      entries.push({
        entryId: entry.id,
        title: entry.title,
        constant: entry.constant,
        hasEjs,
        compiledText: '',
        tokens: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const descTok = estimateTokens(card.description);
  const persTok = estimateTokens(card.personality);
  const scenTok = estimateTokens(card.scenario);
  const firstTok = estimateTokens(card.firstMes);
  const exTok = estimateTokens(card.mesExample);
  const depthTok = estimateTokens(card.depthPrompt?.prompt || '');
  const constLoreTok = entries.filter((e) => e.constant).reduce((s, e) => s + e.tokens, 0);

  return {
    entries,
    cardBaseTokens: {
      description: descTok,
      personality: persTok,
      scenario: scenTok,
      firstMes: firstTok,
      mesExample: exTok,
      depthPrompt: depthTok,
      constantLore: constLoreTok,
      totalPermanent: descTok + persTok + scenTok + exTok + depthTok + constLoreTok,
    },
  };
}

export interface StPortabilityCheckItem {
  id: string;
  ok: boolean;
  level: 'pass' | 'warn' | 'fail';
  label: string;
  detail: string;
}

export function auditStPortability(card: CharacterCard): StPortabilityCheckItem[] {
  const checks: StPortabilityCheckItem[] = [];

  checks.push({
    id: 'v3-spec',
    ok: card.specVersion === 'v3',
    level: card.specVersion === 'v3' ? 'pass' : 'warn',
    label: 'Chara Card V3 标准封装',
    detail:
      card.specVersion === 'v3'
        ? '导出 PNG 时将同时内嵌 ccv3 与 chara (V2) 双区块，原版 SillyTavern 即拖即用。'
        : '当前标记为 V2，导出时虽会自动补齐双区块，建议切换为 V3。',
  });

  const agyOnlyBridgeScripts = (card.regexScripts || []).filter(
    (r) =>
      !r.disabled &&
      r.replaceString.includes('TavernBridge.') &&
      !r.replaceString.includes('TavernHelper.triggerSlash'),
  );
  checks.push({
    id: 'dual-bridge-ui',
    ok: agyOnlyBridgeScripts.length === 0,
    level: agyOnlyBridgeScripts.length === 0 ? 'pass' : 'warn',
    label: '正则前端双宿主交互桥接 (AGY ⇄ 原版 ST 酒馆助手)',
    detail:
      agyOnlyBridgeScripts.length === 0
        ? '前端按钮同时兼容 TavernBridge 与原版酒馆助手 TavernHelper.triggerSlash。'
        : `有 ${agyOnlyBridgeScripts.length} 条前端正则仅调用了 TavernBridge，在原版 ST 中点击快捷按钮需补上 TavernHelper.triggerSlash 回退（用 UI 锻造炉重铸即可自动补齐）。`,
  });

  const dryRun = dryRunCardLorebook(card);
  const ejsErrors = dryRun.entries.filter((e) => e.error);
  checks.push({
    id: 'ejs-syntax',
    ok: ejsErrors.length === 0,
    level: ejsErrors.length === 0 ? 'pass' : 'fail',
    label: 'ST-Prompt-Template (EJS) 语法实跑校验',
    detail:
      ejsErrors.length === 0
        ? '全部世界书 EJS 模板均通过沙盒干跑编译。'
        : `有 ${ejsErrors.length} 条世界书 EJS 编译报错：${ejsErrors.map((e) => `${e.title} (${e.error})`).join('；')}`,
  });

  const radar = analyzeCardVariables(card);
  checks.push({
    id: 'var-radar',
    ok: radar.brokenReferences.length === 0,
    level: radar.brokenReferences.length === 0 ? 'pass' : 'warn',
    label: 'MVU 变量路径一致性校验',
    detail:
      radar.brokenReferences.length === 0
        ? `全部 ${radar.references.length} 处变量引用均与 mvu_init 对齐。`
        : `检测到 ${radar.brokenReferences.length} 处未在 mvu_init 定义的变量引用（如 ${radar.brokenReferences[0].path}）。`,
  });

  return checks;
}

// ============================================================================
// 7. Reverse-Decompile Existing / Downloaded CharacterCard -> Workshop Draft
// ============================================================================

const BOILERPLATE_LORE_KEYS = new Set([
  'MVU_CONTRACT',
  'MVU_CORE_CONTRACT',
  'MVU_SYNC',
  'EJS_RELATION',
  'EJS_STAGE',
  'WORLD_GM',
  'TENSION',
  'RULE',
]);

export function decompileCardToWorkshopDraft(
  card: CharacterCard,
  masterId = 'reina',
): Record<string, unknown> {
  const hasMvu =
    (isPlainObject(card.initVariables) && Object.keys(card.initVariables).length > 0) ||
    (isPlainObject(card.extensions?.mvu_init) &&
      Object.keys(card.extensions!.mvu_init as object).length > 0);
  const displayRx = (card.regexScripts || []).find((r) => !r.disabled && r.markdownOnly);
  const hudEnabled = Boolean(displayRx);

  const inferredTpl =
    typeof card.extensions?.sourceTemplateId === 'string'
      ? card.extensions.sourceTemplateId
      : hudEnabled
        ? 'mvu-rpg-hud'
        : hasMvu
          ? 'mvu-core'
          : 'narrative-v3';

  const stripTrailingHud = (s: string) =>
    s
      .replace(/\n?<UpdateVariable>\s*\/\* @agy-greeting-patch \*\/[\s\S]*?<\/UpdateVariable>/gi, '')
      .replace(/\n?<(?:status-hud|world-hud)\s*\/?>\s*$/gi, '')
      .trim();

  const rawMvu = isPlainObject(card.initVariables)
    ? card.initVariables
    : isPlainObject(card.extensions?.mvu_init)
      ? (card.extensions!.mvu_init as Record<string, unknown>)
      : {};
  const mvuStatRoot = isPlainObject(rawMvu.stat_data) ? rawMvu.stat_data : rawMvu;

  const customLore = (card.characterBook?.entries || [])
    .filter((e) => !e.keys.some((k) => BOILERPLATE_LORE_KEYS.has(k)))
    .map((e) => ({
      title: e.title,
      keys: e.keys,
      secondaryKeys: e.secondaryKeys,
      content: e.content,
      constant: e.constant,
      position: e.position,
      depth: e.depth,
      order: e.order,
    }));

  return {
    masterId,
    createdCardId: card.id,
    templateId: inferredTpl,
    uiThemeId:
      typeof card.extensions?.uiThemeId === 'string'
        ? card.extensions.uiThemeId
        : 'parchment-trpg',
    hudEnabled,
    name: card.name,
    tags: card.tags,
    description: card.description,
    personality: card.personality,
    scenario: card.scenario,
    firstMes: stripTrailingHud(card.firstMes),
    alternateGreetings: card.alternateGreetings.map(stripTrailingHud),
    mesExample: card.mesExample,
    postHistoryInstructions: card.postHistoryInstructions,
    depthPrompt: card.depthPrompt?.prompt || '',
    mvuInit: deepClone(mvuStatRoot),
    loreEntries: customLore,
    greetingPatches: getCardGreetingPatches(card),
    stageNote: `已载入《${card.name}》完整设定，随时可向主理人提修改或扩写需求`,
    completion: 85,
  };
}

