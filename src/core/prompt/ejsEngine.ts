import {
  MVU_FLAT_SNAPSHOT_KEY,
  deepClone,
  extractStructuredState,
  getByPath,
  hasByPath,
  isPlainObject,
  parseFlatValue,
  serializeFlatValue,
  serializeStructuredToFlat,
  setByPath,
  unsetByPath,
  type MvuState,
} from '../mvu/mvuEngine.ts';
import type { Lorebook } from '../types.ts';

export type EjsVarScope = 'chat' | 'global' | 'message';

export interface EjsVarOptions {
  defaults?: unknown;
  scope?: EjsVarScope;
}

export interface EjsEvalContext {
  charName?: string;
  userName?: string;
  personaDescription?: string;
  charDescription?: string;
  charPersonality?: string;
  scenario?: string;
  lastMessage?: string;
  lastUserMessage?: string;
  lastCharMessage?: string;
  chatVariables?: Record<string, string>;
  globalVariables?: Record<string, string>;
  messageVariables?: Record<string, string>;
  structuredVariables?: MvuState;
  lorebooks?: Lorebook[];
  extra?: Record<string, unknown>;
}

export interface EjsEvalResult {
  text: string;
  chatVariables: Record<string, string>;
  globalVariables: Record<string, string>;
  messageVariables: Record<string, string>;
  structuredVariables: MvuState;
  errors: string[];
}

export interface EjsLodashLite {
  get: (obj: unknown, path: string, defaultValue?: unknown) => unknown;
  set: <T extends Record<string, unknown>>(obj: T, path: string, value: unknown) => T;
  has: (obj: unknown, path: string) => boolean;
  unset: (obj: unknown, path: string) => boolean;
  assign: <T extends Record<string, unknown>>(target: T, ...sources: Array<Record<string, unknown> | undefined>) => T;
  merge: <T extends Record<string, unknown>>(target: T, ...sources: Array<Record<string, unknown> | undefined>) => T;
  cloneDeep: <T>(val: T) => T;
  clamp: (num: number, lower: number, upper?: number) => number;
  sum: (arr: unknown[]) => number;
  pick: (obj: unknown, keys: string[] | string, ...rest: string[]) => Record<string, unknown>;
  omit: (obj: unknown, keys: string[] | string, ...rest: string[]) => Record<string, unknown>;
  isEmpty: (val: unknown) => boolean;
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createLodashLite(): EjsLodashLite {
  const mergeInto = (target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> => {
    for (const [k, v] of Object.entries(source)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (isPlainObject(v) && isPlainObject(target[k])) {
        mergeInto(target[k] as Record<string, unknown>, v);
      } else {
        target[k] = deepClone(v);
      }
    }
    return target;
  };

  return {
    get: (obj, path, defaultValue) => {
      if (obj === null || typeof obj !== 'object') return defaultValue;
      return getByPath(obj as MvuState, path, defaultValue);
    },
    set: (obj, path, value) => {
      if (obj === null || typeof obj !== 'object') return obj;
      setByPath(obj as MvuState, path, value);
      return obj;
    },
    has: (obj, path) => {
      if (obj === null || typeof obj !== 'object') return false;
      return hasByPath(obj as MvuState, path);
    },
    unset: (obj, path) => {
      if (obj === null || typeof obj !== 'object') return false;
      return unsetByPath(obj as MvuState, path);
    },
    assign: (target, ...sources) => {
      if (target === null || typeof target !== 'object') return target;
      for (const src of sources) {
        if (src && typeof src === 'object') {
          Object.assign(target, src);
        }
      }
      return target;
    },
    merge: (target, ...sources) => {
      if (!isPlainObject(target)) return target;
      for (const src of sources) {
        if (isPlainObject(src)) {
          mergeInto(target, src);
        }
      }
      return target;
    },
    cloneDeep: (val) => deepClone(val),
    clamp: (num, lower, upper) => {
      if (upper === undefined) {
        return Math.min(num, lower);
      }
      const lo = Math.min(lower, upper);
      const hi = Math.max(lower, upper);
      return Math.min(Math.max(num, lo), hi);
    },
    sum: (arr) => {
      if (!Array.isArray(arr)) return 0;
      let total = 0;
      for (const item of arr) {
        const n = typeof item === 'number' ? item : Number(item);
        if (Number.isFinite(n)) total += n;
      }
      return total;
    },
    pick: (obj, keys, ...rest) => {
      const result: Record<string, unknown> = {};
      if (!obj || typeof obj !== 'object') return result;
      const list = Array.isArray(keys) ? keys : [keys, ...rest];
      const rec = obj as Record<string, unknown>;
      for (const k of list) {
        if (Object.prototype.hasOwnProperty.call(rec, k)) {
          result[k] = rec[k];
        }
      }
      return result;
    },
    omit: (obj, keys, ...rest) => {
      const result: Record<string, unknown> = {};
      if (!obj || typeof obj !== 'object') return result;
      const drop = new Set(Array.isArray(keys) ? keys : [keys, ...rest]);
      for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        if (!drop.has(k)) {
          result[k] = v;
        }
      }
      return result;
    },
    isEmpty: (val) => {
      if (val === null || val === undefined) return true;
      if (typeof val === 'string' || Array.isArray(val)) return val.length === 0;
      if (val instanceof Map || val instanceof Set) return val.size === 0;
      if (typeof val === 'object') return Object.keys(val).length === 0;
      return false;
    },
  };
}

const _ = createLodashLite();

type TokenKind = 'text' | 'code' | 'escaped' | 'unescaped' | 'comment';

interface EjsToken {
  kind: TokenKind;
  content: string;
}

/**
 * Find the closing `%>` / `-%>` / `_%>` outside JS string literals and comments.
 */
function findTagClose(
  template: string,
  startIdx: number,
): { closeIdx: number; closeLen: number; trimMode: 'none' | 'newline' | 'all' } | null {
  let i = startIdx;
  const len = template.length;
  let quote: string | null = null;

  while (i < len) {
    const ch = template[i];

    if (quote) {
      if (ch === '\\' && i + 1 < len) {
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i++;
      continue;
    }

    if (ch === '/' && template[i + 1] === '/') {
      i += 2;
      while (i < len && template[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && template[i + 1] === '*') {
      i += 2;
      while (i < len && !(template[i] === '*' && template[i + 1] === '/')) i++;
      if (i < len) i += 2;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      i++;
      continue;
    }

    if (ch === '-' && template[i + 1] === '%' && template[i + 2] === '>') {
      return { closeIdx: i, closeLen: 3, trimMode: 'newline' };
    }
    if (ch === '_' && template[i + 1] === '%' && template[i + 2] === '>') {
      return { closeIdx: i, closeLen: 3, trimMode: 'all' };
    }
    if (ch === '%' && template[i + 1] === '>') {
      return { closeIdx: i, closeLen: 2, trimMode: 'none' };
    }

    i++;
  }

  return null;
}

function tokenizeEjs(template: string): EjsToken[] {
  const tokens: EjsToken[] = [];
  let i = 0;
  const len = template.length;

  const pushText = (txt: string) => {
    if (!txt) return;
    const normalized = txt.replace(/%%>/g, '%>');
    const last = tokens[tokens.length - 1];
    if (last && last.kind === 'text') {
      last.content += normalized;
    } else {
      tokens.push({ kind: 'text', content: normalized });
    }
  };

  while (i < len) {
    const openIdx = template.indexOf('<%', i);
    if (openIdx === -1) {
      pushText(template.slice(i));
      break;
    }

    // Literal `<%%`
    if (template[openIdx + 2] === '%') {
      pushText(template.slice(i, openIdx) + '<%');
      i = openIdx + 3;
      continue;
    }

    let beforeText = template.slice(i, openIdx);
    const mod = template[openIdx + 2];
    let kind: TokenKind = 'code';
    let codeStart = openIdx + 2;

    if (mod === '=') {
      kind = 'escaped';
      codeStart = openIdx + 3;
    } else if (mod === '-') {
      kind = 'unescaped';
      codeStart = openIdx + 3;
    } else if (mod === '#') {
      kind = 'comment';
      codeStart = openIdx + 3;
    } else if (mod === '_') {
      kind = 'code';
      codeStart = openIdx + 3;
      beforeText = beforeText.replace(/[ \t]+$/, '');
    }

    pushText(beforeText);

    const close = findTagClose(template, codeStart);
    if (!close) {
      throw new Error(`Unclosed EJS tag starting at index ${openIdx}`);
    }

    const inner = template.slice(codeStart, close.closeIdx);
    if (kind !== 'comment') {
      tokens.push({ kind, content: inner });
    }

    i = close.closeIdx + close.closeLen;

    if (close.trimMode === 'newline') {
      const m = /^[ \t]*\r?\n/.exec(template.slice(i));
      if (m) {
        i += m[0].length;
      }
    } else if (close.trimMode === 'all') {
      const m = /^\s+/.exec(template.slice(i));
      if (m) {
        i += m[0].length;
      }
    }
  }

  return tokens;
}

type CompiledEjsFn = (
  ctx: Record<string, unknown>,
  esc: (val: unknown) => string,
  raw: (val: unknown) => string,
) => string;

function compileEjs(template: string): CompiledEjsFn {
  const tokens = tokenizeEjs(template);
  const lines: string[] = ['var __out = [];', 'with (__ctx) {'];

  for (const tok of tokens) {
    if (tok.kind === 'text') {
      lines.push(`__out.push(${JSON.stringify(tok.content)});`);
    } else if (tok.kind === 'escaped') {
      lines.push(`__out.push(__esc(${tok.content.trim()}));`);
    } else if (tok.kind === 'unescaped') {
      lines.push(`__out.push(__raw(${tok.content.trim()}));`);
    } else if (tok.kind === 'code') {
      lines.push(`${tok.content}\n`);
    }
  }

  lines.push('}');
  lines.push('return __out.join("");');

  const body = lines.join('\n');
  return new Function('__ctx', '__esc', '__raw', body) as CompiledEjsFn;
}

function lookupLoreEntry(
  lorebooks: Lorebook[],
  bookOrEntryName: string,
  maybeEntryName?: string,
): string {
  if (!Array.isArray(lorebooks) || lorebooks.length === 0) return '';

  const matchTitle = (entryTitle: string, entryId: string, uid: number, query: string): boolean =>
    entryTitle === query ||
    entryId === query ||
    String(uid) === query;

  const matchTitleLoose = (entryTitle: string, query: string): boolean =>
    entryTitle.trim().toLowerCase() === query.trim().toLowerCase();

  if (maybeEntryName !== undefined) {
    const book =
      lorebooks.find((b) => b.name === bookOrEntryName || b.id === bookOrEntryName) ??
      lorebooks.find((b) => b.name.trim().toLowerCase() === bookOrEntryName.trim().toLowerCase());
    if (!book) return '';

    const exact = book.entries.find((e) =>
      matchTitle(e.title, e.id, e.uid, maybeEntryName),
    );
    if (exact) return exact.content;

    const loose = book.entries.find((e) => matchTitleLoose(e.title, maybeEntryName));
    return loose ? loose.content : '';
  }

  for (const book of lorebooks) {
    const exact = book.entries.find((e) =>
      matchTitle(e.title, e.id, e.uid, bookOrEntryName),
    );
    if (exact) return exact.content;
  }
  for (const book of lorebooks) {
    const loose = book.entries.find((e) => matchTitleLoose(e.title, bookOrEntryName));
    if (loose) return loose.content;
  }
  return '';
}

export function evaluateEjsTemplate(template: string, ctx: EjsEvalContext = {}): EjsEvalResult {
  const initialChatVars: Record<string, string> = { ...(ctx.chatVariables ?? {}) };
  const initialGlobalVars: Record<string, string> = { ...(ctx.globalVariables ?? {}) };
  const initialMessageVars: Record<string, string> = { ...(ctx.messageVariables ?? {}) };
  const structuredVariables = extractStructuredState(initialChatVars, ctx.structuredVariables);

  if (!template || !template.includes('<%')) {
    return {
      text: template ?? '',
      chatVariables: initialChatVars,
      globalVariables: initialGlobalVars,
      messageVariables: initialMessageVars,
      structuredVariables,
      errors: [],
    };
  }

  const chatVariables = { ...initialChatVars };
  const globalVariables = { ...initialGlobalVars };
  const messageVariables = { ...initialMessageVars };
  let structuredDirty = false;

  const syncSnapshot = () => {
    if (structuredDirty) {
      const synced = serializeStructuredToFlat(structuredVariables, chatVariables);
      for (const [k, v] of Object.entries(synced)) {
        chatVariables[k] = v;
      }
    }
  };

  let variablesViewRef: Record<string, unknown> | null = null;

  const getvar = (key: string, opts?: EjsVarOptions): unknown => {
    const scope = opts?.scope ?? 'chat';
    if (scope === 'global') {
      if (Object.prototype.hasOwnProperty.call(globalVariables, key)) {
        return parseFlatValue(globalVariables[key]);
      }
      return opts?.defaults !== undefined ? opts.defaults : '';
    }
    if (scope === 'message') {
      if (Object.prototype.hasOwnProperty.call(messageVariables, key)) {
        return parseFlatValue(messageVariables[key]);
      }
      return opts?.defaults !== undefined ? opts.defaults : '';
    }

    const fromStruct = getByPath(structuredVariables, key);
    if (fromStruct !== undefined) {
      return fromStruct;
    }

    if (
      key !== MVU_FLAT_SNAPSHOT_KEY &&
      Object.prototype.hasOwnProperty.call(chatVariables, key)
    ) {
      return parseFlatValue(chatVariables[key]);
    }

    return opts?.defaults !== undefined ? opts.defaults : '';
  };

  const setvar = (key: string, val: unknown, opts?: { scope?: EjsVarScope }): string => {
    const scope = opts?.scope ?? 'chat';
    if (scope === 'global') {
      globalVariables[key] = serializeFlatValue(val);
      return '';
    }
    if (scope === 'message') {
      messageVariables[key] = serializeFlatValue(val);
      return '';
    }

    setByPath(structuredVariables, key, deepClone(val));
    structuredDirty = true;
    chatVariables[key] = serializeFlatValue(val);
    if (variablesViewRef && !key.includes('.') && !key.includes('[')) {
      variablesViewRef[key] = deepClone(val);
    }
    syncSnapshot();
    return '';
  };

  const addvar = (key: string, delta: unknown, opts?: { scope?: EjsVarScope }): unknown => {
    const cur = getvar(key, { scope: opts?.scope });
    let nextVal: unknown;
    if (typeof delta === 'number') {
      const baseNum = cur === '' || cur === undefined || cur === null ? 0 : Number(cur);
      nextVal = (Number.isFinite(baseNum) ? baseNum : 0) + delta;
    } else if (Array.isArray(cur)) {
      nextVal = [...cur, deepClone(delta)];
    } else {
      nextVal = `${cur === undefined || cur === null ? '' : String(cur)}${String(delta)}`;
    }
    setvar(key, nextVal, opts);
    return nextVal;
  };

  const incvar = (key: string, opts?: { scope?: EjsVarScope }): number => {
    const res = addvar(key, 1, opts);
    return typeof res === 'number' ? res : Number(res) || 0;
  };

  const decvar = (key: string, opts?: { scope?: EjsVarScope }): number => {
    const res = addvar(key, -1, opts);
    return typeof res === 'number' ? res : Number(res) || 0;
  };

  const delvar = (key: string, opts?: { scope?: EjsVarScope }): string => {
    const scope = opts?.scope ?? 'chat';
    if (scope === 'global') {
      delete globalVariables[key];
      return '';
    }
    if (scope === 'message') {
      delete messageVariables[key];
      return '';
    }
    unsetByPath(structuredVariables, key);
    structuredDirty = true;
    delete chatVariables[key];
    delete chatVariables[`stat_data.${key}`];
    if (variablesViewRef) {
      delete variablesViewRef[key];
    }
    syncSnapshot();
    return '';
  };

  const getglobalvar = (key: string, opts?: { defaults?: unknown }): unknown =>
    getvar(key, { ...opts, scope: 'global' });

  const setglobalvar = (key: string, val: unknown): string =>
    setvar(key, val, { scope: 'global' });

  const getwi = (bookOrEntryName: string, maybeEntryName?: string): string =>
    lookupLoreEntry(ctx.lorebooks ?? [], bookOrEntryName, maybeEntryName);

  const statDataView = isPlainObject(structuredVariables.stat_data)
    ? (structuredVariables.stat_data as Record<string, unknown>)
    : structuredVariables;

  const buildVariablesView = (): Record<string, unknown> => {
    const view: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(chatVariables)) {
      if (k === MVU_FLAT_SNAPSHOT_KEY) continue;
      view[k] = parseFlatValue(v);
    }
    Object.assign(view, statDataView);
    return view;
  };

  variablesViewRef = buildVariablesView();

  const evalScope: Record<string, unknown> = {
    ...(ctx.extra ?? {}),
    char: ctx.charName ?? '',
    user: ctx.userName ?? '',
    persona: ctx.personaDescription ?? '',
    description: ctx.charDescription ?? '',
    personality: ctx.charPersonality ?? '',
    scenario: ctx.scenario ?? '',
    lastMessage: ctx.lastMessage ?? '',
    lastUserMessage: ctx.lastUserMessage ?? '',
    lastCharMessage: ctx.lastCharMessage ?? '',
    variables: variablesViewRef,
    stat_data: statDataView,
    getvar,
    setvar,
    addvar,
    incvar,
    decvar,
    delvar,
    getglobalvar,
    setglobalvar,
    getwi,
    _,
    // Shadow Node/Browser ambient globals for safer evaluation
    process: undefined,
    require: undefined,
    module: undefined,
    exports: undefined,
    globalThis: undefined,
    window: undefined,
    document: undefined,
    fetch: undefined,
  };

  const esc = (val: unknown): string =>
    val === undefined || val === null ? '' : escapeHtml(String(val));
  const raw = (val: unknown): string =>
    val === undefined || val === null ? '' : String(val);

  const errors: string[] = [];
  let text = template;
  const beforeStructJson = JSON.stringify(structuredVariables);

  try {
    const fn = compileEjs(template);
    const rendered = fn(evalScope, esc, raw);
    text = typeof rendered === 'string' ? rendered : String(rendered ?? '');
    if (!structuredDirty && JSON.stringify(structuredVariables) !== beforeStructJson) {
      structuredDirty = true;
      syncSnapshot();
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    errors.push(message);
    text = template;
  }

  return {
    text,
    chatVariables,
    globalVariables,
    messageVariables,
    structuredVariables,
    errors,
  };
}
