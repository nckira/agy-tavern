import { randomUUID } from 'node:crypto';
import { countMessageTokens, countTokens } from '../tokenizer.ts';
import type {
  AssembledMessage,
  AuthorNoteConfig,
  CharacterCard,
  LoreTimedState,
  Lorebook,
  MessageRole,
  PromptBlock,
  PromptPreset,
  PromptPreviewResult,
  RegexScript,
  TokenBreakdownItem,
  UserPersona,
} from '../types.ts';
import { evaluateLorebooks } from '../lorebook/lorebookEngine.ts';
import { normalizeRegexScripts } from '../cards/cardNormalizer.ts';
import { expandMacros, type MacroContext } from './macroEngine.ts';
import { evaluateEjsTemplate } from './ejsEngine.ts';
import { extractStructuredState, type MvuState } from '../mvu/mvuEngine.ts';
import { applyRegexPipeline } from '../regex/regexEngine.ts';

export function createDefaultPreset(): PromptPreset {
  return {
    id: 'preset-default-st',
    name: 'SillyTavern 通用叙事预设 (Default)',
    blocks: [
      {
        id: 'blk-main',
        name: 'Main System Prompt',
        kind: 'main',
        role: 'system',
        enabled: true,
        content:
          "Write {{char}}'s next reply in a vivid, immersive fictional roleplay with {{user}}. Stay true to {{char}}'s personality, memories, and world rules. Advance the scene naturally without speaking or acting for {{user}}.",
      },
      {
        id: 'blk-wi-before',
        name: 'World Info (Before Char)',
        kind: 'world_info_before',
        role: 'system',
        enabled: true,
        content: '',
      },
      {
        id: 'blk-persona',
        name: 'User Persona',
        kind: 'persona',
        role: 'system',
        enabled: true,
        content: "[{{user}}'s Persona]\n{{persona}}",
      },
      {
        id: 'blk-desc',
        name: 'Character Description',
        kind: 'char_description',
        role: 'system',
        enabled: true,
        content: "[{{char}}'s Profile]\n{{description}}",
      },
      {
        id: 'blk-pers',
        name: 'Character Personality',
        kind: 'char_personality',
        role: 'system',
        enabled: true,
        content: "[{{char}}'s Personality]\n{{personality}}",
      },
      {
        id: 'blk-scen',
        name: 'Scenario',
        kind: 'scenario',
        role: 'system',
        enabled: true,
        content: '[Current Scenario]\n{{scenario}}',
      },
      {
        id: 'blk-wi-after',
        name: 'World Info (After Char)',
        kind: 'world_info_after',
        role: 'system',
        enabled: true,
        content: '',
      },
      {
        id: 'blk-examples',
        name: 'Dialogue Examples',
        kind: 'examples',
        role: 'system',
        enabled: true,
        content: '',
      },
      {
        id: 'blk-history',
        name: 'Chat History',
        kind: 'chat_history',
        role: 'system',
        enabled: true,
        content: '',
      },
      {
        id: 'blk-phi',
        name: 'Post-History Instructions',
        kind: 'post_history_instructions',
        role: 'system',
        enabled: true,
        content: '',
      },
      {
        id: 'blk-prefill',
        name: 'Assistant Prefill (Optional)',
        kind: 'assistant_prefill',
        role: 'assistant',
        enabled: false,
        content: '',
      },
    ],
    authorNote: {
      enabled: false,
      content: '',
      depth: 2,
      role: 'system',
      interval: 1,
    },
    params: {
      maxContextTokens: 16384,
      maxResponseTokens: 2048,
      temperature: 0.85,
      topP: 0.95,
      minP: 0.05,
      frequencyPenalty: 0,
      presencePenalty: 0,
      stream: true,
      stopStrings: [],
    },
    updatedAt: Date.now(),
  };
}

export function importSillyTavernPreset(raw: Record<string, unknown>, fallbackName?: string): PromptPreset {
  const base = createDefaultPreset();
  const rawPrompts = Array.isArray(raw.prompts) ? (raw.prompts as Array<Record<string, unknown>>) : [];
  const promptMap = new Map<string, Record<string, unknown>>();
  for (const p of rawPrompts) {
    if (typeof p?.identifier === 'string') promptMap.set(p.identifier, p);
  }

  let orderedIds: Array<{ identifier: string; enabled?: boolean }> = [];
  if (Array.isArray(raw.prompt_order)) {
    // ST stores [{character_id: 100000, order: [...]}, {character_id: 100001, order: [...]}]
    // Prefer character_id === 100001, else longest order array, else first valid entry.
    const candidates = (raw.prompt_order as Array<Record<string, unknown>>).filter((x) =>
      Array.isArray(x?.order),
    );
    const entry =
      candidates.find((x) => x.character_id === 100001) ||
      candidates
        .slice()
        .sort(
          (a, b) =>
            ((b.order as unknown[])?.length ?? 0) - ((a.order as unknown[])?.length ?? 0),
        )[0] ||
      null;
    if (entry && Array.isArray(entry.order)) {
      orderedIds = (entry.order as Array<Record<string, unknown>>)
        .filter((o) => typeof o?.identifier === 'string')
        .map((o) => ({
          identifier: o.identifier as string,
          enabled: typeof o.enabled === 'boolean' ? o.enabled : undefined,
        }));
    }
  }

  const kindMap: Record<string, PromptBlock['kind']> = {
    main: 'main',
    worldInfoBefore: 'world_info_before',
    personaDescription: 'persona',
    charDescription: 'char_description',
    charPersonality: 'char_personality',
    scenario: 'scenario',
    worldInfoAfter: 'world_info_after',
    dialogueExamples: 'examples',
    chatHistory: 'chat_history',
    jailbreak: 'post_history_instructions',
  };

  const blocks: PromptBlock[] = [];
  const seenIdentifiers = new Set<string>();
  if (orderedIds.length > 0) {
    for (const item of orderedIds) {
      const def = promptMap.get(item.identifier);
      const mappedKind = kindMap[item.identifier] ?? 'custom';
      const roleRaw = def?.role;
      const role: MessageRole =
        roleRaw === 'user' || roleRaw === 'assistant' ? roleRaw : 'system';
      seenIdentifiers.add(item.identifier);
      blocks.push({
        id: item.identifier,
        name: (typeof def?.name === 'string' && def.name) || item.identifier,
        kind: mappedKind,
        role,
        enabled: item.enabled ?? (typeof def?.enabled === 'boolean' ? def.enabled : true),
        content: typeof def?.content === 'string' ? def.content : '',
        injectionPosition: def?.injection_position === 1 ? 1 : 0,
        injectionDepth: typeof def?.injection_depth === 'number' ? def.injection_depth : 4,
        injectionOrder: typeof def?.injection_order === 'number' ? def.injection_order : 100,
      });
    }
    for (const p of rawPrompts) {
      const ident = typeof p.identifier === 'string' ? p.identifier : '';
      if (!ident || seenIdentifiers.has(ident)) continue;
      const roleRaw = p.role;
      const role: MessageRole =
        roleRaw === 'user' || roleRaw === 'assistant' ? roleRaw : 'system';
      blocks.push({
        id: ident,
        name: (typeof p.name === 'string' && p.name) || ident,
        kind: kindMap[ident] ?? 'custom',
        role,
        enabled: false,
        content: typeof p.content === 'string' ? p.content : '',
        injectionPosition: p.injection_position === 1 ? 1 : 0,
        injectionDepth: typeof p.injection_depth === 'number' ? p.injection_depth : 4,
        injectionOrder: typeof p.injection_order === 'number' ? p.injection_order : 100,
      });
    }
  } else {
    blocks.push(...base.blocks);
  }

  const ext = (raw.extensions && typeof raw.extensions === 'object'
    ? (raw.extensions as Record<string, unknown>)
    : {}) as Record<string, unknown>;
  const spresetExt =
    ext.SPreset && typeof ext.SPreset === 'object'
      ? (ext.SPreset as Record<string, unknown>)
      : undefined;
  const rawRegexList = Array.isArray(ext.regex_scripts)
    ? ext.regex_scripts
    : Array.isArray((spresetExt?.RegexBinding as Record<string, unknown> | undefined)?.regexes)
      ? ((spresetExt?.RegexBinding as Record<string, unknown>).regexes as unknown[])
      : [];
  const regexScripts = normalizeRegexScripts(rawRegexList);

  const hasRunToolReplacement = blocks.some((b) =>
    b.content.includes('<run_tool_replacement>'),
  );
  const hasCatGodMl = blocks.some((b) => b.content.includes('<<<|catgodml|'));
  const fixedPresetName =
    typeof spresetExt?.FixedPresetName === 'string' && spresetExt.FixedPresetName.trim()
      ? spresetExt.FixedPresetName.trim()
      : '';

  return {
    id: randomUUID(),
    name:
      (typeof raw.name === 'string' && raw.name.trim()) ||
      fixedPresetName ||
      fallbackName ||
      'Imported ST Preset',
    blocks,
    authorNote: base.authorNote,
    params: {
      maxContextTokens:
        typeof raw.openai_max_context === 'number'
          ? raw.openai_max_context
          : base.params.maxContextTokens,
      maxResponseTokens:
        typeof raw.openai_max_tokens === 'number'
          ? raw.openai_max_tokens
          : base.params.maxResponseTokens,
      temperature: typeof raw.temperature === 'number' ? raw.temperature : base.params.temperature,
      topP: typeof raw.top_p === 'number' ? raw.top_p : base.params.topP,
      minP: typeof raw.min_p === 'number' ? raw.min_p : base.params.minP,
      frequencyPenalty:
        typeof raw.frequency_penalty === 'number'
          ? raw.frequency_penalty
          : base.params.frequencyPenalty,
      presencePenalty:
        typeof raw.presence_penalty === 'number'
          ? raw.presence_penalty
          : base.params.presencePenalty,
      stream: typeof raw.stream_openai === 'boolean' ? raw.stream_openai : true,
      stopStrings: Array.isArray(raw.stop)
        ? raw.stop.filter((s): s is string => typeof s === 'string')
        : [],
    },
    ...(regexScripts.length > 0 ? { regexScripts } : {}),
    ...(hasRunToolReplacement || hasCatGodMl || spresetExt
      ? {
          spreset: {
            enabled: true,
            toolCalling: hasRunToolReplacement,
          },
        }
      : {}),
    updatedAt: Date.now(),
  };
}

function parseExampleDialogues(
  rawExamples: string,
  macroCtx: MacroContext,
): AssembledMessage[] {
  if (!rawExamples.trim()) return [];
  const expanded = expandMacros(rawExamples, macroCtx).text;
  const chunks = expanded.split(/<START>/i).map((c) => c.trim()).filter(Boolean);
  const out: AssembledMessage[] = [];
  for (const chunk of chunks) {
    const lines = chunk.split(/\r?\n/);
    let currentRole: MessageRole | null = null;
    let currentBuf: string[] = [];

    const flush = () => {
      if (currentRole && currentBuf.length > 0) {
        out.push({
          role: currentRole,
          content: currentBuf.join('\n').trim(),
          source: 'examples',
        });
      }
      currentBuf = [];
    };

    for (const line of lines) {
      const userPrefix = `${macroCtx.userName}:`;
      const charPrefix = `${macroCtx.charName}:`;
      if (line.startsWith(userPrefix)) {
        flush();
        currentRole = 'user';
        currentBuf.push(line.slice(userPrefix.length).trimStart());
      } else if (line.startsWith(charPrefix)) {
        flush();
        currentRole = 'assistant';
        currentBuf.push(line.slice(charPrefix.length).trimStart());
      } else {
        if (!currentRole) currentRole = 'system';
        currentBuf.push(line);
      }
    }
    flush();
  }
  return out;
}

export interface InChatDepthItem {
  depth: number;
  role: MessageRole;
  order: number;
  seq: number;
  content: string;
  source: string;
}

const IN_CHAT_ROLE_RANK: Record<MessageRole, number> = {
  user: 0,
  assistant: 1,
  system: 2,
};

/**
 * SillyTavern official in-chat depth sorting rule:
 * 1. `depth` descending (deeper first; depth >= 1 before user input, depth = 0 after user input)
 * 2. Hard role grouping at the same depth: `user` -> `assistant` -> `system`
 * 3. `order` (`injection_order`) ascending within the same role
 * 4. Insertion sequence ascending for stability
 */
export function compareInChatDepthBlocks(a: InChatDepthItem, b: InChatDepthItem): number {
  if (b.depth !== a.depth) return b.depth - a.depth;
  const roleDiff = IN_CHAT_ROLE_RANK[a.role] - IN_CHAT_ROLE_RANK[b.role];
  if (roleDiff !== 0) return roleDiff;
  if (a.order !== b.order) return a.order - b.order;
  return a.seq - b.seq;
}

export interface AssemblePromptOptions {
  card: CharacterCard;
  persona: UserPersona;
  preset: PromptPreset;
  lorebooks: Lorebook[];
  history: Array<{ role: MessageRole; content: string }>;
  regexScripts: RegexScript[];
  chatVariables: Record<string, string>;
  globalVariables: Record<string, string>;
  structuredVariables?: Record<string, unknown>;
  loreTimedState?: LoreTimedState;
  authorNoteOverride?: Partial<AuthorNoteConfig>;
  extraDepthInjections?: Array<{
    depth: number;
    role: MessageRole;
    order?: number;
    content: string;
    source: string;
  }>;
}

export function assemblePrompt(opts: AssemblePromptOptions): PromptPreviewResult {
  const { card, persona, preset } = opts;
  const effectiveAN: AuthorNoteConfig = {
    ...preset.authorNote,
    ...(opts.authorNoteOverride || {}),
  };

  let chatVariables = { ...opts.chatVariables };
  let globalVariables = { ...opts.globalVariables };
  let structuredVariables: MvuState = extractStructuredState(chatVariables, opts.structuredVariables);

  const lastMessage = opts.history.length > 0 ? opts.history[opts.history.length - 1].content : '';
  let lastUserMessage = '';
  let lastCharMessage = '';
  for (let i = opts.history.length - 1; i >= 0; i--) {
    const h = opts.history[i];
    if (!lastUserMessage && h.role === 'user') lastUserMessage = h.content;
    if (!lastCharMessage && h.role === 'assistant') lastCharMessage = h.content;
    if (lastUserMessage && lastCharMessage) break;
  }

  const makeMacroCtx = (original = ''): MacroContext => ({
    charName: card.name,
    userName: persona.name,
    personaDescription: persona.description,
    charDescription: card.description,
    charPersonality: card.personality,
    scenario: card.scenario,
    mesExamples: card.mesExample,
    original,
    lastUserMessage,
    lastCharMessage,
    lastMessage,
    chatVariables,
    globalVariables,
  });

  const expand = (raw: string, original = ''): string => {
    const res = expandMacros(raw, makeMacroCtx(original));
    chatVariables = res.chatVariables;
    globalVariables = res.globalVariables;
    if (!res.text.includes('<%')) {
      return res.text;
    }
    const ejsRes = evaluateEjsTemplate(res.text, {
      charName: card.name,
      userName: persona.name,
      personaDescription: persona.description,
      charDescription: card.description,
      charPersonality: card.personality,
      scenario: card.scenario,
      lastMessage,
      lastUserMessage,
      lastCharMessage,
      chatVariables,
      globalVariables,
      structuredVariables,
      lorebooks: opts.lorebooks,
      extra: original ? { original } : undefined,
    });
    chatVariables = ejsRes.chatVariables;
    globalVariables = ejsRes.globalVariables;
    structuredVariables = ejsRes.structuredVariables;
    return ejsRes.text;
  };

  // Apply prompt_only regex scripts to history based on depth from latest turn (0 = newest)
  const totalHistory = opts.history.length;
  const processedHistory: AssembledMessage[] = opts.history.map((m, idx) => {
    const depth = totalHistory - 1 - idx;
    const hint = m.role === 'user' ? 'user_input' : 'ai_output';
    const regexed = applyRegexPipeline(m.content, {
      phase: 'prompt',
      depth,
      placementHint: hint,
      scripts: opts.regexScripts,
      macroCtx: makeMacroCtx(),
    });
    return {
      role: m.role,
      content: expand(regexed),
      source: 'chat_history',
    };
  });

  // Evaluate Lorebooks across recent history
  const loreResult = evaluateLorebooks({
    lorebooks: opts.lorebooks,
    messages: processedHistory.map((m) => ({ role: m.role, content: m.content })),
    turnCount: totalHistory,
    timedState: opts.loreTimedState,
    macroCtx: makeMacroCtx(),
    structuredVariables,
  });
  chatVariables = loreResult.chatVariables;
  globalVariables = loreResult.globalVariables;
  if (loreResult.structuredVariables) {
    structuredVariables = loreResult.structuredVariables;
  }

  // Build fixed prompt blocks before and after chat_history
  const preHistoryMessages: AssembledMessage[] = [];
  const postHistoryMessages: AssembledMessage[] = [];
  const presetDepthInjections: InChatDepthItem[] = [];
  let depthSeq = 0;
  const breakdown: TokenBreakdownItem[] = [];
  let seenHistoryBlock = false;
  let finalPrefill = '';

  const personaText = expand(persona.description);

  for (const block of preset.blocks) {
    if (!block.enabled) continue;

    if (block.kind === 'chat_history') {
      seenHistoryBlock = true;
      continue;
    }

    if (block.kind === 'assistant_prefill') {
      finalPrefill = expand(block.content);
      continue;
    }

    let builtMessages: AssembledMessage[] = [];
    if (block.kind === 'main') {
      const raw = card.systemPrompt.trim()
        ? expand(card.systemPrompt, expand(block.content))
        : expand(block.content);
      if (raw.trim()) builtMessages.push({ role: block.role, content: raw, source: block.name });
    } else if (block.kind === 'world_info_before') {
      const parts = [...loreResult.before_char, ...loreResult.before_an];
      if (parts.length > 0) {
        builtMessages.push({
          role: block.role,
          content: `[World Info]\n${parts.join('\n\n')}`,
          source: block.name,
        });
      }
    } else if (block.kind === 'world_info_after') {
      const parts = [...loreResult.after_char, ...loreResult.after_an];
      if (parts.length > 0) {
        builtMessages.push({
          role: block.role,
          content: `[World Details]\n${parts.join('\n\n')}`,
          source: block.name,
        });
      }
    } else if (block.kind === 'persona') {
      if (persona.position !== 'at_depth' && personaText.trim()) {
        const tpl = block.content.trim() ? expand(block.content) : personaText;
        if (tpl.trim()) builtMessages.push({ role: block.role, content: tpl, source: block.name });
      }
    } else if (block.kind === 'char_description') {
      if (card.description.trim()) {
        const tpl = block.content.trim() ? expand(block.content) : expand(card.description);
        if (tpl.trim()) builtMessages.push({ role: block.role, content: tpl, source: block.name });
      }
    } else if (block.kind === 'char_personality') {
      if (card.personality.trim()) {
        const tpl = block.content.trim() ? expand(block.content) : expand(card.personality);
        if (tpl.trim()) builtMessages.push({ role: block.role, content: tpl, source: block.name });
      }
    } else if (block.kind === 'scenario') {
      if (card.scenario.trim()) {
        const tpl = block.content.trim() ? expand(block.content) : expand(card.scenario);
        if (tpl.trim()) builtMessages.push({ role: block.role, content: tpl, source: block.name });
      }
    } else if (block.kind === 'examples') {
      if (card.mesExample.trim()) {
        builtMessages = parseExampleDialogues(expand(card.mesExample), makeMacroCtx());
      }
    } else if (block.kind === 'post_history_instructions') {
      const raw = card.postHistoryInstructions.trim()
        ? expand(card.postHistoryInstructions, expand(block.content))
        : expand(block.content);
      if (raw.trim()) builtMessages.push({ role: block.role, content: raw, source: block.name });
    } else {
      const custom = expand(block.content);
      if (custom.trim()) builtMessages.push({ role: block.role, content: custom, source: block.name });
    }

    if (builtMessages.length > 0) {
      if (block.injectionPosition === 1) {
        for (const m of builtMessages) {
          presetDepthInjections.push({
            depth: Math.max(0, block.injectionDepth ?? 4),
            role: m.role,
            order: typeof block.injectionOrder === 'number' ? block.injectionOrder : 100,
            seq: depthSeq++,
            content: m.content,
            source: m.source || block.name,
          });
        }
      } else {
        const tokens = builtMessages.reduce((s, m) => s + countTokens(m.content) + 4, 0);
        breakdown.push({ label: block.name, kind: block.kind, tokens });
        if (seenHistoryBlock) {
          postHistoryMessages.push(...builtMessages);
        } else {
          preHistoryMessages.push(...builtMessages);
        }
      }
    }
  }

  // Collect @D depth injections (preset in-chat + lorebook + persona + card depth + AN + extra)
  const depthInjections: InChatDepthItem[] = [...presetDepthInjections];

  for (const loreD of loreResult.at_depth) {
    depthInjections.push({
      depth: Math.max(0, loreD.depth),
      role: loreD.role,
      order: typeof loreD.order === 'number' ? loreD.order : 100,
      seq: depthSeq++,
      content: loreD.content,
      source: `Lore @D${loreD.depth}: ${loreD.title}`,
    });
  }

  if (persona.position === 'at_depth' && personaText.trim()) {
    depthInjections.push({
      depth: Math.max(0, persona.depth),
      role: persona.role,
      order: 100,
      seq: depthSeq++,
      content: `[${persona.name}'s Persona]\n${personaText}`,
      source: `Persona @D${persona.depth}`,
    });
  }

  if (card.depthPrompt.prompt.trim()) {
    depthInjections.push({
      depth: Math.max(0, card.depthPrompt.depth),
      role: card.depthPrompt.role,
      order: 100,
      seq: depthSeq++,
      content: expand(card.depthPrompt.prompt),
      source: `Card Depth Prompt @D${card.depthPrompt.depth}`,
    });
  }

  if (effectiveAN.enabled && effectiveAN.content.trim()) {
    const interval = Math.max(1, effectiveAN.interval || 1);
    if (totalHistory % interval === 0) {
      depthInjections.push({
        depth: Math.max(0, effectiveAN.depth),
        role: effectiveAN.role,
        order: 100,
        seq: depthSeq++,
        content: expand(effectiveAN.content),
        source: `Author's Note @D${effectiveAN.depth}`,
      });
    }
  }

  if (opts.extraDepthInjections) {
    for (const extra of opts.extraDepthInjections) {
      if (extra.content.trim()) {
        depthInjections.push({
          depth: Math.max(0, extra.depth),
          role: extra.role,
          order: typeof extra.order === 'number' ? extra.order : 100,
          seq: depthSeq++,
          content: extra.content,
          source: extra.source,
        });
      }
    }
  }

  const fixedMessages = [...preHistoryMessages, ...postHistoryMessages];
  const depthOverheadTokens = depthInjections.reduce(
    (s, d) => s + countTokens(d.content) + 4,
    0,
  );
  const prefillTokens = finalPrefill ? countTokens(finalPrefill) + 4 : 0;
  const fixedTokens = countMessageTokens(fixedMessages) + depthOverheadTokens + prefillTokens;

  const availableForHistory = Math.max(
    0,
    preset.params.maxContextTokens - preset.params.maxResponseTokens - fixedTokens,
  );

  // Sliding window from newest backwards
  const fittedHistory: AssembledMessage[] = [];
  let historyTokens = 0;
  for (let i = processedHistory.length - 1; i >= 0; i--) {
    const msg = processedHistory[i];
    const msgTok = countTokens(msg.content) + 4;
    if (fittedHistory.length > 0 && historyTokens + msgTok > availableForHistory) {
      break;
    }
    if (fittedHistory.length === 0 && msgTok > availableForHistory && availableForHistory > 0) {
      // Keep at least the latest turn even if tight
      fittedHistory.unshift(msg);
      historyTokens += msgTok;
      break;
    }
    fittedHistory.unshift(msg);
    historyTokens += msgTok;
  }

  if (historyTokens > 0) {
    breakdown.push({
      label: `Chat History (${fittedHistory.length}/${processedHistory.length} msgs)`,
      kind: 'chat_history',
      tokens: historyTokens,
    });
  }

  // Splice @D injections into fittedHistory (depth=0 means after last history msg; depth=N means N msgs before end)
  const historyWithInjections = [...fittedHistory];
  const groupedByIdx = new Map<number, typeof depthInjections>();
  for (const inj of depthInjections) {
    const idxFromEnd = Math.min(historyWithInjections.length, Math.max(0, inj.depth));
    const arr = groupedByIdx.get(idxFromEnd) ?? [];
    arr.push(inj);
    groupedByIdx.set(idxFromEnd, arr);
  }
  const indicesDesc = [...groupedByIdx.keys()].sort((a, b) => b - a);
  for (const idxFromEnd of indicesDesc) {
    const insertIdx = historyWithInjections.length - idxFromEnd;
    const group = (groupedByIdx.get(idxFromEnd) ?? []).slice().sort(compareInChatDepthBlocks);
    const toInsert: AssembledMessage[] = group.map((g) => ({
      role: g.role,
      content: g.content,
      source: g.source,
    }));
    historyWithInjections.splice(insertIdx, 0, ...toInsert);
  }

  for (const d of depthInjections) {
    breakdown.push({ label: d.source, kind: 'depth_injection', tokens: countTokens(d.content) + 4 });
  }

  const finalMessages: AssembledMessage[] = [
    ...preHistoryMessages,
    ...historyWithInjections,
    ...postHistoryMessages,
  ];

  if (finalPrefill.trim()) {
    finalMessages.push({
      role: 'assistant',
      content: finalPrefill,
      source: 'Assistant Prefill',
    });
    breakdown.push({ label: 'Assistant Prefill', kind: 'assistant_prefill', tokens: prefillTokens });
  }

  const totalTokens = countMessageTokens(finalMessages);

  return {
    messages: finalMessages,
    totalTokens,
    maxContextTokens: preset.params.maxContextTokens,
    maxResponseTokens: preset.params.maxResponseTokens,
    historyIncludedCount: fittedHistory.length,
    historyTotalCount: processedHistory.length,
    tokenBreakdown: breakdown,
    triggeredLore: loreResult.traces,
    mutatedVariables: chatVariables,
    mutatedGlobalVariables: globalVariables,
    mutatedStructuredVariables: structuredVariables,
    updatedLoreTimedState: loreResult.updatedTimedState,
    finalPrefill,
  };
}
