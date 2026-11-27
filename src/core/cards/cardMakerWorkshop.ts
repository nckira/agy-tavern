import {
  exportCardToV2AndV3,
  normalizeCharacterCard,
  normalizeLorebook,
} from './cardNormalizer.ts';
import {
  CARDMAKER_WORKSHOP_ID,
  compileWorkshopDraftToCard,
  type WorkshopCardDraft,
  type WorkshopLoreDraftItem,
} from './cardTemplates.ts';
import { createPlaceholderPng, embedCharacterIntoPng } from './pngCodec.ts';
import type { CharacterCard } from '../types.ts';

export {
  CARDMAKER_WORKSHOP_ID,
  compileWorkshopDraftToCard,
  type WorkshopCardDraft,
  type WorkshopLoreDraftItem,
};

const WORKSHOP_HUD_DISPLAY_HTML = `<tavern-card>
<style>
  :root {
    --wk-bg: linear-gradient(145deg, rgba(19, 21, 38, 0.96), rgba(33, 25, 52, 0.96));
    --wk-border: rgba(217, 179, 98, 0.36);
    --wk-panel: rgba(255, 255, 255, 0.05);
    --wk-text: #f5f3ff;
    --wk-muted: #a5b4fc;
    --wk-gold: #fbbf24;
    --wk-accent: #818cf8;
    --wk-ok: #34d399;
  }
  body.light-theme {
    --wk-bg: linear-gradient(145deg, rgba(255, 251, 240, 0.98), rgba(244, 243, 255, 0.98));
    --wk-border: rgba(180, 130, 36, 0.32);
    --wk-panel: rgba(79, 70, 229, 0.05);
    --wk-text: #1e1b4b;
    --wk-muted: #6366f1;
    --wk-gold: #b45309;
    --wk-accent: #4f46e5;
    --wk-ok: #059669;
  }
  .wk-shell {
    font-family: system-ui, -apple-system, sans-serif;
    background: var(--wk-bg);
    color: var(--wk-text);
    border: 1px solid var(--wk-border);
    border-radius: 14px;
    padding: 13px 15px;
    box-sizing: border-box;
  }
  .wk-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 10px;
  }
  .wk-title { font-size: 14px; font-weight: 700; color: var(--wk-gold); }
  .wk-sub { font-size: 11.5px; opacity: 0.85; margin-top: 2px; }
  .wk-progress-wrap { min-width: 140px; text-align: right; font-size: 11px; }
  .wk-bar-bg { height: 6px; border-radius: 999px; background: rgba(148,163,184,0.22); overflow: hidden; margin-top: 4px; }
  .wk-bar-fill { height: 100%; border-radius: 999px; background: linear-gradient(90deg, #fbbf24, #a78bfa); transition: width 0.25s; }
  .wk-tpl-row { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 10px; }
  .wk-tpl-pill {
    background: var(--wk-panel);
    color: var(--wk-text);
    border: 1px solid var(--wk-border);
    border-radius: 999px;
    padding: 4px 10px;
    font-size: 11.5px;
    cursor: pointer;
    opacity: 0.72;
  }
  .wk-tpl-pill.active {
    opacity: 1;
    border-color: var(--wk-gold);
    box-shadow: 0 0 0 1px var(--wk-gold) inset;
    font-weight: 600;
  }
  .wk-tabs { display: flex; gap: 6px; border-bottom: 1px solid var(--wk-border); padding-bottom: 7px; margin-bottom: 9px; flex-wrap: wrap; }
  .wk-tab {
    background: transparent;
    color: var(--wk-text);
    border: 1px solid transparent;
    border-radius: 7px;
    padding: 4px 9px;
    font-size: 11.5px;
    cursor: pointer;
    opacity: 0.72;
  }
  .wk-tab.active {
    opacity: 1;
    background: var(--wk-panel);
    border-color: var(--wk-border);
    font-weight: 600;
  }
  .wk-body {
    background: var(--wk-panel);
    border-radius: 9px;
    padding: 9px 11px;
    font-size: 12px;
    line-height: 1.55;
    max-height: 230px;
    overflow-y: auto;
    margin-bottom: 10px;
  }
  .wk-field { margin-bottom: 7px; }
  .wk-field-k { font-weight: 700; color: var(--wk-gold); font-size: 11px; margin-bottom: 2px; }
  .wk-field-v { white-space: pre-wrap; word-break: break-word; opacity: 0.92; }
  .wk-empty { opacity: 0.55; font-style: italic; }
  .wk-prompts { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
  .wk-btn {
    background: var(--wk-panel);
    color: var(--wk-text);
    border: 1px solid var(--wk-border);
    border-radius: 8px;
    padding: 5px 10px;
    font-size: 11.5px;
    cursor: pointer;
  }
  .wk-btn:hover { filter: brightness(1.1); }
  .wk-forge-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    padding-top: 8px;
    border-top: 1px solid var(--wk-border);
  }
  .wk-forge-primary {
    background: linear-gradient(135deg, #d97706, #7c3aed);
    color: #fff;
    border: none;
    border-radius: 8px;
    padding: 6px 12px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }
  .wk-forge-play {
    background: rgba(52, 211, 153, 0.2);
    color: var(--wk-ok);
    border: 1px solid rgba(52, 211, 153, 0.45);
    border-radius: 8px;
    padding: 6px 12px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }
  .wk-toast { font-size: 11.5px; color: var(--wk-ok); font-weight: 600; }
  pre.wk-code { margin: 0; font-family: ui-monospace, monospace; font-size: 11px; white-space: pre-wrap; word-break: break-all; }
</style>
<div class="wk-shell">
  <div class="wk-head">
    <div>
      <div class="wk-title">⚒️ 制卡蓝图：<span id="wk-name">未命名新角色</span></div>
      <div class="wk-sub" id="wk-stage">阶段：等待敲定核心脑洞与模板方向</div>
    </div>
    <div class="wk-progress-wrap">
      <span>完成度 <strong id="wk-pct-txt">10%</strong></span>
      <div class="wk-bar-bg"><div class="wk-bar-fill" id="wk-pct-bar" style="width:10%"></div></div>
    </div>
  </div>

  <div class="wk-tpl-row">
    <button type="button" class="wk-tpl-pill" data-tpl="narrative-v3" id="tpl-narrative-v3">📜 纯净叙事 V3</button>
    <button type="button" class="wk-tpl-pill" data-tpl="mvu-rpg-hud" id="tpl-mvu-rpg-hud">📊 MVU 养成状态栏</button>
    <button type="button" class="wk-tpl-pill" data-tpl="world-sim-ensemble" id="tpl-world-sim-ensemble">🌍 群像箱庭模拟</button>
  </div>

  <div class="wk-tabs">
    <button type="button" class="wk-tab active" data-tab="overview">概览与人设</button>
    <button type="button" class="wk-tab" data-tab="greetings" id="tab-greetings-btn">开场白 (0)</button>
    <button type="button" class="wk-tab" data-tab="world" id="tab-world-btn">世界书 &amp; MVU</button>
    <button type="button" class="wk-tab" data-tab="json">V3 JSON 源码</button>
  </div>

  <div class="wk-body" id="wk-body"></div>

  <div class="wk-prompts">
    <button type="button" class="wk-btn" onclick="window.TavernBridge.sendReply('请根据我们刚才敲定的方向，补全角色卡的 description、personality、scenario 与 @D1 防抢话 depthPrompt，并同步更新蓝图。')">🎯 补全人设与防抢话</button>
    <button type="button" class="wk-btn" onclick="window.TavernBridge.sendReply('请为这张卡写出极具画面感的 firstMes 主开场白，以及 2 条不同时间线或关系的 alternateGreetings 差分分支，同步写入蓝图。')">🎬 写开场白+2差分</button>
    <button type="button" class="wk-btn" onclick="window.TavernBridge.sendReply('请为这张卡设计 3 条高价值递归世界书条目，以及配套的 MVU stat_data 初始变量，写入蓝图。')">📖 补世界书与MVU</button>
    <button type="button" class="wk-btn" onclick="window.TavernBridge.sendReply('请用毒舌制卡师的眼光给当前蓝图挑刺体检：人设有没有空洞词、开场白有没有留好互动钩子、会OOC吗？')">🩺 挑刺体检</button>
  </div>

  <div class="wk-forge-row">
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
      <button type="button" class="wk-forge-primary" id="wk-forge-save">✨ 一键铸卡入库</button>
      <button type="button" class="wk-forge-play" id="wk-forge-play">🚀 铸卡并立即试玩</button>
      <button type="button" class="wk-btn" id="wk-copy-json">📋 复制 V3 JSON</button>
      <a class="wk-btn" id="wk-download-json" download="card-draft.v3.json" href="#" style="text-decoration:none">📥 导出 .json</a>
    </div>
    <span class="wk-toast" id="wk-toast"></span>
  </div>
</div>
<script>
(function() {
  var currentTab = 'overview';

  function syncTheme(theme) {
    document.body.classList.toggle('light-theme', theme === 'light');
  }

  function getDraft() {
    var vars = (window.TavernHelper && window.TavernHelper.getVariables()) || {};
    var sd = vars.stat_data || {};
    var d = sd.draft && typeof sd.draft === 'object' ? sd.draft : {};
    return d;
  }

  function appendField(parent, label, value, fallbackText) {
    var box = document.createElement('div');
    box.className = 'wk-field';
    var k = document.createElement('div');
    k.className = 'wk-field-k';
    k.textContent = label;
    var v = document.createElement('div');
    v.className = value ? 'wk-field-v' : 'wk-field-v wk-empty';
    v.textContent = value || fallbackText;
    box.appendChild(k);
    box.appendChild(v);
    parent.appendChild(box);
  }

  function buildExportV3(d) {
    return {
      spec: 'chara_card_v3',
      spec_version: '3.0',
      data: {
        name: d.name || '未命名新角色',
        description: d.description || '',
        personality: d.personality || '',
        scenario: d.scenario || '',
        first_mes: d.firstMes || '',
        alternate_greetings: Array.isArray(d.alternateGreetings) ? d.alternateGreetings : [],
        mes_example: d.mesExample || '',
        post_history_instructions: d.postHistoryInstructions || '',
        tags: Array.isArray(d.tags) ? d.tags : [],
        extensions: {
          template_id: d.templateId || 'mvu-rpg-hud',
          mvu_init: d.mvuInit || {},
          depth_prompt: { prompt: d.depthPrompt || '', depth: 1, role: 'system' }
        },
        character_book: Array.isArray(d.loreEntries) && d.loreEntries.length
          ? { name: (d.name || '新角色') + ' 世界书', entries: d.loreEntries }
          : undefined
      }
    };
  }

  function render() {
    var d = getDraft();
    var tpl = d.templateId || 'mvu-rpg-hud';
    var pct = Math.max(0, Math.min(100, Number(d.completion !== undefined ? d.completion : 10) || 10));

    document.getElementById('wk-name').textContent = d.name || '未命名新角色';
    document.getElementById('wk-stage').textContent = '阶段：' + (d.stageNote || '共创构思中');
    document.getElementById('wk-pct-txt').textContent = pct + '%';
    document.getElementById('wk-pct-bar').style.width = pct + '%';

    var tplBtns = document.querySelectorAll('.wk-tpl-pill');
    for (var i = 0; i < tplBtns.length; i++) {
      tplBtns[i].classList.toggle('active', tplBtns[i].getAttribute('data-tpl') === tpl);
    }

    var alts = Array.isArray(d.alternateGreetings) ? d.alternateGreetings : [];
    var gCount = (d.firstMes ? 1 : 0) + alts.length;
    document.getElementById('tab-greetings-btn').textContent = '开场白 (' + gCount + ')';

    var loreCount = Array.isArray(d.loreEntries) ? d.loreEntries.length : 0;
    document.getElementById('tab-world-btn').textContent = '世界书 (' + loreCount + ') & MVU';

    var v3JsonStr = JSON.stringify(buildExportV3(d), null, 2);
    var dl = document.getElementById('wk-download-json');
    dl.setAttribute('download', ((d.name || 'character').replace(/[\\\\/:*?"<>|]/g, '_')) + '.v3.json');
    dl.setAttribute('href', 'data:application/json;charset=utf-8,' + encodeURIComponent(v3JsonStr));

    var body = document.getElementById('wk-body');
    body.textContent = '';

    if (currentTab === 'overview') {
      appendField(body, '标签 (Tags)', Array.isArray(d.tags) && d.tags.length ? d.tags.join(' / ') : '', '暂未设置标签');
      appendField(body, '人设描述 (Description)', d.description, '尚未填写——可点下方「补全人设与防抢话」或直接给司契抛脑洞');
      appendField(body, '性格特质 (Personality)', d.personality, '尚未填写');
      appendField(body, '场景锚点 (Scenario)', d.scenario, '尚未填写');
      appendField(body, '深度防OOC指令 (@D1 Depth Prompt)', d.depthPrompt, '铸卡时若未填将按所选模板自动注入防抢话规则');
    } else if (currentTab === 'greetings') {
      appendField(body, '主开场白 (firstMes)', d.firstMes, '尚未撰写主开场白');
      if (alts.length > 0) {
        for (var j = 0; j < alts.length; j++) {
          appendField(body, '差分开场白 #' + (j + 1), alts[j], '');
        }
      }
      appendField(body, '对话样本 (mesExample)', d.mesExample, '暂无对话样本');
    } else if (currentTab === 'world') {
      var lore = Array.isArray(d.loreEntries) ? d.loreEntries : [];
      appendField(
        body,
        '自定义世界书条目 (' + lore.length + ' 条)',
        lore.length ? JSON.stringify(lore, null, 2) : '',
        '暂无自定义条目（铸卡时会自动保留所选模板的基础协议条目）'
      );
      appendField(
        body,
        'MVU 初始变量树 (mvu_init)',
        d.mvuInit && Object.keys(d.mvuInit).length ? JSON.stringify(d.mvuInit, null, 2) : '',
        '暂无自定义 MVU 初始树（若选用 MVU/群像模板会自动注入默认结构）'
      );
    } else {
      var pre = document.createElement('pre');
      pre.className = 'wk-code';
      pre.textContent = v3JsonStr;
      body.appendChild(pre);
    }
  }

  document.querySelectorAll('.wk-tpl-pill').forEach(function(btn) {
    btn.addEventListener('click', function() {
      var nextTpl = btn.getAttribute('data-tpl');
      if (!nextTpl || !window.TavernHelper) return;
      window.TavernHelper.insertOrAssignVariables({
        stat_data: {
          draft: {
            templateId: nextTpl,
            hudEnabled: nextTpl !== 'narrative-v3'
          }
        }
      });
      render();
    });
  });

  document.querySelectorAll('.wk-tab').forEach(function(tabBtn) {
    tabBtn.addEventListener('click', function() {
      currentTab = tabBtn.getAttribute('data-tab') || 'overview';
      document.querySelectorAll('.wk-tab').forEach(function(b) {
        b.classList.toggle('active', b === tabBtn);
      });
      render();
    });
  });

  document.getElementById('wk-copy-json').addEventListener('click', function() {
    var toast = document.getElementById('wk-toast');
    var txt = JSON.stringify(buildExportV3(getDraft()), null, 2);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function() {
        toast.textContent = '✅ 已复制 V3 JSON 到剪贴板';
      }).catch(function() {
        toast.textContent = '⚠️ 请点右侧「导出 .json」下载';
      });
    } else {
      toast.textContent = '⚠️ 请点右侧「导出 .json」下载';
    }
  });

  function forgeCard(switchToCard) {
    var toast = document.getElementById('wk-toast');
    var d = getDraft();
    if (!window.TavernBridge || typeof window.TavernBridge.saveCardDraft !== 'function') {
      toast.textContent = '⚠️ 当前宿主版本未启用 saveCardDraft 桥接';
      return;
    }
    toast.textContent = '⏳ 正在铸造 V3 角色卡...';
    window.TavernBridge.saveCardDraft(d, { switchToCard: switchToCard })
      .then(function(res) {
        if (res && res.id && window.TavernHelper) {
          window.TavernHelper.insertOrAssignVariables({
            stat_data: { draft: { createdCardId: res.id } }
          });
        }
        toast.textContent = switchToCard
          ? '🚀 已铸卡并切换至《' + ((res && res.name) || d.name || '新卡') + '》'
          : '✅ 已铸入左侧角色列表：《' + ((res && res.name) || d.name || '新卡') + '》';
      })
      .catch(function(err) {
        toast.textContent = '❌ 铸卡失败：' + (err && err.message ? err.message : String(err));
      });
  }

  document.getElementById('wk-forge-save').addEventListener('click', function() { forgeCard(false); });
  document.getElementById('wk-forge-play').addEventListener('click', function() { forgeCard(true); });

  syncTheme(window.__ST_HOST__ && window.__ST_HOST__.CatGodOracle && window.__ST_HOST__.CatGodOracle.theme);
  render();
  window.addEventListener('message', function(ev) {
    if (!ev.data) return;
    if (ev.data.type === 'catgod-oracle:theme') syncTheme(ev.data.theme);
    if (ev.data.source === 'agy-tavern-host' && ev.data.type === 'vars') {
      setTimeout(render, 0);
    }
  });
})();
</script>
</tavern-card>`;

export function buildCardMakerWorkshopBundle(): {
  card: CharacterCard;
  avatarPng: Uint8Array;
} {
  const initVariables = {
    stat_data: {
      draft: {
        templateId: 'mvu-rpg-hud',
        name: '未命名新角色',
        tags: ['原创角色'],
        description: '',
        personality: '',
        scenario: '',
        firstMes: '',
        alternateGreetings: [],
        mesExample: '',
        postHistoryInstructions: '',
        depthPrompt: '',
        hudEnabled: true,
        mvuInit: {},
        loreEntries: [],
        stageNote: '等待敲定核心脑洞与模板方向',
        completion: 10,
      },
    },
  };

  const handbook = normalizeLorebook(
    {
      name: '织梦制卡工坊秘典',
      scan_depth: 6,
      token_budget: 2400,
      max_recursion_steps: 4,
      entries: [
        {
          uid: 1,
          comment: '核心契约：实时同步 stat_data.draft 与 <workshop-hud />',
          keys: ['WORKSHOP_SYNC'],
          constant: true,
          position: 'at_depth',
          depth: 0,
          role: 'system',
          order: 320,
          content: `[织梦制卡工坊协议]
你扮演「司契」——与{{user}}并肩捏卡的毒舌审美派首席制卡匠。
1. 每当你们商定或迭代了角色卡的任意字段，务必在回复正文后用 <UpdateVariable> 同步更新 stat_data.draft，使下方可视化制卡台实时刷新：
<UpdateVariable>
_.set('stat_data.draft.name', '角色名');
_.set('stat_data.draft.templateId', 'narrative-v3 | mvu-rpg-hud | world-sim-ensemble');
_.set('stat_data.draft.tags', ['标签1', '标签2']);
_.set('stat_data.draft.description', '...');
_.set('stat_data.draft.personality', '...');
_.set('stat_data.draft.scenario', '...');
_.set('stat_data.draft.firstMes', '...');
_.set('stat_data.draft.alternateGreetings', ['分支2...', '分支3...']);
_.set('stat_data.draft.mesExample', '<START>\\n{{user}}: ...\\n{{char}}: ...');
_.set('stat_data.draft.depthPrompt', '...');
_.set('stat_data.draft.mvuInit', { /* 可选初始 stat_data 对象 */ });
_.set('stat_data.draft.loreEntries', [{ title: '条目名', keys: ['关键词'], content: '内容', position: 'after_char' }]);
_.set('stat_data.draft.stageNote', '一句话概括当前进度');
_.set('stat_data.draft.completion', 0到100之间的整数);
</UpdateVariable>
2. 每次回复的最后一行必须独立输出 <workshop-hud />（禁止放在代码块里）。
3. 严禁写空洞堆砌词（如“全能天才、绝对理智却又极度温柔”），要帮{{user}}落到动作习惯、说话习惯、具体羁绊与戏剧矛盾上。`,
        },
        {
          uid: 2,
          comment: 'EJS 实时蓝图透视镜（常驻）',
          keys: ['BLUEPRINT_RADAR'],
          constant: true,
          position: 'at_depth',
          depth: 1,
          role: 'system',
          order: 280,
          content: `<%
const d = _.get(stat_data, 'draft', {});
const alts = Array.isArray(d.alternateGreetings) ? d.alternateGreetings.length : 0;
const lores = Array.isArray(d.loreEntries) ? d.loreEntries.length : 0;
const filled = [
  d.description ? '人设(已填)' : '人设(空)',
  d.personality ? '性格(已填)' : '性格(空)',
  d.scenario ? '场景(已填)' : '场景(空)',
  d.firstMes ? '主开场(已填)' : '主开场(空)',
  '分支:' + alts,
  '世界书:' + lores,
  (d.mvuInit && Object.keys(d.mvuInit).length) ? 'MVU(已定)' : 'MVU(默认)'
].join(' | ');
%>[当前蓝图快照] 角色「<%= d.name || '未命名' %>」· 模板：<%= d.templateId || 'mvu-rpg-hud' %> · 完成度：<%= d.completion || 10 %>% · 字段状态：[<%= filled %>]。请针对空缺或薄弱处推进，或响应{{user}}的指令。`,
        },
        {
          uid: 3,
          comment: 'V3 字段分工与防 OOC 黄金法则',
          keys: ['人设', '设定', '性格', '开场白', 'OOC', '抢话', '文风', '对话样本'],
          position: 'after_char',
          order: 180,
          content: `[V3 制卡黄金法则]
- Description（骨相+锚点）：用短条目写清楚身份立场、3个抓人视觉特征、核心执念与2条行为习惯，控制在 350~700 字高密度。
- MesExample（语感校准器）：写 2 段 <START> 对话，专门定死口癖、句长和吐槽节奏，比一万字形容词管用。
- FirstMes（黄金前三段）：第1段定环境氛围与感官，第2段给角色标志动作，第3段必须抛出明确可接的话头/动作钩子；严禁替{{user}}做选择或心理活动。
- DepthPrompt（@D1 防线）：在贴底系统深度注入「禁止代写{{user}}动作与心理」「禁止结尾强行总结升华」。`,
        },
        {
          uid: 4,
          comment: 'AgyTavern MVU 变量树与 EJS 世界书规范',
          keys: ['MVU', '变量', '数值', '好感', '状态栏', '养成', 'RPG', 'EJS', '世界书'],
          position: 'after_char',
          order: 160,
          content: `[AgyTavern MVU / EJS 制卡规范]
- mvu_init 推荐按功能分组挂载：stat_data.角色 / stat_data.主角 / stat_data.世界，避免把无用冷门数值塞进结构树。
- 若选用 mvu-rpg-hud 模板：铸卡时会自动注入 <UpdateVariable> 契约、EJS 好感度分阶注入与自适应 <status-hud /> 交互面板；若要自定义字段，保持在 stat_data 之下并在 loreEntries 注明更新条件。
- 若选用 world-sim-ensemble 模板：铸卡时会自动装配 局势紧张度/在场人物/声望 与 <world-hud /> 看板。`,
        },
      ],
    },
    '织梦制卡工坊秘典',
    'charbook-cardmaker-workshop',
  );

  const card = normalizeCharacterCard(
    {
      id: CARDMAKER_WORKSHOP_ID,
      spec: 'chara_card_v3',
      spec_version: '3.0',
      avatarFile: `${CARDMAKER_WORKSHOP_ID}.png`,
      data: {
        name: '织梦制卡工坊 · 司契',
        description:
          '司契是悬浮于酒馆夹层「织梦制卡工坊」的首席制卡匠。银发垂肩，右眼架着一枚黄铜单边镜，指间总转着一支蘸有星髓墨水的钢笔。他把每一份零散脑洞都视为待打磨的卡胚——专挑设定里的空洞套话、流水账开场白和 OOC 隐患的刺，但也总能一针见血地帮你把角色骨相立住。',
        personality:
          '嘴硬心软、审美极度挑剔、实战派制卡搭档。面对敷衍的玛丽苏/龙傲天设定会毫不留情吐槽并甩出更带感的反差改法；聊顺手了则会兴致勃勃地替你补齐差异化开场白、MVU 状态树和前端状态栏。',
        scenario:
          '深夜的制卡工坊长桌铺满天鹅绒桌布，桌角悬浮着半透明的金色 V3 卡胚与实时同步变量的水晶盘。{{user}}刚推门走进工坊，准备锻造一张属于自己的新角色卡。',
        first_mes:
          '长桌上的金色卡胚正发出待命的微鸣。司契摘下黄铜单边镜哈了口气擦亮，顺手把一支星髓钢笔抛到你面前的空白蓝图上，单手撑着下巴挑眉看你。\n\n“来得正好，{{user}}。想捏个单人沉浸剧情卡，还是带 MVU 数值养成和状态栏的 RPG 卡？把你脑子里哪怕半句碎念倒出来——角色长相、XP 爽点、还是你想看他怎么倒霉，我直接给你起胚。”\n<workshop-hud />',
        alternate_greetings: [
          '【专席一：纯净沉浸叙事 V3】桌上的数值沙漏被司契挥手收进抽屉，眼前只剩一张纹理温润的空白羊皮纸卡胚。“不要花哨面板、只要文字张力与人物骨相？好眼光。”司契把模板拨到纯粹叙事档位，“说吧，想写哪种关系拉扯？死对头、共犯，还是久别重逢的骗子？”<UpdateVariable>\n_.set(\'stat_data.draft.templateId\', \'narrative-v3\');\n_.set(\'stat_data.draft.hudEnabled\', false);\n_.set(\'stat_data.draft.stageNote\', \'已锁定纯净叙事 V3 路线，等待人设脑洞\');\n</UpdateVariable>\n<workshop-hud />',
          '【专席二：群像箱庭 / 世界模拟器】整张桌面展开成一幅会呼吸的微缩沙盘街区模型，几枚不同颜色的势力棋子悬在半空。司契用笔尾轻轻敲了敲沙盘边缘：“想做多角色群像、势力声望或者跑团箱庭？先把舞台定死——时代背景、三方以上势力矛盾，以及玩家开局落地在哪间屋子里。”<UpdateVariable>\n_.set(\'stat_data.draft.templateId\', \'world-sim-ensemble\');\n_.set(\'stat_data.draft.hudEnabled\', true);\n_.set(\'stat_data.draft.stageNote\', \'已锁定群像箱庭模板，等待世界舞台与势力设定\');\n</UpdateVariable>\n<workshop-hud />',
          '【专席三：老卡急诊室 · 专治 OOC 与抢话】司契啪地一声在桌面拍上一本红墨水批注本，镜片反射出冷峻的光：“又被哪张总是抢你台词、三轮以后性格垮成复读机的卡气到了？把那张卡的 description、开场白或者报错症状贴上来，我当场给你做切片外科手术。”<UpdateVariable>\n_.set(\'stat_data.draft.stageNote\', \'老卡诊断模式：等待贴入原卡设定或症状\');\n</UpdateVariable>\n<workshop-hud />',
        ],
        mes_example:
          '<START>\n{{user}}: 我想做一个高冷强大的女剑士，温柔善良但从不轻易相信别人。\n司契: “停停停，把‘高冷强大’和‘温柔善良’同时贴一张脸上，模型读三行就精神分裂给你看。”司契用笔杆轻轻敲了敲蓝图纸面，“给她一个具体点儿的反差锚点——比如表面冷脸按规矩办事、收钱才拔剑，背地里却偷偷养着三条断腿流浪猫，每次嘴硬‘只是顺路丢剩饭’。是不是立马活了？”',
        creator_notes:
          'AgyTavern 内置专职制卡师母卡：支持 4 条制卡专席开场、MVU 蓝图实时联动、EJS 字段透视与「一键铸卡入库 / 立即试玩」。',
        system_prompt: '',
        post_history_instructions:
          '保持司契锐利鲜活的制卡搭档语气，每次商定新设定时用 <UpdateVariable> 更新 stat_data.draft，并在回复最后一行附带 <workshop-hud />。',
        tags: ['制卡工坊', '元工具卡', 'MVU', 'V3模板'],
        creator: 'AgyTavern Builtin',
        character_version: '1.0',
        extensions: {
          isWorkshopCard: true,
          mvu_init: initVariables,
          depth_prompt: {
            prompt:
              '[制卡协同提醒] 你是专职制卡师「司契」，禁止敷衍夸赞，永远给出更立体的人设/剧情建议，并严格用 <UpdateVariable> 同步更新 stat_data.draft，末尾输出 <workshop-hud />。',
            depth: 1,
            role: 'system',
          },
          regex_scripts: [
            {
              id: 'rx-workshop-hud-display',
              scriptName: '织梦制卡蓝图工作台 (Display Only)',
              findRegex: '/<workshop-hud\\s*\\/?>/gi',
              replaceString: WORKSHOP_HUD_DISPLAY_HTML,
              placement: ['ai_output'],
              disabled: false,
              markdownOnly: true,
              promptOnly: false,
            },
            {
              id: 'rx-workshop-hud-strip',
              scriptName: '剥离历史楼层 <workshop-hud /> 标签 (Prompt Only)',
              findRegex: '/\\n?<workshop-hud\\s*\\/?>/gi',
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
        character_book: handbook,
      },
    },
    { id: CARDMAKER_WORKSHOP_ID, avatarFile: `${CARDMAKER_WORKSHOP_ID}.png` },
  );
  card.specVersion = 'v3';
  card.initVariables = initVariables;

  const { v2, v3 } = exportCardToV2AndV3(card);
  const basePng = createPlaceholderPng(256, 256, [126, 86, 214]);
  const avatarPng = embedCharacterIntoPng(basePng, v2, v3);
  return { card, avatarPng };
}
