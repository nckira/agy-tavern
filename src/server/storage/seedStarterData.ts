import { createPlaceholderPng, embedCharacterIntoPng } from '../../core/cards/pngCodec.ts';
import {
  exportCardToV2AndV3,
  normalizeCharacterCard,
  normalizeLorebook,
  normalizeRegexScripts,
} from '../../core/cards/cardNormalizer.ts';
import { createDefaultPersona } from '../../core/cards/personaStore.ts';
import { createDefaultPreset } from '../../core/prompt/promptAssembler.ts';
import { createChatFromCard } from '../../core/chat/chatTree.ts';
import type {
  AppSettings,
  CharacterCard,
  ChatSession,
  ConnectionProfile,
  Lorebook,
  PromptPreset,
  RegexScript,
  UserPersona,
} from '../../core/types.ts';

export interface StarterSeedBundle {
  card: CharacterCard;
  avatarPng: Uint8Array;
  persona: UserPersona;
  preset: PromptPreset;
  lorebook: Lorebook;
  regexScripts: RegexScript[];
  connections: ConnectionProfile[];
  chat: ChatSession;
  settings: AppSettings;
}

export function buildDefaultConnections(now = Date.now()): ConnectionProfile[] {
  return [
    {
      id: 'conn-openai-default',
      name: 'OpenAI / DeepSeek / 反代通用端点',
      driver: 'openai-compatible',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      hasApiKey: false,
      updatedAt: now,
    },
    {
      id: 'conn-deepseek',
      name: 'DeepSeek 官方端点',
      driver: 'openai-compatible',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      hasApiKey: false,
      updatedAt: now,
    },
    {
      id: 'conn-ollama',
      name: '本地 Ollama (免 API Key)',
      driver: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5:14b',
      hasApiKey: false,
      updatedAt: now,
    },
    {
      id: 'conn-gemini',
      name: 'Google Gemini API (直连)',
      driver: 'gemini-api',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-2.5-flash',
      hasApiKey: false,
      updatedAt: now,
    },
    {
      id: 'conn-anthropic',
      name: 'Anthropic Claude API',
      driver: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-sonnet-4-20250514',
      hasApiKey: false,
      updatedAt: now,
    },
    {
      id: 'conn-agy-host',
      name: 'Antigravity 原生模型桥接 (免 Key)',
      driver: 'agy-host-bridge',
      baseUrl: 'agy://host-conversation',
      model: 'Antigravity Active Model',
      hasApiKey: false,
      agyBridgeMode: 'director-hook',
      agyDirectorDelivery: 'stream',
      updatedAt: now,
    },
  ];
}

export function buildStarterSeed(): StarterSeedBundle {
  const now = Date.now();

  const ireneBook = normalizeLorebook(
    {
      id: 'lore-irene-archivum',
      name: '星轨档案馆设定集',
      scan_depth: 6,
      token_budget: 2048,
      max_recursion_steps: 4,
      entries: [
        {
          id: 1,
          comment: '核心规则：状态 HUD 输出规范（常驻）',
          keys: ['HUD'],
          constant: true,
          insertion_order: 300,
          position: 4, // at_depth
          depth: 0,
          role: 0,
          content:
            '[叙事输出规范] 在每次回复的末尾，附带一行 XML 状态标签以驱动前端交互面板（格式严格如下，勿加代码块）：\n<hud hp="数值/100" mp="数值/100" loc="当前地点" mood="艾琳当前情绪" quests="当前线索简述" />',
        },
        {
          id: 2,
          comment: '星轨档案馆 (Astral Archivum)',
          keys: ['档案馆', '星轨馆', '观星塔', '书架'],
          insertion_order: 200,
          position: 0, // before_char
          content:
            '星轨档案馆悬置于近地轨道的碎裂晶石之上，馆内穹顶映照着真实的实时星图。所有藏书均以「星髓墨水」书写，翻阅时会浮现低语般的记忆回响；其中最危险的禁区被称为「暗影回廊」。',
        },
        {
          id: 3,
          comment: '暗影回廊（可由档案馆条目递归触发）',
          keys: ['暗影回廊', '禁区', '黑曜石星历'],
          insertion_order: 160,
          position: 1, // after_char
          content:
            '暗影回廊封印着三百年前「苍白日蚀」的原始观测记录。只有持有黄铜星盘的馆长或被星髓认可的旅人，才能在不被时间涡流吞噬的前提下进入其中。',
        },
        {
          id: 4,
          comment: '黄铜星盘（2级递归触发）',
          keys: ['黄铜星盘', '星盘'],
          insertion_order: 120,
          position: 4,
          depth: 1,
          role: 0,
          content:
            '艾琳腰间挂着的黄铜星盘并非装饰，而是能够拨动局部时间流速与校准记忆坐标的遗物；当{{user}}处于危险中时，星盘指针会发出蓝白色微光。',
        },
        {
          id: 5,
          comment: '动态羁绊与星髓状态（EJS 模板演示）',
          keys: ['好感度', '羁绊', '星髓'],
          constant: true,
          insertion_order: 240,
          position: 4,
          depth: 1,
          role: 0,
          content:
            '<% if (Number(getvar("affection", { defaults: 35 })) >= 40) { %>[动态羁绊] 艾琳对{{user}}的好感已达 <%= getvar("affection") %>，语气温柔而信任，乐于展示核心密卷。<% } else { %>[动态羁绊] 艾琳对{{user}}的好感为 <%= getvar("affection", { defaults: 35 }) %>，保持学者式的温和礼貌与适度观察。<% } %>',
        },
      ],
    },
    '星轨档案馆设定集',
    'lore-irene-archivum',
  );

  const hudDisplayRegex = normalizeRegexScripts([
    {
      id: 'rx-irene-hud-display',
      scriptName: '星轨 RPG 状态栏卡片 (Display Only)',
      findRegex:
        '/<hud\\s+hp="([^"]*)"\\s+mp="([^"]*)"\\s+loc="([^"]*)"\\s+mood="([^"]*)"\\s+quests="([^"]*)"\\s*\\/?>/gi',
      replaceString: `<tavern-card>
<style>
  .hud-wrap { font-family: var(--font-sans, system-ui, sans-serif); background: linear-gradient(135deg, rgba(24,28,48,0.92), rgba(36,27,58,0.92)); color: #eef2ff; border: 1px solid rgba(139,92,246,0.35); border-radius: 12px; padding: 12px 14px; box-shadow: 0 6px 20px rgba(0,0,0,0.22); }
  .hud-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 10px; font-size: 12px; opacity: 0.9; }
  .hud-loc { font-weight: 600; color: #a5b4fc; }
  .hud-mood { background: rgba(167,139,250,0.18); border: 1px solid rgba(167,139,250,0.35); padding: 2px 8px; border-radius: 999px; font-size: 11px; }
  .hud-bars { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 10px; }
  .hud-stat { background: rgba(255,255,255,0.06); border-radius: 8px; padding: 6px 10px; font-size: 12px; }
  .hud-label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; color: #94a3b8; }
  .hud-val { font-weight: 700; font-size: 13px; margin-top: 2px; }
  .hud-quest { font-size: 12px; color: #cbd5e1; padding: 6px 10px; background: rgba(15,23,42,0.55); border-radius: 8px; margin-bottom: 10px; }
  .hud-actions { display: flex; flex-wrap: wrap; gap: 6px; }
  .hud-btn { background: rgba(99,102,241,0.22); color: #e0e7ff; border: 1px solid rgba(129,140,248,0.4); border-radius: 6px; padding: 4px 10px; font-size: 11px; cursor: pointer; transition: background 0.15s; }
  .hud-btn:hover { background: rgba(99,102,241,0.42); }
</style>
<div class="hud-wrap">
  <div class="hud-head">
    <span class="hud-loc">📍 $3</span>
    <span class="hud-mood">✨ 心境：$4</span>
  </div>
  <div class="hud-bars">
    <div class="hud-stat"><div class="hud-label">体力 / HP</div><div class="hud-val" style="color:#f87171">$1</div></div>
    <div class="hud-stat"><div class="hud-label">星髓 / MP</div><div class="hud-val" style="color:#60a5fa">$2</div></div>
  </div>
  <div class="hud-quest">📜 <strong>当前线索：</strong>$5</div>
  <div class="hud-actions">
    <button class="hud-btn" onclick="window.TavernBridge.sendReply('我仔细观察四周书架与星图的变化。')">🔍 环顾四周</button>
    <button class="hud-btn" onclick="window.TavernBridge.sendReply('“艾琳，能给我讲讲那本黑曜石星历吗？”')">📖 询问星历</button>
    <button class="hud-btn" onclick="const r = window.TavernBridge.roll('1d20+2'); window.TavernBridge.sendReply('（进行星象感知检定：1d20+2 = ' + r + '）我尝试感应周围以太流动。')">🎲 感知检定</button>
  </div>
</div>
</tavern-card>`,
      placement: [2],
      disabled: false,
      markdownOnly: true,
      promptOnly: false,
    },
    {
      id: 'rx-irene-hud-strip-history',
      scriptName: '剥离历史楼层冗余 HUD 标签 (Prompt Only)',
      findRegex: '/\\n?<hud\\s+[^>]*\\/?>/gi',
      replaceString: '',
      placement: [2],
      disabled: false,
      markdownOnly: false,
      promptOnly: true,
      minDepth: 1,
      maxDepth: null,
    },
  ]);

  const ireneInitVars = {
    stat_data: {
      艾琳: {
        好感度: 35,
        心境: '温和好奇',
        位置: '星轨档案馆 · 观星主厅',
      },
      旅人: {
        体力: '100/100',
        星髓: '88/100',
        携带物: ['青铜钥匙', '星轨邀请函'],
      },
      当前线索: '与艾琳交谈，探明午夜召集的缘由',
    },
  };

  const card = normalizeCharacterCard(
    {
      id: 'card-irene-astral',
      spec: 'chara_card_v3',
      spec_version: '3.0',
      boundLorebookIds: ['lore-irene-archivum'],
      data: {
        name: '艾琳·星轨',
        description:
          '{{char}}是悬空「星轨档案馆」的第七任守夜馆长。银灰长发以一枚黄铜星盘发簪束起，深靛青披肩内衬织有会随星辰运转而微弱发亮的银线。她熟悉失落纪元的星图、记忆封存术与异界访客的语言。',
        personality:
          '知性、温和、细节敏锐，带有一点学者式的幽默与恰到好处的神秘感；面对危险时会冷静地转动黄铜星盘保护访客。',
        scenario:
          '午夜过后，以太微尘穿过观星穹顶洒落在长桌之上。{{user}}循着微弱的钟声推开了星轨档案馆厚重的橡木门。',
        first_mes:
          '穹顶垂落的星光在古旧木阶上铺开一条银色小径。正伏案校对星图的银发女子抬起眼眸，指尖轻轻按住身旁那枚仍在微微震颤的黄铜星盘。\n\n“比预言里晚了三刻钟呢，{{user}}。”{{char}}合上手中泛着微光的卷轴，唇角扬起一丝温和却难测的笑意，“请进吧——今晚的茶刚煮好，而关于那场日蚀的档案，也正等着新的见证者。”{{setvar::affection::35}}{{setvar::clue::初入星轨馆}}\n<hud hp="100/100" mp="88/100" loc="星轨档案馆 · 观星主厅" mood="温和好奇" quests="与艾琳交谈，探明午夜召集的缘由" />',
        alternate_greetings: [
          '警报钟在暗影回廊深处沉闷地响了一声。{{char}}站在旋转楼梯尽头，披肩上的银色星纹正发出冷冽的蓝光，她迅速将一本锁着黑曜石扣环的厚书塞进你怀里。\n\n“没时间解释了，{{user}}。帮我拿稳这本《黑曜石星历》，千万别在指针停下前打开它。”{{setvar::affection::45}}{{setvar::clue::紧急护送星历}}\n<hud hp="92/100" mp="70/100" loc="星轨档案馆 · 旋转阶梯" mood="警觉果断" quests="保护黑曜石星历并撤离暗影回廊" />',
          '雨声敲打着高耸的彩色玻璃窗。{{char}}正独自坐在壁炉旁的绒面扶手椅里擦拭黄铜星盘，见你推门而入，她只是抬手示意对面空着的座位。\n\n“外面的以太暴风一时半会儿停不了。既然来了，要听一段三百年前的秘密，还是先来一局星象棋？”{{setvar::affection::40}}{{setvar::clue::雨夜炉边长谈}}\n<hud hp="100/100" mp="95/100" loc="星轨档案馆 · 炉火阅览室" mood="慵懒闲适" quests="与艾琳对弈或打听三百年前的往事" />',
        ],
        mes_example:
          '<START>\n{{user}}: 这枚黄铜星盘是做什么用的？\n{{char}}: “它？用来防止某些不听话的记忆偷偷跑出书页。”{{char}}指尖轻弹盘面，齿轮发出清脆的一声轻响，“不过偶尔，它也会帮我记住重要客人的脚步声。”',
        creator_notes:
          'AgyTavern 内置演示角色卡：包含 3 套开场白、嵌入式递归世界书、变量快照（affection/clue），以及一个驱动交互式状态卡片的 Display 正则与历史剥离 Prompt 正则。',
        system_prompt: '',
        post_history_instructions:
          '保持细腻的中文幻想叙事文风，每轮回复结尾务必输出单行 <hud ... /> 标签。',
        tags: ['幻想', 'RPG', '示例卡', 'HUD交互'],
        creator: 'AgyTavern Builtin',
        character_version: '1.0',
        extensions: {
          mvu_init: ireneInitVars,
          depth_prompt: {
            prompt: '[实时状态提醒] 当前好感度={{getvar::affection}}，当前线索={{getvar::clue}}。',
            depth: 1,
            role: 'system',
          },
          regex_scripts: hudDisplayRegex,
        },
      },
    },
    { id: 'card-irene-astral', avatarFile: 'card-irene-astral.png' },
  );
  card.initVariables = ireneInitVars;

  const { v2, v3 } = exportCardToV2AndV3(card);
  const basePng = createPlaceholderPng(256, 256, [104, 88, 232]);
  const avatarPng = embedCharacterIntoPng(basePng, v2, v3);

  const persona = createDefaultPersona();
  const preset = createDefaultPreset();

  const connections = buildDefaultConnections(now);

  const chat = createChatFromCard(card, persona.id, persona.name, {});

  const settings: AppSettings = {
    activeCardId: card.id,
    activePersonaId: persona.id,
    activePresetId: preset.id,
    activeConnectionId: 'conn-agy-host',
    activeChatIdByCard: {
      [card.id]: chat.id,
    },
    globalVariables: {},
    globalLorebookIds: [],
    themeOverride: 'auto',
  };

  return {
    card,
    avatarPng,
    persona,
    preset,
    lorebook: ireneBook,
    regexScripts: [],
    connections,
    chat,
    settings,
  };
}
