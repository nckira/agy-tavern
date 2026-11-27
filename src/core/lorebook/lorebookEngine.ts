import { countTokens } from '../tokenizer.ts';
import type {
  ActivationTrace,
  LorePlacement,
  LoreTimedState,
  Lorebook,
  LorebookEntry,
  MessageRole,
} from '../types.ts';
import { expandMacros, type MacroContext } from '../prompt/macroEngine.ts';
import { evaluateEjsTemplate } from '../prompt/ejsEngine.ts';
import { extractStructuredState, type MvuState } from '../mvu/mvuEngine.ts';

export interface EvaluateLorebooksInput {
  lorebooks: Lorebook[];
  messages: Array<{ role: MessageRole; content: string }>;
  turnCount: number;
  timedState?: LoreTimedState;
  macroCtx?: MacroContext;
  structuredVariables?: MvuState;
  rng?: () => number;
}

export interface ActivatedLoreBuckets {
  before_char: string[];
  after_char: string[];
  before_an: string[];
  after_an: string[];
  at_depth: Array<{
    depth: number;
    role: MessageRole;
    order: number;
    content: string;
    title: string;
  }>;
  traces: ActivationTrace[];
  totalTokens: number;
  updatedTimedState: LoreTimedState;
  chatVariables: Record<string, string>;
  globalVariables: Record<string, string>;
  structuredVariables?: MvuState;
}

function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseRegexKey(raw: string): RegExp | null {
  if (!raw.startsWith('/')) return null;
  const lastSlash = raw.lastIndexOf('/');
  if (lastSlash <= 0) return null;
  const pattern = raw.slice(1, lastSlash);
  const flags = raw.slice(lastSlash + 1).replace(/[^gimsuy]/g, '');
  try {
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}

function matchesSingleKey(
  haystack: string,
  rawKey: string,
  caseSensitive: boolean,
  matchWholeWords: boolean,
): boolean {
  const key = rawKey.trim();
  if (!key) return false;

  const regexKey = parseRegexKey(key);
  if (regexKey) {
    regexKey.lastIndex = 0;
    return regexKey.test(haystack);
  }

  const asciiWordLike = /^[A-Za-z0-9_ ]+$/.test(key);
  if (matchWholeWords && asciiWordLike) {
    const flags = caseSensitive ? '' : 'i';
    const re = new RegExp(`\\b${escapeRegex(key)}\\b`, flags);
    return re.test(haystack);
  }

  if (caseSensitive) {
    return haystack.includes(key);
  }
  return haystack.toLowerCase().includes(key.toLowerCase());
}

function findMatchingKey(
  haystack: string,
  keys: string[],
  caseSensitive: boolean,
  matchWholeWords: boolean,
): string | null {
  for (const k of keys) {
    if (matchesSingleKey(haystack, k, caseSensitive, matchWholeWords)) {
      return k;
    }
  }
  return null;
}

function passesSecondaryLogic(
  haystack: string,
  entry: LorebookEntry,
  caseSensitive: boolean,
  matchWholeWords: boolean,
): boolean {
  if (!entry.selective || entry.secondaryKeys.length === 0) return true;
  const hits = entry.secondaryKeys.map((k) =>
    matchesSingleKey(haystack, k, caseSensitive, matchWholeWords),
  );
  switch (entry.selectiveLogic) {
    case 'AND_ANY':
      return hits.some(Boolean);
    case 'AND_ALL':
      return hits.every(Boolean);
    case 'NOT_ANY':
      return !hits.some(Boolean);
    case 'NOT_ALL':
      return !hits.every(Boolean);
    default:
      return true;
  }
}

interface Candidate {
  book: Lorebook;
  entry: LorebookEntry;
  matchedKey: string;
  recursionStep: number;
  expandedContent: string;
  tokens: number;
}

export function evaluateLorebooks(input: EvaluateLorebooksInput): ActivatedLoreBuckets {
  const rng = input.rng ?? Math.random;
  let chatVars = { ...(input.macroCtx?.chatVariables || {}) };
  let globalVars = { ...(input.macroCtx?.globalVariables || {}) };
  let structVars: MvuState = extractStructuredState(chatVars, input.structuredVariables);

  const nextTimedState: LoreTimedState = {
    stickyUntilTurn: { ...(input.timedState?.stickyUntilTurn || {}) },
    cooldownUntilTurn: { ...(input.timedState?.cooldownUntilTurn || {}) },
  };

  const buckets: ActivatedLoreBuckets = {
    before_char: [],
    after_char: [],
    before_an: [],
    after_an: [],
    at_depth: [],
    traces: [],
    totalTokens: 0,
    updatedTimedState: nextTimedState,
    chatVariables: chatVars,
    globalVariables: globalVars,
    structuredVariables: structVars,
  };

  if (input.lorebooks.length === 0) {
    return buckets;
  }

  const maxDepth = input.lorebooks.reduce((m, b) => Math.max(m, b.scanDepth || 8), 8);
  const recentMessages = input.messages.slice(-maxDepth).map((m) => m.content);
  const baseHaystack = recentMessages.join('\n');

  const maxRec = input.lorebooks.reduce((m, b) => Math.max(m, b.maxRecursionSteps ?? 5), 0);

  const activatedById = new Map<string, Candidate>();
  let recursionPool = '';

  const tryActivateEntry = (
    book: Lorebook,
    entry: LorebookEntry,
    haystack: string,
    step: number,
  ): Candidate | null => {
    const uniqueId = `${book.id}:${entry.id}`;
    if (activatedById.has(uniqueId)) return null;
    if (!entry.enabled || !entry.content.trim()) return null;
    if (entry.delay > 0 && input.turnCount < entry.delay) return null;

    const cooldownUntil = nextTimedState.cooldownUntilTurn[uniqueId] ?? -1;
    if (input.turnCount <= cooldownUntil) return null;

    if (step > 0) {
      if (entry.excludeRecursion) return null;
      if (entry.delayUntilRecursion > 0 && step < entry.delayUntilRecursion) return null;
    }

    const cs = entry.caseSensitive ?? book.caseSensitive;
    const ww = entry.matchWholeWords ?? book.matchWholeWords;

    const stickyUntil = nextTimedState.stickyUntilTurn[uniqueId] ?? -1;
    const isStickyActive = input.turnCount <= stickyUntil;

    let matchedKey = '';
    if (entry.constant) {
      matchedKey = '[constant]';
    } else if (isStickyActive) {
      matchedKey = '[sticky]';
    } else {
      const hit = findMatchingKey(haystack, entry.keys, cs, ww);
      if (!hit) return null;
      if (!passesSecondaryLogic(haystack, entry, cs, ww)) return null;
      matchedKey = hit;
    }

    if (entry.useProbability && entry.probability < 100 && !isStickyActive && !entry.constant) {
      if (rng() * 100 >= entry.probability) return null;
    }

    let expandedContent = entry.content;
    if (input.macroCtx) {
      const res = expandMacros(entry.content, {
        ...input.macroCtx,
        chatVariables: chatVars,
        globalVariables: globalVars,
      });
      expandedContent = res.text;
      chatVars = res.chatVariables;
      globalVars = res.globalVariables;
    }
    if (expandedContent.includes('<%')) {
      const ejsRes = evaluateEjsTemplate(expandedContent, {
        charName: input.macroCtx?.charName,
        userName: input.macroCtx?.userName,
        personaDescription: input.macroCtx?.personaDescription,
        charDescription: input.macroCtx?.charDescription,
        charPersonality: input.macroCtx?.charPersonality,
        scenario: input.macroCtx?.scenario,
        lastMessage: input.macroCtx?.lastMessage,
        lastUserMessage: input.macroCtx?.lastUserMessage,
        lastCharMessage: input.macroCtx?.lastCharMessage,
        chatVariables: chatVars,
        globalVariables: globalVars,
        structuredVariables: structVars,
        lorebooks: input.lorebooks,
      });
      expandedContent = ejsRes.text;
      chatVars = ejsRes.chatVariables;
      globalVars = ejsRes.globalVariables;
      structVars = ejsRes.structuredVariables;
    }

    const candidate: Candidate = {
      book,
      entry,
      matchedKey,
      recursionStep: step,
      expandedContent,
      tokens: countTokens(expandedContent),
    };
    activatedById.set(uniqueId, candidate);
    return candidate;
  };

  // Pass 0: primary scan against chat history
  const newlyActivated: Candidate[] = [];
  for (const book of input.lorebooks) {
    const bookDepth = Math.max(1, book.scanDepth || 8);
    const bookHaystack = input.messages
      .slice(-bookDepth)
      .map((m) => m.content)
      .join('\n');
    for (const entry of book.entries) {
      const c = tryActivateEntry(book, entry, bookHaystack || baseHaystack, 0);
      if (c) newlyActivated.push(c);
    }
  }

  // Passes 1..maxRec: recursive scan
  let frontier = newlyActivated;
  for (let step = 1; step <= maxRec && frontier.length > 0; step++) {
    const addText = frontier
      .filter((c) => !c.entry.preventRecursion)
      .map((c) => c.expandedContent)
      .join('\n');
    if (!addText.trim()) break;
    recursionPool = `${recursionPool}\n${addText}`;
    const nextFrontier: Candidate[] = [];
    for (const book of input.lorebooks) {
      for (const entry of book.entries) {
        const c = tryActivateEntry(book, entry, recursionPool, step);
        if (c) nextFrontier.push(c);
      }
    }
    frontier = nextFrontier;
  }

  // Resolve inclusion groups (pick one winner per non-empty group by weight)
  const grouped = new Map<string, Candidate[]>();
  const ungrouped: Candidate[] = [];
  for (const c of activatedById.values()) {
    const g = c.entry.group.trim();
    if (!g) {
      ungrouped.push(c);
    } else {
      const arr = grouped.get(g) ?? [];
      arr.push(c);
      grouped.set(g, arr);
    }
  }

  const groupWinners: Candidate[] = [...ungrouped];
  for (const members of grouped.values()) {
    if (members.length === 1) {
      groupWinners.push(members[0]);
      continue;
    }
    const totalWeight = members.reduce((sum, m) => sum + Math.max(1, m.entry.groupWeight || 1), 0);
    let roll = rng() * totalWeight;
    let chosen = members[0];
    for (const m of members) {
      roll -= Math.max(1, m.entry.groupWeight || 1);
      if (roll <= 0) {
        chosen = m;
        break;
      }
    }
    groupWinners.push(chosen);
  }

  // Priority sort: higher order = higher priority
  groupWinners.sort((a, b) => b.entry.order - a.entry.order || a.entry.uid - b.entry.uid);

  // Enforce global budget cap (max of active books' budgetCap; 0 means unlimited)
  const budgetCap = input.lorebooks.reduce((max, b) => Math.max(max, b.budgetCap || 0), 0);
  const selected: Candidate[] = [];
  let usedTokens = 0;
  for (const c of groupWinners) {
    if (budgetCap > 0 && usedTokens + c.tokens > budgetCap) {
      continue;
    }
    usedTokens += c.tokens;
    selected.push(c);

    const uniqueId = `${c.book.id}:${c.entry.id}`;
    if (c.entry.sticky > 0 && (nextTimedState.stickyUntilTurn[uniqueId] ?? -1) < input.turnCount) {
      nextTimedState.stickyUntilTurn[uniqueId] = input.turnCount + c.entry.sticky;
    }
    if (c.entry.cooldown > 0) {
      const stickyEnd = nextTimedState.stickyUntilTurn[uniqueId] ?? input.turnCount;
      if (input.turnCount >= stickyEnd) {
        nextTimedState.cooldownUntilTurn[uniqueId] = input.turnCount + c.entry.cooldown;
      }
    }
  }

  // Output order within each placement bucket: ascending insertion order (smaller order first, larger closer to prompt end)
  selected.sort((a, b) => a.entry.order - b.entry.order || a.entry.uid - b.entry.uid);

  for (const c of selected) {
    const pos: LorePlacement = c.entry.position;
    if (pos === 'before_char') buckets.before_char.push(c.expandedContent);
    else if (pos === 'after_char') buckets.after_char.push(c.expandedContent);
    else if (pos === 'before_an') buckets.before_an.push(c.expandedContent);
    else if (pos === 'after_an') buckets.after_an.push(c.expandedContent);
    else if (pos === 'at_depth') {
      buckets.at_depth.push({
        depth: Math.max(0, c.entry.depth),
        role: c.entry.role,
        order: c.entry.order,
        content: c.expandedContent,
        title: c.entry.title,
      });
    }

    buckets.traces.push({
      lorebookId: c.book.id,
      lorebookName: c.book.name,
      entryId: c.entry.id,
      entryTitle: c.entry.title,
      matchedKey: c.matchedKey,
      recursionStep: c.recursionStep,
      tokens: c.tokens,
      position: pos,
      depth: c.entry.depth,
      role: c.entry.role,
    });
  }

  buckets.totalTokens = usedTokens;
  buckets.chatVariables = chatVars;
  buckets.globalVariables = globalVars;
  buckets.structuredVariables = structVars;
  return buckets;
}
