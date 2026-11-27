import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compressHistoryWithMemory,
  extractMemorySummary,
  normalizeMemoryPluginConfig,
} from '../src/core/memory/memoryEngine.ts';
import {
  extractHelperScriptsFromExtensions,
  extractInitVarFromLorebooks,
} from '../src/core/mvu/mvuEngine.ts';
import {
  assemblePrompt,
  compareInChatDepthBlocks,
  importSillyTavernPreset,
} from '../src/core/prompt/promptAssembler.ts';
import {
  buildProseBeautifierSrcDoc,
  buildSandboxedSrcDoc,
  isProseBeautifierScript,
} from '../src/core/regex/cardDomRewrite.ts';
import type { CharacterCard, ChatNode, Lorebook, UserPersona } from '../src/core/types.ts';
import { TavernService } from '../src/server/tavernService.ts';

describe('Community ST Compatibility Upgrades', () => {
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'agy-tavern-compat-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('sorts in-chat depth blocks by official ST depth desc -> user/assistant/system -> order asc -> seq asc', () => {
    const items = [
      { depth: 0, role: 'system' as const, order: 10, seq: 0, content: 'sys-10', source: 's1' },
      { depth: 0, role: 'assistant' as const, order: 50, seq: 1, content: 'asst-50', source: 'a1' },
      { depth: 0, role: 'user' as const, order: 99, seq: 2, content: 'user-99', source: 'u1' },
      { depth: 0, role: 'system' as const, order: 5, seq: 3, content: 'sys-5', source: 's2' },
      { depth: 2, role: 'system' as const, order: 1, seq: 4, content: 'd2-sys', source: 's3' },
    ];
    const sorted = items.slice().sort(compareInChatDepthBlocks);
    expect(sorted.map((x) => x.content)).toEqual([
      'd2-sys',
      'user-99',
      'asst-50',
      'sys-5',
      'sys-10',
    ]);
  });

  it('preserves preset injection_position/depth/order, disables unreferenced prompts, and merges @D blocks cleanly', () => {
    const preset = importSillyTavernPreset({
      name: 'Depth Test Preset',
      prompts: [
        { identifier: 'main', name: 'Main', role: 'system', content: 'MAIN', enabled: true },
        { identifier: 'chatHistory', name: 'Chat History', marker: true },
        {
          identifier: 'inchat_sys',
          name: 'D0 Sys',
          role: 'system',
          content: 'D0-SYS',
          injection_position: 1,
          injection_depth: 0,
          injection_order: 10,
        },
        {
          identifier: 'inchat_user',
          name: 'D0 User',
          role: 'user',
          content: 'D0-USER',
          injection_position: 1,
          injection_depth: 0,
          injection_order: 99,
        },
        {
          identifier: 'unreferenced',
          name: 'Unreferenced',
          role: 'system',
          content: 'SHOULD_STAY_DISABLED',
          enabled: true,
        },
      ],
      prompt_order: [
        {
          character_id: 100001,
          order: [
            { identifier: 'main', enabled: true },
            { identifier: 'chatHistory', enabled: true },
            { identifier: 'inchat_sys', enabled: true },
            { identifier: 'inchat_user', enabled: true },
          ],
        },
      ],
    });

    const unref = preset.blocks.find((b) => b.id === 'unreferenced');
    expect(unref?.enabled).toBe(false);

    const card: CharacterCard = {
      id: 'card-1',
      name: 'Alice',
      description: 'Desc',
      personality: '',
      scenario: '',
      firstMes: 'Hi',
      alternateGreetings: [],
      mesExample: '',
      creatorNotes: '',
      systemPrompt: '',
      postHistoryInstructions: '',
      tags: [],
      creator: '',
      characterVersion: '1.0',
      specVersion: 'v3',
      boundLorebookIds: [],
      depthPrompt: { prompt: '', depth: 4, role: 'system' },
      regexScripts: [],
      createdAt: 0,
      updatedAt: 0,
    };
    const persona: UserPersona = {
      id: 'p-1',
      name: 'Bob',
      description: '',
      position: 'before_char',
      depth: 0,
      role: 'user',
      updatedAt: 0,
    };
    const lorebook: Lorebook = {
      id: 'lb-1',
      name: 'Test Book',
      scanDepth: 4,
      budgetCap: 0,
      maxRecursionSteps: 0,
      caseSensitive: false,
      matchWholeWords: false,
      updatedAt: 0,
      entries: [
        {
          id: 'e-asst',
          uid: 1,
          title: 'D0 Asst',
          keys: [],
          secondaryKeys: [],
          selective: false,
          selectiveLogic: 'AND_ANY',
          content: 'D0-LORE-ASST',
          enabled: true,
          constant: true,
          position: 'at_depth',
          depth: 0,
          role: 'assistant',
          order: 5,
          probability: 100,
          useProbability: false,
          excludeRecursion: false,
          preventRecursion: false,
          delayUntilRecursion: 0,
          sticky: 0,
          cooldown: 0,
          delay: 0,
          group: '',
          groupWeight: 100,
        },
      ],
    };

    const preview = assemblePrompt({
      card,
      persona,
      preset,
      lorebooks: [lorebook],
      history: [{ role: 'user', content: 'Current Input' }],
      regexScripts: [],
      chatVariables: {},
      globalVariables: {},
    });

    const contents = preview.messages.map((m) => m.content);
    const idxInput = contents.indexOf('Current Input');
    const idxUser = contents.indexOf('D0-USER');
    const idxAsst = contents.indexOf('D0-LORE-ASST');
    const idxSys = contents.indexOf('D0-SYS');
    expect(idxInput).toBeGreaterThan(-1);
    expect(idxUser).toBeGreaterThan(idxInput);
    expect(idxAsst).toBeGreaterThan(idxUser);
    expect(idxSys).toBeGreaterThan(idxAsst);
    expect(contents.join('\n')).not.toContain('SHOULD_STAY_DISABLED');
  });

  it('parses YAML/JSONC [InitVar] entries without misparsing inline {} and seeds TavernService chats', async () => {
    const lorebook: Lorebook = {
      id: 'lb-init',
      name: 'Init Book',
      scanDepth: 4,
      budgetCap: 0,
      maxRecursionSteps: 0,
      caseSensitive: false,
      matchWholeWords: false,
      updatedAt: 0,
      entries: [
        {
          id: 'e1',
          uid: 1,
          title: '[InitVar]1st',
          keys: [],
          secondaryKeys: [],
          selective: false,
          selectiveLogic: 'AND_ANY',
          content: `
player:
  name: "{{user}}"
  jobs: {}
  hp: 100
`,
          enabled: false,
          constant: false,
          position: 'before_char',
          depth: 4,
          role: 'system',
          order: 1,
          probability: 100,
          useProbability: false,
          excludeRecursion: false,
          preventRecursion: false,
          delayUntilRecursion: 0,
          sticky: 0,
          cooldown: 0,
          delay: 0,
          group: '',
          groupWeight: 100,
        },
        {
          id: 'e2',
          uid: 2,
          title: '[InitVar]2nd',
          keys: [],
          secondaryKeys: [],
          selective: false,
          selectiveLogic: 'AND_ANY',
          content: `// trailing comment
{
  "player": {
    "mp": 50,
  },
  "__proto__": { "polluted": true }
}`,
          enabled: false,
          constant: false,
          position: 'before_char',
          depth: 4,
          role: 'system',
          order: 2,
          probability: 100,
          useProbability: false,
          excludeRecursion: false,
          preventRecursion: false,
          delayUntilRecursion: 0,
          sticky: 0,
          cooldown: 0,
          delay: 0,
          group: '',
          groupWeight: 100,
        },
      ],
    };

    const parsed = extractInitVarFromLorebooks([lorebook], 'Lin');
    expect(parsed).not.toBeNull();
    expect((parsed as { player: Record<string, unknown> }).player).toEqual({
      name: 'Lin',
      jobs: {},
      hp: 100,
      mp: 50,
    });
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();

    // End-to-end with TavernService
    const dataDir = makeTempDir();
    const service = new TavernService(dataDir);
    const savedBook = service.store.saveLorebook(lorebook);
    const savedCard = service.saveCard({
      id: 'card-yaml-init',
      name: 'Tester',
      description: 'desc',
      personality: '',
      scenario: '',
      firstMes: 'Welcome',
      alternateGreetings: [],
      mesExample: '',
      creatorNotes: '',
      systemPrompt: '',
      postHistoryInstructions: '',
      tags: [],
      creator: '',
      characterVersion: '1.0',
      specVersion: 'v3',
      boundLorebookIds: [savedBook.id],
      depthPrompt: { prompt: '', depth: 4, role: 'system' },
      regexScripts: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    const chat = service.createNewChat(savedCard.id);
    const firstNode = chat.nodes[chat.activeRootId];
    expect(firstNode.structuredVariables).toMatchObject({
      player: { hp: 100, mp: 50 },
    });
  });

  it('extracts helper scripts, detects prose beautifiers, and injects jQuery + Zod + registerMvuSchema shims', () => {
    const scripts = extractHelperScriptsFromExtensions({
      tavern_helper: [
        [
          'scripts',
          [
            {
              id: 's1',
              name: 'Prose Frame',
              enabled: true,
              content: `
                const style = document.createElement('style');
                style.textContent = '#chat .mes_text p { letter-spacing: 0.02em; }';
                document.head.appendChild(style);
                $('#chat .mes_text').addClass('styled');
              `,
            },
            {
              id: 's2',
              name: 'Zod Schema',
              enabled: true,
              content: `registerMvuSchema(z.object({ hp: z.number().default(100) }));`,
            },
          ],
        ],
      ],
    });

    expect(scripts).toHaveLength(2);
    expect(isProseBeautifierScript(scripts[0].content)).toBe(true);
    expect(isProseBeautifierScript(scripts[1].content)).toBe(false);

    const proseDoc = buildProseBeautifierSrcDoc('<p>星辰闪烁。</p>', [scripts[0]], {
      frameId: 'f1',
      charName: 'Irene',
      messageId: 2,
      variables: {},
    });
    expect(proseDoc).toContain('<div id="chat">');
    expect(proseDoc).toContain('class="mes_text"');
    expect(proseDoc).toContain('window.$ = window.jQuery');
    expect(proseDoc).toContain('window.registerMvuSchema');
    expect(proseDoc).toContain('window.errorCatched');

    const baseDoc = buildSandboxedSrcDoc({
      html: '<div>HUD</div>',
      frameId: 'f2',
      variables: {},
    });
    expect(baseDoc).toContain('__AGY_ZOD__');
  });

  it('extracts <memory_summary>, preserves <details><summary>, compresses history, and supports manual edits', async () => {
    const htmlWithDetails = `<details><summary>思考细节</summary><p>内容</p></details>\n\n正式剧情。\n<memory_summary>两人进入星轨档案馆并发现了钥匙。</memory_summary>`;
    const extracted = extractMemorySummary(htmlWithDetails);
    expect(extracted.matchedTag).toBe('memory_summary');
    expect(extracted.summary).toBe('两人进入星轨档案馆并发现了钥匙。');
    expect(extracted.strippedText).toContain('<details><summary>思考细节</summary>');
    expect(extracted.strippedText).not.toContain('<memory_summary>');

    const onlyDetails = `<details><summary>不要劫持我</summary><p>折叠内容</p></details>`;
    expect(extractMemorySummary(onlyDetails).summary).toBe('');

    const nodes: ChatNode[] = [1, 2, 3, 4].map((n) => ({
      id: `n-${n}`,
      parentId: n === 1 ? null : `n-${n - 1}`,
      childrenIds: [],
      activeChildId: null,
      role: n % 2 === 1 ? 'user' : 'assistant',
      name: n % 2 === 1 ? 'User' : 'Char',
      content: `第 ${n} 楼正文<memory_summary>第 ${n} 楼摘要</memory_summary>`,
      memorySummary: n === 1 ? '自定义第1楼记忆' : undefined,
      variablesSnapshot: {},
      createdAt: n,
      updatedAt: n,
    }));

    const compressed = compressHistoryWithMemory(
      nodes,
      normalizeMemoryPluginConfig({ enabled: true, recentFullFloors: 2 }),
      { charName: 'Char', userName: 'User' },
    );
    expect(compressed.summarizedCount).toBe(2);
    expect(compressed.fullCount).toBe(2);
    expect(compressed.history[0].role).toBe('system');
    expect(compressed.history[0].content).toContain('自定义第1楼记忆');
    expect(compressed.history[1].content).toBe('第 3 楼正文<memory_summary>第 3 楼摘要</memory_summary>');
    expect(compressed.history[2].content).toBe('第 4 楼正文');

    // End-to-end with TavernService finalizeAssistantReply + chat.updateMemorySummary
    const dataDir = makeTempDir();
    const service = new TavernService(dataDir);
    const boot = await service.getBootstrap();
    const chat = boot.chats[0];
    const card = boot.cards[0];
    const persona = boot.personas[0];

    const finalized = service.finalizeAssistantReply({
      chatId: chat.id,
      parentId: chat.activeRootId,
      rawContent: '她点亮了灯。\n<memory_summary>点亮灯火并开启密室。</memory_summary>',
      reasoning: '',
      preview: {
        messages: [],
        totalTokens: 0,
        maxContextTokens: 4096,
        maxResponseTokens: 512,
        historyIncludedCount: 0,
        historyTotalCount: 0,
        tokenBreakdown: [],
        triggeredLore: [],
        mutatedVariables: {},
        mutatedGlobalVariables: {},
        updatedLoreTimedState: { stickyUntilTurn: {}, cooldownUntilTurn: {} },
        finalPrefill: '',
      },
      card,
      persona,
      scripts: [],
      connection: boot.connections[0],
    });
    expect(finalized.chat.nodes[finalized.nodeId].memorySummary).toBe('点亮灯火并开启密室。');
    expect(finalized.chat.nodes[finalized.nodeId].content).not.toContain('<memory_summary>');

    const updated = (await service.dispatchAction('chat.updateMemorySummary', {
      chatId: chat.id,
      nodeId: finalized.nodeId,
      summary: '手工修正后的记忆摘要',
    })) as { nodes: Record<string, { memorySummary?: string }> };
    expect(updated.nodes[finalized.nodeId].memorySummary).toBe('手工修正后的记忆摘要');
  });
});
