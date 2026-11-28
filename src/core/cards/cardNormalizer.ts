import type {
  CharacterCard,
  LorePlacement,
  Lorebook,
  LorebookEntry,
  MessageRole,
  RegexScript,
  SelectiveLogic,
} from '../types.ts';

export function makeUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string');
}

function asBoolean(v: unknown, fallback = false): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

function asNumber(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function normalizeRole(raw: unknown): MessageRole {
  if (raw === 'system' || raw === 0) return 'system';
  if (raw === 'user' || raw === 1) return 'user';
  if (raw === 'assistant' || raw === 2) return 'assistant';
  return 'system';
}

export function normalizePosition(raw: unknown): LorePlacement {
  if (raw === 'before_char' || raw === 0) return 'before_char';
  if (raw === 'after_char' || raw === 1) return 'after_char';
  if (raw === 'before_an' || raw === 2) return 'before_an';
  if (raw === 'after_an' || raw === 3) return 'after_an';
  if (raw === 'at_depth' || raw === 4) return 'at_depth';
  return 'before_char';
}

export function normalizeSelectiveLogic(raw: unknown): SelectiveLogic {
  if (raw === 'AND_ANY' || raw === 0) return 'AND_ANY';
  if (raw === 'NOT_ALL' || raw === 1) return 'NOT_ALL';
  if (raw === 'NOT_ANY' || raw === 2) return 'NOT_ANY';
  if (raw === 'AND_ALL' || raw === 3) return 'AND_ALL';
  return 'AND_ANY';
}

export function normalizeLorebook(raw: unknown, fallbackName = 'World Info', fallbackId?: string): Lorebook {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawEntries = obj.entries;
  const entriesList: Array<Record<string, unknown>> = Array.isArray(rawEntries)
    ? rawEntries.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    : rawEntries && typeof rawEntries === 'object'
      ? Object.values(rawEntries as Record<string, unknown>).filter(
          (x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'),
        )
      : [];

  const entries: LorebookEntry[] = entriesList.map((e, idx) => {
    const ext = (e.extensions && typeof e.extensions === 'object' ? e.extensions : {}) as Record<
      string,
      unknown
    >;
    const keys = asStringArray(e.keys ?? e.key);
    const secondaryKeys = asStringArray(e.secondary_keys ?? e.keysecondary);
    const uid = asNumber(e.uid ?? e.id, idx);
    const disabled = typeof e.disable === 'boolean' ? e.disable : undefined;
    const enabled =
      disabled !== undefined ? !disabled : asBoolean(e.enabled, true);

    return {
      id: asString(e.id, `entry-${uid}-${idx}`),
      uid,
      title: asString(e.comment ?? e.name ?? e.title, keys[0] || `Entry #${idx + 1}`),
      keys,
      secondaryKeys,
      selective: asBoolean(e.selective, secondaryKeys.length > 0),
      selectiveLogic: normalizeSelectiveLogic(e.selectiveLogic ?? ext.selectiveLogic),
      content: asString(e.content),
      enabled,
      constant: asBoolean(e.constant, false),
      caseSensitive:
        typeof e.case_sensitive === 'boolean'
          ? e.case_sensitive
          : typeof e.caseSensitive === 'boolean'
            ? e.caseSensitive
            : undefined,
      matchWholeWords:
        typeof e.match_whole_words === 'boolean'
          ? e.match_whole_words
          : typeof e.matchWholeWords === 'boolean'
            ? e.matchWholeWords
            : undefined,
      position: normalizePosition(e.position ?? ext.position),
      depth: asNumber(e.depth ?? ext.depth, 4),
      role: normalizeRole(e.role ?? ext.role),
      order: asNumber(e.insertion_order ?? e.order, 100),
      probability: asNumber(e.probability ?? ext.probability, 100),
      useProbability: asBoolean(e.useProbability ?? ext.useProbability, true),
      excludeRecursion: asBoolean(e.excludeRecursion ?? ext.exclude_recursion, false),
      preventRecursion: asBoolean(e.preventRecursion ?? ext.prevent_recursion, false),
      delayUntilRecursion: asNumber(e.delayUntilRecursion ?? ext.delay_until_recursion, 0),
      sticky: asNumber(e.sticky ?? ext.sticky, 0),
      cooldown: asNumber(e.cooldown ?? ext.cooldown, 0),
      delay: asNumber(e.delay ?? ext.delay, 0),
      group: asString(e.group ?? ext.group),
      groupWeight: asNumber(e.groupWeight ?? e.group_weight ?? ext.group_weight, 100),
    };
  });

  return {
    id: fallbackId || asString(obj.id, makeUuid()),
    name: asString(obj.name, fallbackName),
    description: asString(obj.description),
    scanDepth: asNumber(obj.scan_depth ?? obj.scanDepth, 8),
    budgetCap: asNumber(obj.token_budget ?? obj.budgetCap, 2048),
    maxRecursionSteps: asNumber(obj.max_recursion_steps ?? obj.maxRecursionSteps, 5),
    caseSensitive: asBoolean(obj.case_sensitive ?? obj.caseSensitive, false),
    matchWholeWords: asBoolean(obj.match_whole_words ?? obj.matchWholeWords, false),
    entries,
    updatedAt: Date.now(),
  };
}

export function exportLorebookToSTJson(book: Lorebook): Record<string, unknown> {
  const posNum: Record<LorePlacement, number> = {
    before_char: 0,
    after_char: 1,
    before_an: 2,
    after_an: 3,
    at_depth: 4,
  };
  const logicNum: Record<SelectiveLogic, number> = {
    AND_ANY: 0,
    NOT_ALL: 1,
    NOT_ANY: 2,
    AND_ALL: 3,
  };
  const roleNum: Record<MessageRole, number> = {
    system: 0,
    user: 1,
    assistant: 2,
  };

  const entries: Record<string, unknown> = {};
  book.entries.forEach((entry, idx) => {
    const uid = Number.isFinite(entry.uid) ? entry.uid : idx;
    entries[String(uid)] = {
      uid,
      key: entry.keys,
      keysecondary: entry.secondaryKeys,
      comment: entry.title,
      content: entry.content,
      constant: entry.constant,
      selective: entry.selective,
      selectiveLogic: logicNum[entry.selectiveLogic] ?? 0,
      order: entry.order,
      position: posNum[entry.position] ?? 0,
      disable: !entry.enabled,
      excludeRecursion: entry.excludeRecursion,
      preventRecursion: entry.preventRecursion,
      delayUntilRecursion: entry.delayUntilRecursion,
      probability: entry.probability,
      useProbability: entry.useProbability,
      depth: entry.depth,
      role: roleNum[entry.role] ?? 0,
      sticky: entry.sticky,
      cooldown: entry.cooldown,
      delay: entry.delay,
      group: entry.group,
      groupWeight: entry.groupWeight,
      caseSensitive: entry.caseSensitive ?? null,
      matchWholeWords: entry.matchWholeWords ?? null,
    };
  });

  return {
    name: book.name,
    description: book.description || '',
    scan_depth: book.scanDepth,
    token_budget: book.budgetCap,
    max_recursion_steps: book.maxRecursionSteps,
    case_sensitive: book.caseSensitive,
    match_whole_words: book.matchWholeWords,
    entries,
  };
}

export function normalizeRegexScripts(raw: unknown): RegexScript[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    .map((r, idx) => {
      const rawPlacement = Array.isArray(r.placement) ? r.placement : [2];
      const placement = rawPlacement
        .map((p): 'user_input' | 'ai_output' | 'world_info' | null => {
          if (p === 'user_input' || p === 1) return 'user_input';
          if (p === 'ai_output' || p === 2) return 'ai_output';
          if (p === 'world_info' || p === 5) return 'world_info';
          return null;
        })
        .filter((p): p is 'user_input' | 'ai_output' | 'world_info' => p !== null);

      return {
        id: asString(r.id, `regex-${idx}-${makeUuid().slice(0, 8)}`),
        scriptName: asString(r.scriptName ?? r.name, `Script ${idx + 1}`),
        findRegex: asString(r.findRegex),
        replaceString: asString(r.replaceString),
        trimStrings: asStringArray(r.trimStrings),
        placement: placement.length > 0 ? placement : ['ai_output'],
        disabled: asBoolean(r.disabled, false),
        markdownOnly: asBoolean(r.markdownOnly, false),
        promptOnly: asBoolean(r.promptOnly, false),
        runOnEdit: asBoolean(r.runOnEdit, true),
        substituteRegex: (typeof r.substituteRegex === 'number' ? r.substituteRegex : 0) as 0 | 1 | 2,
        minDepth: typeof r.minDepth === 'number' ? r.minDepth : null,
        maxDepth: typeof r.maxDepth === 'number' ? r.maxDepth : null,
      };
    });
}

export function normalizeCharacterCard(
  raw: Record<string, unknown>,
  options: { id?: string; avatarFile?: string } = {},
): CharacterCard {
  const isWrapped =
    (raw.spec === 'chara_card_v2' || raw.spec === 'chara_card_v3') &&
    raw.data &&
    typeof raw.data === 'object';
  const data = (isWrapped ? raw.data : raw) as Record<string, unknown>;
  const specVersion: 'v2' | 'v3' = raw.spec === 'chara_card_v3' ? 'v3' : 'v2';

  const extensions =
    data.extensions && typeof data.extensions === 'object'
      ? (data.extensions as Record<string, unknown>)
      : {};

  const depthRaw =
    extensions.depth_prompt && typeof extensions.depth_prompt === 'object'
      ? (extensions.depth_prompt as Record<string, unknown>)
      : {};

  const now = Date.now();
  const id = options.id || asString(raw.id, makeUuid());
  const name = asString(data.name, 'Unnamed Character');

  const characterBook =
    data.character_book && typeof data.character_book === 'object'
      ? normalizeLorebook(data.character_book, `${name} Lorebook`, `charbook-${id}`)
      : undefined;

  return {
    id,
    name,
    avatarFile: options.avatarFile,
    description: asString(data.description),
    personality: asString(data.personality),
    scenario: asString(data.scenario),
    firstMes: asString(data.first_mes ?? data.firstMes, '你好！'),
    alternateGreetings: asStringArray(data.alternate_greetings ?? data.alternateGreetings),
    mesExample: asString(data.mes_example ?? data.mesExample),
    creatorNotes: asString(data.creator_notes ?? data.creatorNotes),
    systemPrompt: asString(data.system_prompt ?? data.systemPrompt),
    postHistoryInstructions: asString(
      data.post_history_instructions ?? data.postHistoryInstructions,
    ),
    tags: asStringArray(data.tags),
    creator: asString(data.creator),
    characterVersion: asString(data.character_version ?? data.characterVersion, '1.0'),
    specVersion,
    characterBook,
    boundLorebookIds: asStringArray(raw.boundLorebookIds),
    boundPersonaId: typeof raw.boundPersonaId === 'string' ? raw.boundPersonaId : undefined,
    depthPrompt: {
      prompt: asString(depthRaw.prompt),
      depth: asNumber(depthRaw.depth, 4),
      role: normalizeRole(depthRaw.role),
    },
    regexScripts: normalizeRegexScripts(extensions.regex_scripts ?? raw.regexScripts),
    ...(raw.initVariables && typeof raw.initVariables === 'object' && !Array.isArray(raw.initVariables)
      ? { initVariables: raw.initVariables as Record<string, unknown> }
      : extensions.mvu_init && typeof extensions.mvu_init === 'object' && !Array.isArray(extensions.mvu_init)
        ? { initVariables: extensions.mvu_init as Record<string, unknown> }
        : {}),
    extensions,
    createdAt: asNumber(raw.createdAt, now),
    updatedAt: now,
  };
}

export function exportCardToV2AndV3(card: CharacterCard): {
  v2: Record<string, unknown>;
  v3: Record<string, unknown>;
} {
  const roleMap: Record<MessageRole, 'system' | 'user' | 'assistant'> = {
    system: 'system',
    user: 'user',
    assistant: 'assistant',
  };

  const placementToNum = (p: 'user_input' | 'ai_output' | 'world_info'): number =>
    p === 'user_input' ? 1 : p === 'world_info' ? 5 : 2;

  const bookExport = card.characterBook
    ? {
        name: card.characterBook.name,
        description: card.characterBook.description || '',
        scan_depth: card.characterBook.scanDepth,
        token_budget: card.characterBook.budgetCap,
        recursive_scanning: card.characterBook.maxRecursionSteps > 0,
        entries: card.characterBook.entries.map((entry, idx) => ({
          id: entry.uid ?? idx,
          keys: entry.keys,
          secondary_keys: entry.secondaryKeys,
          enabled: entry.enabled,
          insertion_order: entry.order,
          case_sensitive: entry.caseSensitive,
          name: entry.title,
          priority: entry.order,
          comment: entry.title,
          selective: entry.selective,
          constant: entry.constant,
          position: entry.position === 'after_char' ? 'after_char' : 'before_char',
          content: entry.content,
          extensions: {
            position:
              entry.position === 'before_char'
                ? 0
                : entry.position === 'after_char'
                  ? 1
                  : entry.position === 'before_an'
                    ? 2
                    : entry.position === 'after_an'
                      ? 3
                      : 4,
            depth: entry.depth,
            role: entry.role === 'system' ? 0 : entry.role === 'user' ? 1 : 2,
            selectiveLogic:
              entry.selectiveLogic === 'AND_ANY'
                ? 0
                : entry.selectiveLogic === 'NOT_ALL'
                  ? 1
                  : entry.selectiveLogic === 'NOT_ANY'
                    ? 2
                    : 3,
            probability: entry.probability,
            useProbability: entry.useProbability,
            exclude_recursion: entry.excludeRecursion,
            prevent_recursion: entry.preventRecursion,
            delay_until_recursion: entry.delayUntilRecursion,
            sticky: entry.sticky,
            cooldown: entry.cooldown,
            delay: entry.delay,
            group: entry.group,
            group_weight: entry.groupWeight,
            match_whole_words: entry.matchWholeWords,
          },
        })),
      }
    : undefined;

  const baseData: Record<string, unknown> = {
    name: card.name,
    description: card.description,
    personality: card.personality,
    scenario: card.scenario,
    first_mes: card.firstMes,
    mes_example: card.mesExample,
    creator_notes: card.creatorNotes,
    system_prompt: card.systemPrompt,
    post_history_instructions: card.postHistoryInstructions,
    alternate_greetings: card.alternateGreetings,
    tags: card.tags,
    creator: card.creator,
    character_version: card.characterVersion,
    ...(bookExport ? { character_book: bookExport } : {}),
    extensions: {
      ...(card.extensions || {}),
      depth_prompt: {
        prompt: card.depthPrompt.prompt,
        depth: card.depthPrompt.depth,
        role: roleMap[card.depthPrompt.role],
      },
      regex_scripts: card.regexScripts.map((r) => ({
        id: r.id,
        scriptName: r.scriptName,
        findRegex: r.findRegex,
        replaceString: r.replaceString,
        trimStrings: r.trimStrings,
        placement: r.placement.map(placementToNum),
        disabled: r.disabled,
        markdownOnly: r.markdownOnly,
        promptOnly: r.promptOnly,
        runOnEdit: r.runOnEdit,
        substituteRegex: r.substituteRegex ?? 0,
        minDepth: r.minDepth,
        maxDepth: r.maxDepth,
      })),
    },
  };

  return {
    v2: {
      spec: 'chara_card_v2',
      spec_version: '2.0',
      data: baseData,
    },
    v3: {
      spec: 'chara_card_v3',
      spec_version: '3.0',
      data: {
        ...baseData,
        group_only_greetings: [],
        creation_date: Math.floor(card.createdAt / 1000),
        modification_date: Math.floor(card.updatedAt / 1000),
      },
    },
  };
}
