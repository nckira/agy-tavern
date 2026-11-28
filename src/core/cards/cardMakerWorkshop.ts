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
import {
  listWorkshopMasters,
  WORKSHOP_MASTERS,
  type WorkshopMasterId,
} from './workshopMasters.ts';
import { createPlaceholderPng, embedCharacterIntoPng } from './pngCodec.ts';
import type { CharacterCard } from '../types.ts';

export {
  CARDMAKER_WORKSHOP_ID,
  compileWorkshopDraftToCard,
  type WorkshopCardDraft,
  type WorkshopLoreDraftItem,
  type WorkshopMasterId,
};

function buildWorkshopHudHtml(): string {
  const mastersClientPayload = listWorkshopMasters().map((m) => ({
    id: m.id,
    name: m.name,
    shortName: m.shortName,
    title: m.title,
    badge: m.badge,
    accent: m.accentColor,
    recTpl: m.recommendedTemplate,
    tagline: m.tagline,
    avatar: m.avatarDataUrl,
  }));

  return `<tavern-card>
<style>
  :root {
    --wk-bg: linear-gradient(145deg, rgba(16, 20, 38, 0.97), rgba(30, 22, 48, 0.97));
    --wk-border: rgba(129, 140, 248, 0.36);
    --wk-panel: rgba(255, 255, 255, 0.055);
    --wk-text: #f5f3ff;
    --wk-muted: #a5b4fc;
    --wk-gold: #38bdf8;
    --wk-accent: #818cf8;
    --wk-ok: #34d399;
  }
  body.light-theme {
    --wk-bg: linear-gradient(145deg, rgba(248, 250, 255, 0.98), rgba(243, 240, 255, 0.98));
    --wk-border: rgba(99, 102, 241, 0.30);
    --wk-panel: rgba(79, 70, 229, 0.055);
    --wk-text: #1e1b4b;
    --wk-muted: #4f46e5;
    --wk-gold: #0284c7;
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
  .wk-masters-bar {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 6px;
    margin-bottom: 10px;
  }
  .wk-master-card {
    display: flex;
    align-items: center;
    gap: 7px;
    background: var(--wk-panel);
    border: 1px solid var(--wk-border);
    border-radius: 10px;
    padding: 5px 7px;
    cursor: pointer;
    opacity: 0.72;
    transition: all 0.16s ease;
    text-align: left;
    color: var(--wk-text);
  }
  .wk-master-card:hover { opacity: 0.95; }
  .wk-master-card.active {
    opacity: 1;
    border-color: var(--wk-gold);
    box-shadow: 0 0 0 1px var(--wk-gold) inset;
    background: rgba(56, 189, 248, 0.11);
  }
  .wk-master-ava {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    object-fit: cover;
    flex-shrink: 0;
    border: 1.5px solid var(--wk-border);
  }
  .wk-master-meta { min-width: 0; overflow: hidden; }
  .wk-master-name { font-size: 11.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .wk-master-role { font-size: 10px; opacity: 0.78; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .wk-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 9px;
  }
  .wk-title { font-size: 13.5px; font-weight: 700; color: var(--wk-gold); }
  .wk-sub { font-size: 11px; opacity: 0.85; margin-top: 2px; }
  .wk-progress-wrap { min-width: 130px; text-align: right; font-size: 11px; }
  .wk-bar-bg { height: 6px; border-radius: 999px; background: rgba(148,163,184,0.22); overflow: hidden; margin-top: 4px; }
  .wk-bar-fill { height: 100%; border-radius: 999px; background: linear-gradient(90deg, #38bdf8, #e879f9); transition: width 0.25s; }
  .wk-tpl-row { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 8px; }
  .wk-tpl-pill {
    background: var(--wk-panel);
    color: var(--wk-text);
    border: 1px solid var(--wk-border);
    border-radius: 999px;
    padding: 4px 10px;
    font-size: 11px;
    cursor: pointer;
    opacity: 0.74;
  }
  .wk-tpl-pill.active {
    opacity: 1;
    border-color: var(--wk-gold);
    box-shadow: 0 0 0 1px var(--wk-gold) inset;
    font-weight: 600;
  }
  .wk-ui-row { display: flex; gap: 5px; flex-wrap: wrap; align-items: center; margin-bottom: 9px; font-size: 11px; }
  .wk-ui-pill {
    background: transparent;
    color: var(--wk-text);
    border: 1px dashed var(--wk-border);
    border-radius: 6px;
    padding: 2px 7px;
    font-size: 10.5px;
    cursor: pointer;
    opacity: 0.75;
  }
  .wk-ui-pill.active {
    opacity: 1;
    border-style: solid;
    border-color: var(--wk-gold);
    background: var(--wk-panel);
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
    max-height: 220px;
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
    font-size: 11px;
    cursor: pointer;
  }
  .wk-btn:hover { filter: brightness(1.12); }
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
    background: linear-gradient(135deg, #0284c7, #7c3aed);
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
  <div class="wk-masters-bar" id="wk-masters-bar"></div>

  <div class="wk-head">
    <div>
      <div class="wk-title">⚒️ 制卡蓝图：<span id="wk-name">未命名新角色</span></div>
      <div class="wk-sub" id="wk-stage">阶段：等待敲定核心脑洞与架构路线</div>
    </div>
    <div class="wk-progress-wrap">
      <span>完成度 <strong id="wk-pct-txt">10%</strong></span>
      <div class="wk-bar-bg"><div class="wk-bar-fill" id="wk-pct-bar" style="width:10%"></div></div>
    </div>
  </div>

  <div class="wk-tpl-row">
    <button type="button" class="wk-tpl-pill" data-tpl="narrative-v3">📜 纯文字 V3</button>
    <button type="button" class="wk-tpl-pill" data-tpl="mvu-core">🧮 纯 MVU 账本</button>
    <button type="button" class="wk-tpl-pill" data-tpl="mvu-rpg-hud">⚡ EJS+MVU+前端</button>
    <button type="button" class="wk-tpl-pill" data-tpl="world-sim-ensemble">🌍 群像箱庭</button>
  </div>

  <div class="wk-ui-row" id="wk-ui-row">
    <span style="opacity:0.75">🎨 前端皮肤：</span>
    <button type="button" class="wk-ui-pill" data-ui="cyber-glitch">⚡ 赛博霓虹</button>
    <button type="button" class="wk-ui-pill" data-ui="glass-phone">💎 微光琉璃</button>
    <button type="button" class="wk-ui-pill" data-ui="parchment-trpg">📜 烫金羊皮</button>
    <button type="button" class="wk-ui-pill" data-ui="abyss-noir">🍷 绯夜暗黑</button>
    <button type="button" class="wk-ui-pill" data-ui="minimal-pill">🫧 极简胶囊</button>
  </div>

  <div class="wk-tabs">
    <button type="button" class="wk-tab active" data-tab="overview">概览与人设</button>
    <button type="button" class="wk-tab" data-tab="greetings" id="tab-greetings-btn">开场白 (0)</button>
    <button type="button" class="wk-tab" data-tab="world" id="tab-world-btn">世界书 &amp; MVU</button>
    <button type="button" class="wk-tab" data-tab="json">V3 JSON 源码</button>
  </div>

  <div class="wk-body" id="wk-body"></div>

  <div class="wk-prompts">
    <button type="button" class="wk-btn" onclick="window.__wkReply('帮我进一步立住角色骨相、反差萌点与防抢话 @D1 护栏，并同步进蓝图。')">✨ 深化人设骨相</button>
    <button type="button" class="wk-btn" onclick="window.__wkReply('写 1 条黄金三段式主开场白 + 2 条不同世界线处境的差分开场白，同步进蓝图。')">🎬 锻造多分支开场白</button>
    <button type="button" class="wk-btn" onclick="window.__wkReply('根据当前路线设计精炼的 stat_data 变量树与 EJS 分阶解锁世界书条目，同步进蓝图。')">📊 生成 MVU &amp; EJS 世界书</button>
    <button type="button" class="wk-btn" id="wk-copy-json">📋 复制 JSON</button>
    <a class="wk-btn" id="wk-download-json" style="text-decoration:none;display:inline-block" href="#" download="character.v3.json">💾 导出 .json</a>
  </div>

  <div class="wk-forge-row">
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button type="button" class="wk-forge-primary" id="wk-forge-save">✨ 一键铸卡入库</button>
      <button type="button" class="wk-forge-play" id="wk-forge-play">🚀 铸卡并立即试玩</button>
    </div>
    <span class="wk-toast" id="wk-toast">可随时点上方头像切换 4 位制卡主理人</span>
  </div>
</div>
<script>
(function() {
  var MASTERS = ${JSON.stringify(mastersClientPayload)};
  var currentTab = 'overview';

  window.__wkReply = function(txt) {
    if (window.TavernBridge && window.TavernBridge.sendReply) window.TavernBridge.sendReply(txt);
    else if (window.TavernHelper && window.TavernHelper.triggerSlash) window.TavernHelper.triggerSlash('/send ' + txt + ' | /trigger');
  };

  function syncTheme(theme) {
    document.body.classList.toggle('light-theme', theme === 'light');
  }

  function getDraft() {
    var vars = (window.TavernHelper && window.TavernHelper.getVariables()) || {};
    var sd = vars.stat_data || {};
    return (sd && typeof sd.draft === 'object' && sd.draft) ? sd.draft : {};
  }

  function appendField(parent, label, val, emptyHint) {
    var wrap = document.createElement('div');
    wrap.className = 'wk-field';
    var k = document.createElement('div');
    k.className = 'wk-field-k';
    k.textContent = label;
    var v = document.createElement('div');
    v.className = 'wk-field-v' + (val ? '' : ' wk-empty');
    v.textContent = val || emptyHint;
    wrap.appendChild(k);
    wrap.appendChild(v);
    parent.appendChild(wrap);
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
        tags: Array.isArray(d.tags) ? d.tags : ['原创角色'],
        creator: '织梦制卡工坊',
        character_version: '1.0',
        extensions: {
          sourceTemplateId: d.templateId || 'mvu-rpg-hud',
          uiThemeId: d.uiThemeId || undefined,
          mvu_init: d.mvuInit && Object.keys(d.mvuInit).length ? { stat_data: d.mvuInit.stat_data || d.mvuInit } : undefined,
          depth_prompt: d.depthPrompt ? { prompt: d.depthPrompt, depth: 1, role: 'system' } : undefined
        },
        character_book: Array.isArray(d.loreEntries) && d.loreEntries.length
          ? { name: (d.name || '新角色') + ' 世界书', entries: d.loreEntries }
          : undefined
      }
    };
  }

  function renderMastersBar(activeMasterId) {
    var bar = document.getElementById('wk-masters-bar');
    bar.textContent = '';
    MASTERS.forEach(function(m) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wk-master-card' + (m.id === activeMasterId ? ' active' : '');
      btn.title = m.name + ' · ' + m.tagline;
      var img = document.createElement('img');
      img.className = 'wk-master-ava';
      img.src = m.avatar;
      img.alt = m.shortName;
      var meta = document.createElement('div');
      meta.className = 'wk-master-meta';
      var nm = document.createElement('div');
      nm.className = 'wk-master-name';
      nm.textContent = m.shortName;
      var rl = document.createElement('div');
      rl.className = 'wk-master-role';
      rl.textContent = m.badge;
      meta.appendChild(nm);
      meta.appendChild(rl);
      btn.appendChild(img);
      btn.appendChild(meta);
      btn.addEventListener('click', function() {
        if (!window.TavernHelper) return;
        window.TavernHelper.insertOrAssignVariables({
          stat_data: {
            draft: {
              masterId: m.id,
              stageNote: '已切换主理人至「' + m.name + '」(' + m.title + ')'
            }
          }
        });
        document.getElementById('wk-toast').textContent = '✨ 下一轮将由「' + m.shortName + '」接手陪你捏卡';
        render();
      });
      bar.appendChild(btn);
    });
  }

  function render() {
    var d = getDraft();
    var masterId = d.masterId || 'reina';
    var activeMaster = MASTERS.find(function(x) { return x.id === masterId; }) || MASTERS[0];
    document.documentElement.style.setProperty('--wk-gold', activeMaster.accent);
    renderMastersBar(activeMaster.id);

    var tpl = d.templateId || 'mvu-rpg-hud';
    var uiTheme = d.uiThemeId || 'cyber-glitch';
    var pct = Math.max(0, Math.min(100, Number(d.completion !== undefined ? d.completion : 10) || 10));

    document.getElementById('wk-name').textContent = d.name || '未命名新角色';
    document.getElementById('wk-stage').textContent = '主理人：' + activeMaster.shortName + ' · ' + (d.stageNote || activeMaster.tagline);
    document.getElementById('wk-pct-txt').textContent = pct + '%';
    document.getElementById('wk-pct-bar').style.width = pct + '%';

    document.querySelectorAll('.wk-tpl-pill').forEach(function(b) {
      b.classList.toggle('active', b.getAttribute('data-tpl') === tpl);
    });

    var hudOn = tpl === 'mvu-rpg-hud' || tpl === 'world-sim-ensemble';
    document.getElementById('wk-ui-row').style.display = tpl === 'mvu-rpg-hud' ? 'flex' : 'none';
    document.querySelectorAll('.wk-ui-pill').forEach(function(b) {
      b.classList.toggle('active', b.getAttribute('data-ui') === uiTheme);
    });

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
      appendField(body, '人设描述 (Description)', d.description, '尚未填写——直接跟' + activeMaster.shortName + '许愿抛脑洞即可实时生成');
      appendField(body, '性格特质 (Personality)', d.personality, '尚未填写');
      appendField(body, '场景锚点 (Scenario)', d.scenario, '尚未填写');
      appendField(body, '深度防OOC指令 (@D1 Depth Prompt)', d.depthPrompt, '铸卡时若未填将按所选分支自动注入防抢话护栏');
    } else if (currentTab === 'greetings') {
      appendField(body, '主开场白 (firstMes)', d.firstMes, '尚未撰写主开场白');
      for (var j = 0; j < alts.length; j++) {
        appendField(body, '差分开场白 #' + (j + 1), alts[j], '');
      }
      appendField(body, '对话样本 (mesExample)', d.mesExample, '暂无对话样本');
    } else if (currentTab === 'world') {
      var lore = Array.isArray(d.loreEntries) ? d.loreEntries : [];
      appendField(body, '自定义世界书条目 (' + lore.length + ' 条)', lore.length ? JSON.stringify(lore, null, 2) : '', '暂无自定义条目（铸卡时会自动装配该分支基础契约）');
      appendField(body, 'MVU 初始变量树 (mvu_init)', d.mvuInit && Object.keys(d.mvuInit).length ? JSON.stringify(d.mvuInit, null, 2) : '', hudOn || tpl === 'mvu-core' ? '将自动按模板生成默认 stat_data' : '当前为纯文字分支，零变量负担');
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
            hudEnabled: nextTpl === 'mvu-rpg-hud' || nextTpl === 'world-sim-ensemble'
          }
        }
      });
      render();
    });
  });

  document.querySelectorAll('.wk-ui-pill').forEach(function(btn) {
    btn.addEventListener('click', function() {
      var nextUi = btn.getAttribute('data-ui');
      if (!nextUi || !window.TavernHelper) return;
      window.TavernHelper.insertOrAssignVariables({
        stat_data: { draft: { uiThemeId: nextUi, hudEnabled: true } }
      });
      render();
    });
  });

  document.querySelectorAll('.wk-tab').forEach(function(tabBtn) {
    tabBtn.addEventListener('click', function() {
      currentTab = tabBtn.getAttribute('data-tab') || 'overview';
      document.querySelectorAll('.wk-tab').forEach(function(b) { b.classList.toggle('active', b === tabBtn); });
      render();
    });
  });

  document.getElementById('wk-copy-json').addEventListener('click', function() {
    var toast = document.getElementById('wk-toast');
    var txt = JSON.stringify(buildExportV3(getDraft()), null, 2);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(function() { toast.textContent = '✅ 已复制 V3 JSON'; });
    }
  });

  function forgeCard(switchToCard) {
    var toast = document.getElementById('wk-toast');
    var d = getDraft();
    if (!window.TavernBridge || typeof window.TavernBridge.saveCardDraft !== 'function') {
      toast.textContent = '⚠️ 请在 AgyTavern 内点击铸卡，或点上方「导出 .json」导入';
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
          : '✅ 已铸入左侧列表：《' + ((res && res.name) || d.name || '新卡') + '》（也可点顶栏「⚒️ 写卡台」深加工）';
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
}

export function buildCardMakerWorkshopBundle(customCoverPng?: Uint8Array): {
  card: CharacterCard;
  avatarPng: Uint8Array;
} {
  const initVariables = {
    stat_data: {
      draft: {
        masterId: 'reina',
        templateId: 'mvu-rpg-hud',
        uiThemeId: 'cyber-glitch',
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
        stageNote: '零奈坐镇：许愿三分支与前端锻造就绪',
        completion: 10,
      },
    },
  };

  const reina = WORKSHOP_MASTERS.reina;
  const lilith = WORKSHOP_MASTERS.lilith;
  const noelle = WORKSHOP_MASTERS.noelle;
  const siqi = WORKSHOP_MASTERS.siqi;

  const handbook = normalizeLorebook(
    {
      name: '织梦制卡工坊 · 四席秘典',
      scan_depth: 6,
      token_budget: 2600,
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
          order: 330,
          content: `[织梦制卡工坊协议]
1. 每当你们商定或迭代了角色卡的任意字段，务必在回复正文后用 <UpdateVariable> 同步更新 stat_data.draft，使下方制卡工作台实时刷新：
<UpdateVariable>
_.set('stat_data.draft.name', '角色名');
_.set('stat_data.draft.templateId', 'narrative-v3 | mvu-core | mvu-rpg-hud | world-sim-ensemble');
_.set('stat_data.draft.uiThemeId', 'cyber-glitch | glass-phone | parchment-trpg | abyss-noir | minimal-pill');
_.set('stat_data.draft.hudEnabled', true或false);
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
2. 每次回复的最后一行必须独立输出 <workshop-hud />（严禁包裹在代码块里）。
3. 严禁写空洞堆砌词，帮{{user}}落到具体动作锚点、反差习惯、口癖与戏剧钩子上。`,
        },
        {
          uid: 2,
          comment: 'EJS 四席主理人人格动态路由与蓝图快照（常驻）',
          keys: ['MASTER_PERSONA_ROUTER'],
          constant: true,
          position: 'at_depth',
          depth: 1,
          role: 'system',
          order: 295,
          content: `<%
const d = _.get(stat_data, 'draft', {});
const mid = d.masterId || 'reina';
const alts = Array.isArray(d.alternateGreetings) ? d.alternateGreetings.length : 0;
const lores = Array.isArray(d.loreEntries) ? d.loreEntries.length : 0;
const filled = [
  d.description ? '人设(已填)' : '人设(空)',
  d.personality ? '性格(已填)' : '性格(空)',
  d.scenario ? '场景(已填)' : '场景(空)',
  d.firstMes ? '主开场(已填)' : '主开场(空)',
  '分支:' + alts,
  '世界书:' + lores
].join(' | ');
if (mid === 'lilith') { %>${lilith.personaPrompt}
[语感示范]
${lilith.voiceSample}<%
} else if (mid === 'noelle') { %>${noelle.personaPrompt}
[语感示范]
${noelle.voiceSample}<%
} else if (mid === 'siqi') { %>${siqi.personaPrompt}
[语感示范]
${siqi.voiceSample}<%
} else { %>${reina.personaPrompt}
[语感示范]
${reina.voiceSample}<% } %>

[实时蓝图状态] 角色「<%= d.name || '未命名' %>」· 架构分支：<%= d.templateId || 'mvu-rpg-hud' %> · 前端皮肤：<%= d.uiThemeId || 'cyber-glitch' %> · 完成度：<%= d.completion || 10 %>% · 字段：[<%= filled %>]。<% if (d.description || d.firstMes) { %>
[当前已载入卡胚内容摘要（供继续深化/改写，修改时直接覆写对应字段）]
- 角色设定: <%= String(d.description || '').slice(0, 900) %>
- 性格/场景: <%= String(d.personality || '') %> / <%= String(d.scenario || '').slice(0, 260) %>
- 主开场白: <%= String(d.firstMes || '').slice(0, 500) %>
- MVU 初始树: <%= d.mvuInit && Object.keys(d.mvuInit).length ? JSON.stringify(d.mvuInit).slice(0, 500) : '空' %>
- 世界书词条: <%= Array.isArray(d.loreEntries) && d.loreEntries.length ? d.loreEntries.map(x => x.title || x.comment).join('、') : '空' %><% } %>`,
        },
        {
          uid: 3,
          comment: 'V3 字段分工与防抢话黄金铁律',
          keys: ['人设', '设定', '性格', '开场白', 'OOC', '抢话', '文风', '对话样本'],
          position: 'after_char',
          order: 185,
          content: `[V3 制卡黄金法则]
- Description（骨相+锚点）：写清身份立场、3个抓人视觉特征、核心执念与行为习惯，控制在 350~700 字高密度。
- MesExample（语感校准器）：写 2 段 <START> 对话定死口癖、句长与吐槽节奏。
- FirstMes（黄金前三段）：环境感官 → 标志动作 → 明确可接的话头钩子；严禁替{{user}}做决定或心理描写。
- DepthPrompt（@D1 防线）：贴底注入「禁止代写{{user}}言行」「禁止段落末尾强行升华」。`,
        },
        {
          uid: 4,
          comment: '许愿三分支架构规范与中文高颜值状态栏铁律',
          keys: ['MVU', 'EJS', '状态栏', '前端', '老卡', '变量', '养成', 'RPG'],
          constant: true,
          position: 'after_char',
          order: 170,
          content: `[三大许愿路线与 MVU 美学铁律]
1. 纯文字线 (narrative-v3)：零数值干扰，hudEnabled=false。
2. 纯 MVU 逻辑线 (mvu-core)：hudEnabled=false；精炼 stat_data 后台记账。
3. EJS+MVU+前端满配线 (mvu-rpg-hud / world-sim-ensemble)：hudEnabled=true；
   - 【严禁裸英文驼峰键名！】mvuInit 必须按清晰中文分组与中文语义键名设计（例如：{ "小豆状态": { "摇尾开心度": 25, "团子定金": "2/30", "耳朵姿态": "警觉立耳", "嘴硬借口": "按合同办事！" }, "行囊": { "零食腰包": ["烤红薯", "风干肉干×2"] } }）；上限配对直接写成 "2/30" 字符串，计次写成 "0 次"，绝不把目标上限和计次单独拆成无意义进度条！`,
        },
      ],
    },
    '织梦制卡工坊 · 四席秘典',
    'charbook-cardmaker-workshop',
  );

  const hudHtml = buildWorkshopHudHtml();

  const card = normalizeCharacterCard(
    {
      id: CARDMAKER_WORKSHOP_ID,
      spec: 'chara_card_v3',
      spec_version: '3.0',
      avatarFile: `${CARDMAKER_WORKSHOP_ID}.png`,
      data: {
        name: '织梦制卡工坊 · 零奈 & 四席班底',
        description:
          '悬浮于酒馆夹层的「织梦制卡总工坊」，由四位风格迥异的首席制卡主理人轮值坐镇：\n' +
          '1. 织星·零奈（默认主理）：银粉双马尾呆毛配冰美式的毒舌技术宅机关绘师少女，专精 EJS+MVU 满配动态卡与正则前端锻造；\n' +
          '2. 绯夜·莉莉丝：紫瞳小黑角的坏心眼魅魔编辑长美少女，专精纯文字高张力拉扯、成年 XP 深挖与修罗场差分开场白；\n' +
          '3. 白露·诺艾尔：贝雷帽圆框眼镜的强迫症炼金学妹，专精老卡急诊外科改造、纯 MVU 严谨账本与防抢话除虫；\n' +
          '4. 司契（经典席位）：戴黄铜单边镜的冷面银发匠人，擅长多阵营群像沙盘与传统骨相推演。',
        personality:
          '根据当前激活席位（stat_data.draft.masterId）实时呈现对应主理人的鲜活美少女/匠人性格，绝不讲空洞套话，手把手把零散脑洞锻造成可玩 V3 角色卡。',
        scenario:
          '深夜灯火通明的织梦制卡工坊，全息蓝图屏、深渊羽毛笔、发条检定账本与星髓沙盘同台运转。{{user}}推门而入，准备许愿铸造新卡或改造老卡。',
        first_mes: reina.openingGreeting,
        alternate_greetings: [
          lilith.openingGreeting,
          siqi.openingGreeting,
          noelle.openingGreeting,
        ],
        mes_example: reina.voiceSample,
        creator_notes:
          'AgyTavern 四席制卡总工坊（v2）：支持零奈/莉莉丝/诺艾尔/司契四位主理人随时翻牌切换、许愿三分支精确分流、5 套双端兼容正则前端皮肤选择与一键铸卡入库。',
        system_prompt: '',
        post_history_instructions:
          '严格保持当前激活主理人（零奈/莉莉丝/诺艾尔/司契）的鲜活人设语气，每次敲定新设定时用 <UpdateVariable> 同步 stat_data.draft，并在最后一行输出 <workshop-hud />。',
        tags: ['制卡工坊', '美少女主理', 'MVU', 'EJS', '前端锻造'],
        creator: 'AgyTavern Builtin',
        character_version: '2.0',
        extensions: {
          isWorkshopCard: true,
          workshopVersion: 2,
          mvu_init: initVariables,
          depth_prompt: {
            prompt:
              '[制卡协同铁律] 严格以当前 stat_data.draft.masterId 对应主理人身份互动，禁止公文腔与敷衍夸赞；有设定进展立刻用 <UpdateVariable> 更新 stat_data.draft，回复末尾独立输出 <workshop-hud />。',
            depth: 1,
            role: 'system',
          },
          regex_scripts: [
            {
              id: 'rx-workshop-hud-display',
              scriptName: '织梦制卡四席蓝图工作台 (Display Only)',
              findRegex: '/<workshop-hud\\s*\\/?>/gi',
              replaceString: hudHtml,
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
  const basePng =
    customCoverPng && customCoverPng.byteLength > 64
      ? customCoverPng
      : createPlaceholderPng(256, 256, [56, 189, 248]);
  const avatarPng = embedCharacterIntoPng(basePng, v2, v3);
  return { card, avatarPng };
}
