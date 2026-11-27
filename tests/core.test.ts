import { describe, expect, it } from 'vitest';
import {
  createPlaceholderPng,
  embedCharacterIntoPng,
  extractCharacterFromPng,
  readPngChunks,
} from '../src/core/cards/pngCodec.ts';
import {
  exportCardToV2AndV3,
  exportLorebookToSTJson,
  normalizeCharacterCard,
  normalizeLorebook,
  normalizeRegexScripts,
} from '../src/core/cards/cardNormalizer.ts';
import { createDefaultPersona } from '../src/core/cards/personaStore.ts';
import { evaluateLorebooks } from '../src/core/lorebook/lorebookEngine.ts';
import { expandMacros } from '../src/core/prompt/macroEngine.ts';
import {
  assemblePrompt,
  createDefaultPreset,
  importSillyTavernPreset,
} from '../src/core/prompt/promptAssembler.ts';
import {
  CatGodToolStreamUnpacker,
  compileCatGodTextFallback,
  compileCatGodToolRequest,
  getDefaultCatGodOracleState,
  parseCatGodPresetConfig,
} from '../src/core/prompt/catgodCompiler.ts';
import type { PromptPreset } from '../src/core/types.ts';
import { rewriteHostDomAccess } from '../src/core/regex/cardDomRewrite.ts';
import { instantiateCardFromTemplate } from '../src/core/cards/cardTemplates.ts';
import { applyRegexPipeline } from '../src/core/regex/regexEngine.ts';
import {
  activateNodePath,
  appendMessage,
  createChatFromCard,
  exportSillyTavernJsonl,
  forkBranchFromEdit,
  getActiveBranch,
  importSillyTavernJsonl,
  switchSwipe,
} from '../src/core/chat/chatTree.ts';

describe('PNG Codec & Card V2/V3 Round-trip', () => {
  it('encodes and decodes V2 chara and V3 ccv3 chunks with Unicode & embedded lorebook', () => {
    const rawCard = {
      spec: 'chara_card_v3',
      spec_version: '3.0',
      data: {
        name: '艾琳·星轨',
        description: '星象档案馆的守夜馆长，熟悉失落纪元的星图。',
        personality: '温和、冷静、略带神秘感',
        scenario: '深夜的观星塔图书室',
        first_mes: '“欢迎来到星轨馆，{{user}}。”',
        alternate_greetings: ['“今晚的星象有些躁动呢。”', '“别碰那本黑曜石星历！”'],
        mes_example: '<START>\n{{user}}: 这是什么？\n{{char}}: 星轨的残片。',
        creator_notes: '测试角色卡',
        system_prompt: '',
        post_history_instructions: '保持中文奇幻叙事风格。',
        tags: ['奇幻', 'RPG'],
        creator: 'AgyTavern',
        character_version: '1.2',
        character_book: {
          name: '星轨设定集',
          entries: [
            {
              id: 1,
              keys: ['黑曜石', '/星历/'],
              content: '黑曜石星历记录着三百年前的日蚀预言。',
              enabled: true,
              insertion_order: 120,
              position: 'before_char',
            },
          ],
        },
        extensions: {
          depth_prompt: {
            prompt: '记住艾琳随身带着黄铜星盘。',
            depth: 2,
            role: 'system',
          },
          regex_scripts: [
            {
              id: 'rx-1',
              scriptName: 'HUD Render',
              findRegex: '/<hud\\s+hp="(\\d+)"\\s*\\/>/g',
              replaceString: '<div class="hud">HP: $1</div>',
              placement: [2],
              markdownOnly: true,
              promptOnly: false,
            },
          ],
        },
      },
    };

    const normalized = normalizeCharacterCard(rawCard, { id: 'irene-test' });
    const { v2, v3 } = exportCardToV2AndV3(normalized);

    const basePng = createPlaceholderPng(64, 64, [110, 80, 220]);
    const embeddedPng = embedCharacterIntoPng(basePng, v2, v3);

    // Verify all PNG chunks pass CRC32 validation
    const chunks = readPngChunks(embeddedPng);
    expect(chunks.some((c) => c.type === 'tEXt')).toBe(true);
    expect(chunks[chunks.length - 1]?.type).toBe('IEND');

    const decoded = extractCharacterFromPng(embeddedPng);
    expect(decoded.format).toBe('ccv3');
    const reNormalized = normalizeCharacterCard(decoded.rawJson);
    expect(reNormalized.name).toBe('艾琳·星轨');
    expect(reNormalized.alternateGreetings).toEqual([
      '“今晚的星象有些躁动呢。”',
      '“别碰那本黑曜石星历！”',
    ]);
    expect(reNormalized.characterBook?.entries.length).toBe(1);
    expect(reNormalized.characterBook?.entries[0]?.content).toContain('日蚀预言');
    expect(reNormalized.depthPrompt.depth).toBe(2);
    expect(reNormalized.regexScripts[0]?.markdownOnly).toBe(true);
  });
});

describe('Lorebook Engine (Keywords, Secondary Logic, Recursion, Budget, @D)', () => {
  it('supports regex keys, NOT_ANY filter, 3-step recursion, cycle guard, budget cap, and @D bucketing', () => {
    const book = normalizeLorebook({
      name: '递归测试世界书',
      scan_depth: 4,
      token_budget: 200,
      max_recursion_steps: 4,
      entries: {
        '0': {
          uid: 0,
          key: ['常驻'],
          constant: true,
          order: 300,
          position: 0, // before_char
          content: '世界法则：以太潮汐每百年涨落一次。',
        },
        '1': {
          uid: 1,
          key: ['/星界门|Astral Gate/i'],
          keysecondary: ['禁忌'],
          selective: true,
          selectiveLogic: 2, // NOT_ANY
          order: 200,
          position: 1, // after_char
          content: '星界门通往高维回廊，由秘银锁钥封印。',
        },
        '2': {
          uid: 2,
          key: ['秘银锁钥'],
          order: 150,
          position: 4, // at_depth
          depth: 1,
          role: 0,
          content: '秘银锁钥共有三枚，其中一枚藏在旧钟楼。',
        },
        '3': {
          uid: 3,
          key: ['旧钟楼'],
          order: 140,
          position: 4,
          depth: 0,
          role: 0,
          content: '旧钟楼地下埋藏着初代星象师的日记，写有关于星界门的真相。',
        },
        '4': {
          uid: 4,
          key: ['旧钟楼'],
          excludeRecursion: true,
          order: 130,
          position: 0,
          content: '不应被递归触发的条目。',
        },
      },
    });

    const result = evaluateLorebooks({
      lorebooks: [book],
      messages: [{ role: 'user', content: '我想了解关于星界门的传闻。' }],
      turnCount: 1,
    });

    const titles = result.traces.map((t) => t.entryId || t.entryTitle);
    expect(result.before_char.length).toBe(1);
    expect(result.after_char.length).toBe(1);
    expect(result.at_depth.length).toBe(2);
    expect(result.traces.some((t) => t.recursionStep === 1 && t.matchedKey === '秘银锁钥')).toBe(
      true,
    );
    expect(result.traces.some((t) => t.recursionStep === 2 && t.matchedKey === '旧钟楼')).toBe(
      true,
    );
    expect(result.traces.some((t) => t.entryId === 'entry-4-4')).toBe(false);
    expect(result.totalTokens).toBeLessThanOrEqual(200);
    expect(titles.length).toBe(4);

    // Verify NOT_ANY blocks activation when forbidden secondary key is present
    const blocked = evaluateLorebooks({
      lorebooks: [book],
      messages: [{ role: 'user', content: '星界门是禁忌之地吗？' }],
      turnCount: 1,
    });
    expect(blocked.after_char.length).toBe(0);

    // Export back to ST format cleanly
    const exported = exportLorebookToSTJson(book);
    expect(Object.keys(exported.entries as Record<string, unknown>).length).toBe(5);
  });
});

describe('Macro Engine & Prompt Assembler', () => {
  it('expands macros, mutates variables, slices history within token budget, and splices @D injections', () => {
    const macroOut = expandMacros(
      '{{// ignored comment}}{{char}}对{{user}}微笑{{setvar::hp::80}}{{addvar::hp::15}}，当前HP={{getvar::hp}}，骰子={{roll:2d6+2}}。',
      {
        charName: '艾琳',
        userName: '旅人',
        rng: () => 0.5, // d6 -> 4 each => 4+4+2=10
      },
    );
    expect(macroOut.text).toBe('艾琳对旅人微笑，当前HP=95，骰子=10。');
    expect(macroOut.chatVariables.hp).toBe('95');

    const legacyMacroOut = expandMacros('{"name": "<user>", "partner": "<char>", "b": "<BOT>"}', {
      charName: '烈欣',
      userName: '旅人',
    });
    expect(legacyMacroOut.text).toBe('{"name": "旅人", "partner": "烈欣", "b": "烈欣"}');

    const card = normalizeCharacterCard({
      name: '艾琳',
      description: '守夜馆长。',
      personality: '冷静温和。',
      scenario: '星轨馆。',
      first_mes: '你好。',
      extensions: {
        depth_prompt: {
          prompt: '[角色深度提醒：注意{{getvar::mood}}状态]',
          depth: 1,
          role: 'system',
        },
      },
    });
    const persona = createDefaultPersona();
    const preset = createDefaultPreset();
    preset.authorNote = {
      enabled: true,
      content: '[Author Note: 氛围转向悬疑]',
      depth: 0,
      role: 'system',
      interval: 1,
    };
    preset.params.maxContextTokens = 4096;
    preset.params.maxResponseTokens = 512;

    const preview = assemblePrompt({
      card,
      persona,
      preset,
      lorebooks: [],
      history: [
        { role: 'assistant', content: '第一句开场。' },
        { role: 'user', content: '第二句提问。' },
        { role: 'assistant', content: '第三句回答。' },
      ],
      regexScripts: [],
      chatVariables: { mood: '警觉' },
      globalVariables: {},
    });

    const contents = preview.messages.map((m) => m.content);
    // Depth 1 must appear right before the last message ('第三句回答。')
    const lastIdx = contents.indexOf('第三句回答。');
    const depth1Idx = contents.findIndex((c) => c.includes('注意警觉状态'));
    const depth0Idx = contents.findIndex((c) => c.includes('氛围转向悬疑'));
    expect(depth1Idx).toBe(lastIdx - 1);
    expect(depth0Idx).toBe(lastIdx + 1);
    expect(preview.totalTokens).toBeLessThan(4096);
  });
});

describe('Chat DAG Tree, Swipes, Forking & ST JSONL', () => {
  it('handles alternate greetings, swipes, fork-on-edit variable rollback, and JSONL round-trip', () => {
    const card = normalizeCharacterCard({
      name: '艾琳',
      first_mes: '开场白A {{setvar::affinity::10}}',
      alternate_greetings: ['开场白B {{setvar::affinity::25}}'],
    });
    let chat = createChatFromCard(card, 'persona-default', '旅人');

    let branch = getActiveBranch(chat);
    expect(branch.length).toBe(1);
    expect(branch[0]?.swipeTotal).toBe(2);
    expect(branch[0]?.node.content).toBe('开场白A ');
    expect(branch[0]?.node.variablesSnapshot.affinity).toBe('10');

    // Switch greeting swipe to B
    chat = switchSwipe(chat, branch[0].node.id, 'next');
    branch = getActiveBranch(chat);
    expect(branch[0]?.node.content).toBe('开场白B ');
    expect(branch[0]?.node.variablesSnapshot.affinity).toBe('25');

    // Append user & 2 assistant swipes
    const u1 = appendMessage(chat, branch[0].node.id, {
      role: 'user',
      name: '旅人',
      content: '你好！',
      variablesSnapshot: { affinity: '25' },
    });
    chat = u1.session;

    const a1 = appendMessage(chat, u1.node.id, {
      role: 'assistant',
      name: '艾琳',
      content: '回复1',
      variablesSnapshot: { affinity: '30' },
    });
    chat = a1.session;

    const a2 = appendMessage(chat, u1.node.id, {
      role: 'assistant',
      name: '艾琳',
      content: '回复2',
      variablesSnapshot: { affinity: '45' },
    });
    chat = a2.session;

    branch = getActiveBranch(chat);
    expect(branch[2]?.swipeIndex).toBe(1);
    expect(branch[2]?.swipeTotal).toBe(2);
    expect(branch[2]?.node.content).toBe('回复2');

    // Fork from editing user turn and ensure old branch stays intact
    const forked = forkBranchFromEdit(chat, u1.node.id, '改写后的提问');
    chat = forked.session;
    branch = getActiveBranch(chat);
    expect(branch.length).toBe(2);
    expect(branch[1]?.node.content).toBe('改写后的提问');
    expect(branch[1]?.node.variablesSnapshot.affinity).toBe('25');

    // Activate back to old leaf a2 -> variables restored to 45!
    chat = activateNodePath(chat, a2.node.id);
    branch = getActiveBranch(chat);
    expect(branch.length).toBe(3);
    expect(branch[2]?.node.content).toBe('回复2');
    expect(branch[2]?.node.variablesSnapshot.affinity).toBe('45');

    // JSONL export & re-import
    const jsonl = exportSillyTavernJsonl(chat, '艾琳', '旅人');
    const reimported = importSillyTavernJsonl(jsonl, card.id, 'persona-default');
    const reBranch = getActiveBranch(reimported);
    expect(reBranch.length).toBe(3);
    expect(reBranch[2]?.swipeTotal).toBe(2);
    expect(reBranch[2]?.node.content).toBe('回复2');
  });
});

describe('Regex Pipeline (Prompt-only vs Display-only)', () => {
  it('strips <thinking> only for prompt context while keeping display HTML rendering isolated', () => {
    const scripts = normalizeRegexScripts([
      {
        id: 'strip-cot',
        scriptName: 'Strip Old Thinking in Prompt',
        findRegex: '/<thinking>[\\s\\S]*?<\\/thinking>\\s*/g',
        replaceString: '',
        placement: [2],
        markdownOnly: false,
        promptOnly: true,
        minDepth: 1,
        maxDepth: null,
      },
      {
        id: 'render-hud',
        scriptName: 'Render HUD Display',
        findRegex: '/<status hp="(\\d+)"\\s*\\/>/g',
        replaceString: '<tavern-card><div data-hp="$1">HP $1</div></tavern-card>',
        placement: [2],
        markdownOnly: true,
        promptOnly: false,
      },
    ]);

    const rawMsg = '<thinking>内部推演</thinking>艾琳轻轻点头。<status hp="92" />';

    // Depth 0 prompt keeps <thinking>, depth 1 strips it, display keeps raw untouched & transforms <status>
    const promptDepth0 = applyRegexPipeline(rawMsg, { phase: 'prompt', depth: 0, scripts });
    const promptDepth1 = applyRegexPipeline(rawMsg, { phase: 'prompt', depth: 1, scripts });
    const displayText = applyRegexPipeline(rawMsg, { phase: 'display', depth: 0, scripts });

    expect(promptDepth0).toContain('内部推演');
    expect(promptDepth0).not.toContain('<tavern-card>');
    expect(promptDepth1).not.toContain('内部推演');
    expect(promptDepth1).toContain('<status hp="92" />');
    expect(displayText).toContain('<tavern-card><div data-hp="92">HP 92</div></tavern-card>');
  });

  it('supports dual-ephemeral regex scripts (markdownOnly && promptOnly) in both prompt and display phases', () => {
    const dual = normalizeRegexScripts([
      {
        id: 'dual-trim',
        scriptName: 'Dual Ephemeral Trim',
        findRegex: '/<stray_think>[\\s\\S]*?<\\/stray_think>/g',
        replaceString: '',
        placement: [2],
        markdownOnly: true,
        promptOnly: true,
      },
    ]);
    const text = '<stray_think>noise</stray_think>正文内容';
    expect(applyRegexPipeline(text, { phase: 'prompt', depth: 0, scripts: dual })).toBe('正文内容');
    expect(applyRegexPipeline(text, { phase: 'display', depth: 0, scripts: dual })).toBe('正文内容');
    // Must not execute in permanent storage save phase
    expect(applyRegexPipeline(text, { phase: 'ai_output', depth: 0, scripts: dual })).toBe(text);
  });
});

describe('CatGod 3.7 Full / SPreset Native Compatibility', () => {
  it('imports character_id 100001 prompt_order, regex_scripts, parses menus/steps, and expands lastUserMessage', () => {
    const imported = importSillyTavernPreset({
      name: 'Test CatGod Import',
      temperature: 1.09,
      top_p: 0.98,
      prompts: [
        { identifier: 'main', name: 'Main', role: 'system', content: 'Hello {{lastUserMessage}}' },
        { identifier: 'extra', name: 'Extra', role: 'system', content: '<run_tool_replacement>' },
      ],
      prompt_order: [
        { character_id: 100000, order: [{ identifier: 'main', enabled: true }] },
        {
          character_id: 100001,
          order: [
            { identifier: 'main', enabled: true },
            { identifier: 'extra', enabled: true },
          ],
        },
      ],
      extensions: {
        regex_scripts: [
          {
            id: 'r1',
            scriptName: 'R1',
            findRegex: '/foo/g',
            replaceString: 'bar',
            placement: [2],
            markdownOnly: true,
            promptOnly: false,
          },
        ],
      },
    });
    expect(imported.blocks.length).toBe(2);
    expect(imported.regexScripts?.length).toBe(1);
    expect(imported.spreset?.enabled).toBe(true);
    expect(imported.spreset?.toolCalling).toBe(true);

    const basePreset = createDefaultPreset();
    const syntheticSpreset: PromptPreset = {
      id: 'preset-synthetic-spreset',
      name: 'Synthetic SPreset Fixture',
      blocks: [
        {
          id: 'sp-init',
          name: 'Init',
          kind: 'custom',
          role: 'system',
          enabled: true,
          content: '{{trim}}<run_tool_replacement><<<|catgodml|enableMenu>>>',
        },
        {
          id: 'sp-menu',
          name: 'Menu',
          kind: 'custom',
          role: 'system',
          enabled: true,
          content: '<<<|catgodml|menu:叙事开关:防抢话>>>不要代写{{user}}言行。',
        },
        {
          id: 'sp-radio',
          name: 'Radio',
          kind: 'custom',
          role: 'system',
          enabled: true,
          content: '<<<|catgodml|radio:文风:清爽叙事>>>保持细腻克制。',
        },
        {
          id: 'sp-think',
          name: 'Think',
          kind: 'custom',
          role: 'system',
          enabled: true,
          content:
            '<<<|catgodml|registerThinkingStep:10:场景校对:核对时间与位置>>>\n<<<|catgodml|registerThinkingStep:20:角色动机:保持人设一致>>>',
        },
        {
          id: 'sp-last',
          name: 'LastMsg',
          kind: 'custom',
          role: 'system',
          enabled: true,
          content: 'setLastMessage:{{lastUserMessage}}',
        },
      ],
      authorNote: basePreset.authorNote,
      params: basePreset.params,
      regexScripts: [
        {
          id: 'rx-syn-1',
          scriptName: 'Synthetic Display',
          findRegex: '/<game>([\\s\\S]*?)<\\/game>/gi',
          replaceString: '$1',
          trimStrings: [],
          placement: ['ai_output'],
          disabled: false,
          markdownOnly: true,
          promptOnly: false,
          runOnEdit: true,
          minDepth: null,
          maxDepth: null,
        },
      ],
      spreset: { enabled: true, toolCalling: true },
      updatedAt: Date.now(),
    };
    expect(syntheticSpreset.blocks.length).toBe(5);
    expect(syntheticSpreset.regexScripts?.length).toBe(1);
    expect(syntheticSpreset.spreset?.enabled).toBe(true);

    const parsed = parseCatGodPresetConfig(syntheticSpreset);
    expect(parsed.enableMenu).toBe(true);
    expect(parsed.hasToolReplacement).toBe(true);
    expect(parsed.groups.length).toBe(2);
    expect(parsed.numberedThinkingSteps.length).toBe(2);
    expect(parsed.numberedThinkingSteps[0].startsWith('① ')).toBe(true);
    expect(parsed.numberedThinkingSteps[1].startsWith('② ')).toBe(true);

    const card = normalizeCharacterCard({ name: '艾琳', first_mes: '开场白' });
    const persona = createDefaultPersona();
    const preview = assemblePrompt({
      card,
      persona,
      preset: syntheticSpreset,
      lorebooks: [],
      history: [
        { role: 'assistant', content: '开场白' },
        { role: 'user', content: '我推开门走进大厅' },
      ],
      regexScripts: syntheticSpreset.regexScripts || [],
      chatVariables: {},
      globalVariables: {},
    });
    expect(
      preview.messages.some((m) => m.content.includes('setLastMessage:我推开门走进大厅')),
    ).toBe(true);

    // Stage-1 tool compilation (Theater + DeepThink + Director Note)
    const oracle = {
      ...getDefaultCatGodOracleState(),
      deepThink: true,
      noteText: '多描写夜晚雨声与星盘细节',
    };
    const compiled = compileCatGodToolRequest({
      preview,
      preset: syntheticSpreset,
      history: [],
      oracleState: oracle,
    });
    expect(compiled.tools.map((t) => t.function.name)).toContain('soliumbra_reply');
    expect(compiled.tools.map((t) => t.function.name)).toContain('context');
    expect(compiled.toolChoice).toEqual({ mode: 'required', functionName: 'soliumbra_reply' });
    const lastTool = compiled.messages[compiled.messages.length - 1];
    const syncJson = JSON.parse(lastTool.content || '{}') as {
      mode: string;
      director_note?: string;
      deep_think_required_steps?: string[];
      user_input?: string;
    };
    expect(syncJson.mode).toBe('theater');
    expect(syncJson.director_note).toBe('多描写夜晚雨声与星盘细节');
    expect(syncJson.deep_think_required_steps?.length).toBe(2);
    expect(syncJson.user_input).toBe('我推开门走进大厅');

    // AGY Host Bridge text-mode fallback strips catgodml directives cleanly
    const textMsgs = compileCatGodTextFallback(preview.messages, syntheticSpreset, oracle);
    const joined = textMsgs.map((m) => m.content).join('\n');
    expect(joined).not.toContain('<<<|catgodml|');
    expect(joined).not.toContain('<run_tool_replacement>');
    expect(joined).toContain('多描写夜晚雨声与星盘细节');
    expect(joined).toContain('① ');
  });

  it('streams and unpacks partial soliumbra_reply tool call JSON into tagged theater output', () => {
    const unpacker = new CatGodToolStreamUnpacker({ isChatMode: false });
    const chunks = [
      '{"think_nya":"喵~先构思',
      '一下雨夜场景。","game_content":"窗外细雨绵绵。\\n她轻声开口。',
      '","options":"1. 走近壁炉\\n2. 查看星盘"}',
    ];
    let streamed = '';
    for (const c of chunks) {
      streamed += unpacker.pushArgsDelta(0, 'soliumbra_reply', c);
    }
    const fin = unpacker.finalize();
    streamed += fin.unsentTail;
    expect(fin.fullText).toContain('<think_nya>\n喵~先构思一下雨夜场景。\n</think_nya><!--</think>-->');
    expect(fin.fullText).toContain('<game>\n窗外细雨绵绵。\n她轻声开口。\n</game>');
    expect(fin.fullText).toContain('<options>\n1. 走近壁炉\n2. 查看星盘\n</options>');
    expect(streamed).toBe(fin.fullText);
  });

  it('rewrites localStorage/parent DOM accesses into safe iframe shims with valid JS syntax', () => {
    const sample = `<script>
      const t = localStorage.getItem('theme');
      localStorage.setItem('theme', 'theme-night');
      const st = window.top?.SillyTavern || window.parent?.SillyTavern;
      const box = window.parent?.document?.getElementById('send_textarea');
      window.parent.postMessage({ type: 'resizeIframe', height: 200 }, '*');
    </script>`;
    const rewritten = rewriteHostDomAccess(sample);
    expect(rewritten).toContain("window.__ST_LOCAL_STORAGE__.getItem('theme')");
    expect(rewritten).toContain("window.__ST_LOCAL_STORAGE__.setItem('theme', 'theme-night')");
    expect(rewritten).toContain('window.__ST_HOST__.SillyTavern');
    expect(rewritten).toContain("window.__ST_HOST__.document?.getElementById('send_textarea')");
    expect(rewritten).toContain("window.parent.postMessage({ type: 'resizeIframe'");
    const scriptBody = /<script>([\s\S]*?)<\/script>/.exec(rewritten)![1];
    expect(() => new Function(scriptBody)).not.toThrow();

    // Also validate all embedded scripts in built-in template regexes compile cleanly after rewrite
    for (const tplId of ['mvu-rpg-hud', 'world-sim-ensemble'] as const) {
      const tplCard = instantiateCardFromTemplate(tplId, { name: 'SyntaxTest' });
      for (const rx of tplCard.regexScripts) {
        const rep = rewriteHostDomAccess(rx.replaceString).replace(/\$1/g, '{}');
        const matches = [...rep.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
        for (const m of matches) {
          expect(() => new Function(m[1])).not.toThrow();
        }
      }
    }
  });
});
