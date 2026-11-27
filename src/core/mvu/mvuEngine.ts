import { load as parseYaml } from 'js-yaml';
import type { Lorebook } from '../types.ts';

export type MvuState = Record<string, unknown>;

export type MvuPatchOp =
  | 'set'
  | 'insert'
  | 'assign'
  | 'add'
  | 'unset'
  | 'delete'
  | 'remove'
  | 'replace';

export interface MvuAppliedPatch {
  op: MvuPatchOp;
  path: string;
  value?: unknown;
  previousValue?: unknown;
  key?: string | number;
  source?: 'update_variable' | 'json_patch';
}

export interface MvuApplyResult {
  nextState: MvuState;
  patches: MvuAppliedPatch[];
  cleanedText: string;
}

export const MVU_FLAT_SNAPSHOT_KEY = '__mvu_stat_data__';

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function deepClone<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepClone(item)) as unknown as T;
  }
  if (value instanceof Date) {
    return new Date(value.getTime()) as unknown as T;
  }
  if (value instanceof RegExp) {
    return new RegExp(value.source, value.flags) as unknown as T;
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_SEGMENTS.has(k)) continue;
    copy[k] = deepClone(v);
  }
  return copy as T;
}

export type PathSegment = string | number;

/**
 * Parse a dot/bracket path such as `'stat_data.主角.生命值'` or `'背包[0].数量'`.
 */
export function parsePath(rawPath: string): PathSegment[] {
  const path = String(rawPath ?? '').trim();
  if (!path) return [];

  const segments: PathSegment[] = [];
  let i = 0;
  const len = path.length;

  while (i < len) {
    if (path[i] === '.') {
      i++;
      continue;
    }

    if (path[i] === '[') {
      i++;
      while (i < len && /\s/.test(path[i])) i++;
      if (i >= len) break;

      const q = path[i];
      if (q === "'" || q === '"') {
        i++;
        let key = '';
        while (i < len && path[i] !== q) {
          if (path[i] === '\\' && i + 1 < len) {
            i++;
          }
          key += path[i];
          i++;
        }
        if (i < len && path[i] === q) i++;
        while (i < len && path[i] !== ']') i++;
        if (i < len && path[i] === ']') i++;
        segments.push(key);
      } else {
        let token = '';
        while (i < len && path[i] !== ']') {
          token += path[i];
          i++;
        }
        if (i < len && path[i] === ']') i++;
        const trimmed = token.trim();
        if (/^\d+$/.test(trimmed)) {
          segments.push(Number.parseInt(trimmed, 10));
        } else if (trimmed.length > 0) {
          segments.push(trimmed);
        }
      }
      continue;
    }

    let ident = '';
    while (i < len && path[i] !== '.' && path[i] !== '[') {
      ident += path[i];
      i++;
    }
    const trimmed = ident.trim();
    if (trimmed.length > 0) {
      segments.push(trimmed);
    }
  }

  return segments.filter((seg) => !FORBIDDEN_SEGMENTS.has(String(seg)));
}

function getAtSegments(root: unknown, segments: PathSegment[]): { found: boolean; value: unknown } {
  let cur: unknown = root;
  for (const seg of segments) {
    if (cur === null || typeof cur !== 'object') {
      return { found: false, value: undefined };
    }
    if (Array.isArray(cur)) {
      const idx = typeof seg === 'number' ? seg : /^\d+$/.test(seg) ? Number.parseInt(seg, 10) : -1;
      if (idx < 0 || idx >= cur.length) {
        return { found: false, value: undefined };
      }
      cur = cur[idx];
    } else {
      const rec = cur as Record<string, unknown>;
      const key = String(seg);
      if (!Object.prototype.hasOwnProperty.call(rec, key)) {
        return { found: false, value: undefined };
      }
      cur = rec[key];
    }
  }
  return { found: true, value: cur };
}

function shouldPreferStatData(root: MvuState, segments: PathSegment[]): boolean {
  if (!isPlainObject(root.stat_data)) return false;
  if (segments.length === 0) return false;
  return segments[0] !== 'stat_data';
}

function resolveTargetRootAndSegments(
  root: MvuState,
  path: string,
  forRead: boolean,
): { targetRoot: Record<string, unknown>; segments: PathSegment[] } {
  const segments = parsePath(path);
  if (shouldPreferStatData(root, segments)) {
    const statData = root.stat_data as Record<string, unknown>;
    if (!forRead) {
      return { targetRoot: statData, segments };
    }
    const inStat = getAtSegments(statData, segments);
    if (inStat.found) {
      return { targetRoot: statData, segments };
    }
  }
  return { targetRoot: root, segments };
}

export function getByPath(root: MvuState, path: string, defaultValue?: unknown): unknown {
  if (!root || typeof root !== 'object') return defaultValue;
  const segments = parsePath(path);
  if (segments.length === 0) return root;

  if (shouldPreferStatData(root, segments)) {
    const inStat = getAtSegments(root.stat_data, segments);
    if (inStat.found) {
      return inStat.value === undefined ? defaultValue : inStat.value;
    }
  }

  const inRoot = getAtSegments(root, segments);
  if (!inRoot.found || inRoot.value === undefined) {
    return defaultValue;
  }
  return inRoot.value;
}

export function hasByPath(root: MvuState, path: string): boolean {
  if (!root || typeof root !== 'object') return false;
  const segments = parsePath(path);
  if (segments.length === 0) return true;

  if (shouldPreferStatData(root, segments)) {
    if (getAtSegments(root.stat_data, segments).found) {
      return true;
    }
  }
  return getAtSegments(root, segments).found;
}

function ensureContainerChain(
  targetRoot: Record<string, unknown>,
  segments: PathSegment[],
): { parent: Record<string, unknown> | unknown[]; lastSeg: PathSegment } | null {
  if (segments.length === 0) return null;
  let cur: Record<string, unknown> | unknown[] = targetRoot;

  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    const nextSeg = segments[i + 1];
    const wantArray = typeof nextSeg === 'number';

    if (Array.isArray(cur)) {
      const idx = typeof seg === 'number' ? seg : Number.parseInt(String(seg), 10);
      if (!Number.isInteger(idx) || idx < 0) return null;
      if (cur[idx] === null || typeof cur[idx] !== 'object') {
        cur[idx] = wantArray ? [] : {};
      } else if (wantArray && !Array.isArray(cur[idx])) {
        cur[idx] = [];
      } else if (!wantArray && Array.isArray(cur[idx])) {
        cur[idx] = {};
      }
      cur = cur[idx] as Record<string, unknown> | unknown[];
    } else {
      const key = String(seg);
      if (FORBIDDEN_SEGMENTS.has(key)) return null;
      const existing = cur[key];
      if (existing === null || typeof existing !== 'object') {
        cur[key] = wantArray ? [] : {};
      } else if (wantArray && !Array.isArray(existing)) {
        cur[key] = [];
      } else if (!wantArray && Array.isArray(existing)) {
        cur[key] = {};
      }
      cur = cur[key] as Record<string, unknown> | unknown[];
    }
  }

  return { parent: cur, lastSeg: segments[segments.length - 1] };
}

export function setByPath(root: MvuState, path: string, value: unknown): MvuState {
  const { targetRoot, segments } = resolveTargetRootAndSegments(root, path, false);
  if (segments.length === 0) {
    if (isPlainObject(value)) {
      Object.assign(root, deepClone(value));
    }
    return root;
  }

  const chain = ensureContainerChain(targetRoot, segments);
  if (!chain) return root;

  const { parent, lastSeg } = chain;
  const cloned = deepClone(value);

  if (Array.isArray(parent)) {
    const idx = typeof lastSeg === 'number' ? lastSeg : Number.parseInt(String(lastSeg), 10);
    if (Number.isInteger(idx) && idx >= 0) {
      parent[idx] = cloned;
    }
  } else {
    const key = String(lastSeg);
    if (!FORBIDDEN_SEGMENTS.has(key)) {
      parent[key] = cloned;
    }
  }

  return root;
}

export function insertByPath(
  root: MvuState,
  path: string,
  keyOrValue: unknown,
  ...rest: unknown[]
): MvuState {
  const hasThirdArg = rest.length > 0;
  const maybeValue = rest[0];

  const existing = getByPath(root, path);

  if (hasThirdArg) {
    // 3-arg form: insert(path, key, value)
    if (Array.isArray(existing)) {
      if (typeof keyOrValue === 'number' && Number.isInteger(keyOrValue) && keyOrValue >= 0) {
        existing.splice(keyOrValue, 0, deepClone(maybeValue));
      } else if (keyOrValue === '-') {
        existing.push(deepClone(maybeValue));
      } else {
        existing.push(deepClone(maybeValue));
      }
      return root;
    }

    if (isPlainObject(existing)) {
      const key = String(keyOrValue);
      if (!FORBIDDEN_SEGMENTS.has(key)) {
        existing[key] = deepClone(maybeValue);
      }
      return root;
    }

    const created: Record<string, unknown> = {};
    const key = String(keyOrValue);
    if (!FORBIDDEN_SEGMENTS.has(key)) {
      created[key] = deepClone(maybeValue);
    }
    setByPath(root, path, created);
    return root;
  }

  // 2-arg form: insert(path, valueOrPartialObj)
  if (Array.isArray(existing)) {
    existing.push(deepClone(keyOrValue));
    return root;
  }

  if (isPlainObject(existing)) {
    if (isPlainObject(keyOrValue)) {
      for (const [k, v] of Object.entries(keyOrValue)) {
        if (!FORBIDDEN_SEGMENTS.has(k)) {
          existing[k] = deepClone(v);
        }
      }
    }
    return root;
  }

  // Target path did not exist yet
  if (isPlainObject(keyOrValue)) {
    setByPath(root, path, deepClone(keyOrValue));
  } else {
    setByPath(root, path, [deepClone(keyOrValue)]);
  }
  return root;
}

function getParentForUnset(
  root: MvuState,
  path: string,
): { parent: Record<string, unknown> | unknown[]; lastSeg: PathSegment } | null {
  const segments = parsePath(path);
  if (segments.length === 0) return null;

  const tryLocate = (base: Record<string, unknown>): { parent: Record<string, unknown> | unknown[]; lastSeg: PathSegment } | null => {
    if (segments.length === 1) {
      return { parent: base, lastSeg: segments[0] };
    }
    const parentLookup = getAtSegments(base, segments.slice(0, -1));
    if (!parentLookup.found || parentLookup.value === null || typeof parentLookup.value !== 'object') {
      return null;
    }
    return {
      parent: parentLookup.value as Record<string, unknown> | unknown[],
      lastSeg: segments[segments.length - 1],
    };
  };

  if (shouldPreferStatData(root, segments)) {
    const inStat = tryLocate(root.stat_data as Record<string, unknown>);
    if (inStat) {
      const { parent, lastSeg } = inStat;
      if (Array.isArray(parent)) {
        const idx = typeof lastSeg === 'number' ? lastSeg : Number.parseInt(String(lastSeg), 10);
        if (Number.isInteger(idx) && idx >= 0 && idx < parent.length) return inStat;
      } else if (Object.prototype.hasOwnProperty.call(parent, String(lastSeg))) {
        return inStat;
      }
    }
  }

  return tryLocate(root);
}

export function unsetByPath(root: MvuState, path: string, keyOrIndex?: unknown): boolean {
  if (keyOrIndex !== undefined) {
    const container = getByPath(root, path);
    if (Array.isArray(container)) {
      if (typeof keyOrIndex === 'number' && Number.isInteger(keyOrIndex) && keyOrIndex >= 0 && keyOrIndex < container.length) {
        container.splice(keyOrIndex, 1);
        return true;
      }
      if (typeof keyOrIndex === 'string' && /^\d+$/.test(keyOrIndex)) {
        const idx = Number.parseInt(keyOrIndex, 10);
        if (idx >= 0 && idx < container.length) {
          container.splice(idx, 1);
          return true;
        }
      }
      const targetSerialized = JSON.stringify(keyOrIndex);
      const idx = container.findIndex((item) => item === keyOrIndex || JSON.stringify(item) === targetSerialized);
      if (idx >= 0) {
        container.splice(idx, 1);
        return true;
      }
      return false;
    }

    if (isPlainObject(container)) {
      const key = String(keyOrIndex);
      if (FORBIDDEN_SEGMENTS.has(key)) return false;
      if (Object.prototype.hasOwnProperty.call(container, key)) {
        delete container[key];
        return true;
      }
      return false;
    }
    return false;
  }

  const located = getParentForUnset(root, path);
  if (!located) return false;
  const { parent, lastSeg } = located;

  if (Array.isArray(parent)) {
    const idx = typeof lastSeg === 'number' ? lastSeg : Number.parseInt(String(lastSeg), 10);
    if (Number.isInteger(idx) && idx >= 0 && idx < parent.length) {
      parent.splice(idx, 1);
      return true;
    }
    return false;
  }

  const key = String(lastSeg);
  if (FORBIDDEN_SEGMENTS.has(key)) return false;
  if (Object.prototype.hasOwnProperty.call(parent, key)) {
    delete parent[key];
    return true;
  }
  return false;
}

export function parseFlatValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === '') return '';
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return raw;
    }
  }
  return raw;
}

export function serializeFlatValue(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function flattenIntoRecord(
  obj: Record<string, unknown>,
  prefix: string,
  out: Record<string, string>,
  depth = 0,
): void {
  if (depth > 8) return;
  for (const [key, value] of Object.entries(obj)) {
    if (FORBIDDEN_SEGMENTS.has(key) || key === MVU_FLAT_SNAPSHOT_KEY) continue;
    const fullPath = prefix ? `${prefix}.${key}` : key;
    out[fullPath] = serializeFlatValue(value);
    if (isPlainObject(value)) {
      flattenIntoRecord(value, fullPath, out, depth + 1);
    }
  }
}

export function extractStructuredState(
  flatVars: Record<string, string>,
  structuredVars?: MvuState,
): MvuState {
  if (structuredVars !== undefined) {
    return deepClone(structuredVars);
  }

  const snapshotRaw = flatVars?.[MVU_FLAT_SNAPSHOT_KEY];
  if (typeof snapshotRaw === 'string' && snapshotRaw.trim().length > 0) {
    try {
      const parsed = JSON.parse(snapshotRaw) as unknown;
      if (isPlainObject(parsed)) {
        return deepClone(parsed);
      }
    } catch {
      // Fallback to flat key reconstruction below
    }
  }

  const result: MvuState = {};
  if (!flatVars) return result;

  for (const [key, rawVal] of Object.entries(flatVars)) {
    if (key === MVU_FLAT_SNAPSHOT_KEY || FORBIDDEN_SEGMENTS.has(key)) continue;
    const parsedVal = parseFlatValue(rawVal);
    if (key.includes('.') || key.includes('[')) {
      setByPath(result, key, parsedVal);
    } else {
      result[key] = parsedVal;
    }
  }

  return result;
}

export function serializeStructuredToFlat(
  structuredVars: MvuState,
  flatVars?: Record<string, string>,
): Record<string, string> {
  const next: Record<string, string> = { ...(flatVars ?? {}) };
  const snapshot = deepClone(structuredVars ?? {});
  next[MVU_FLAT_SNAPSHOT_KEY] = JSON.stringify(snapshot);

  if (isPlainObject(snapshot.stat_data)) {
    next.stat_data = JSON.stringify(snapshot.stat_data);
    flattenIntoRecord(snapshot.stat_data, '', next);
    flattenIntoRecord(snapshot.stat_data, 'stat_data', next);
  } else {
    flattenIntoRecord(snapshot, '', next);
  }

  return next;
}

// ---------- JS Literal / Argument / Statement Parser ----------

class LiteralParser {
  private readonly src: string;
  private pos = 0;

  constructor(src: string) {
    this.src = src;
  }

  private skipSpaceAndComments(): void {
    const s = this.src;
    while (this.pos < s.length) {
      const ch = s[this.pos];
      if (/\s/.test(ch)) {
        this.pos++;
        continue;
      }
      if (ch === '/' && s[this.pos + 1] === '/') {
        this.pos += 2;
        while (this.pos < s.length && s[this.pos] !== '\n') this.pos++;
        continue;
      }
      if (ch === '/' && s[this.pos + 1] === '*') {
        this.pos += 2;
        while (this.pos < s.length && !(s[this.pos] === '*' && s[this.pos + 1] === '/')) {
          this.pos++;
        }
        if (this.pos < s.length) this.pos += 2;
        continue;
      }
      break;
    }
  }

  public parse(): unknown {
    this.skipSpaceAndComments();
    if (this.pos >= this.src.length) return undefined;
    const value = this.parseValue();
    this.skipSpaceAndComments();
    if (this.pos < this.src.length) {
      throw new Error(`Unexpected trailing token at position ${this.pos}`);
    }
    return value;
  }

  private parseValue(): unknown {
    this.skipSpaceAndComments();
    if (this.pos >= this.src.length) {
      throw new Error('Unexpected end of input');
    }
    const ch = this.src[this.pos];

    if (ch === "'" || ch === '"' || ch === '`') {
      return this.parseString(ch);
    }
    if (ch === '{') {
      return this.parseObject();
    }
    if (ch === '[') {
      return this.parseArray();
    }
    if (ch === '-' || ch === '+' || ch === '.' || (ch >= '0' && ch <= '9')) {
      return this.parseNumberOrBare();
    }
    return this.parseKeywordOrIdentifier();
  }

  private parseString(quote: string): string {
    const s = this.src;
    this.pos++; // skip opening quote
    let out = '';
    while (this.pos < s.length) {
      const ch = s[this.pos];
      if (ch === quote) {
        this.pos++;
        return out;
      }
      if (ch === '\\') {
        this.pos++;
        if (this.pos >= s.length) break;
        const esc = s[this.pos++];
        switch (esc) {
          case 'n':
            out += '\n';
            break;
          case 'r':
            out += '\r';
            break;
          case 't':
            out += '\t';
            break;
          case 'b':
            out += '\b';
            break;
          case 'f':
            out += '\f';
            break;
          case '\\':
            out += '\\';
            break;
          case "'":
            out += "'";
            break;
          case '"':
            out += '"';
            break;
          case '`':
            out += '`';
            break;
          case 'u': {
            const hex = s.slice(this.pos, this.pos + 4);
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
              out += String.fromCharCode(Number.parseInt(hex, 16));
              this.pos += 4;
            } else {
              out += 'u';
            }
            break;
          }
          case 'x': {
            const hex = s.slice(this.pos, this.pos + 2);
            if (/^[0-9a-fA-F]{2}$/.test(hex)) {
              out += String.fromCharCode(Number.parseInt(hex, 16));
              this.pos += 2;
            } else {
              out += 'x';
            }
            break;
          }
          default:
            out += esc;
            break;
        }
        continue;
      }
      out += ch;
      this.pos++;
    }
    throw new Error('Unterminated string literal');
  }

  private parseArray(): unknown[] {
    const s = this.src;
    this.pos++; // skip '['
    const arr: unknown[] = [];
    this.skipSpaceAndComments();
    while (this.pos < s.length && s[this.pos] !== ']') {
      arr.push(this.parseValue());
      this.skipSpaceAndComments();
      if (s[this.pos] === ',') {
        this.pos++;
        this.skipSpaceAndComments();
      } else {
        break;
      }
    }
    if (s[this.pos] !== ']') {
      throw new Error('Expected closing ]');
    }
    this.pos++;
    return arr;
  }

  private parseObject(): Record<string, unknown> {
    const s = this.src;
    this.pos++; // skip '{'
    const obj: Record<string, unknown> = {};
    this.skipSpaceAndComments();
    while (this.pos < s.length && s[this.pos] !== '}') {
      const key = this.parseObjectKey();
      this.skipSpaceAndComments();
      if (s[this.pos] !== ':') {
        throw new Error(`Expected ':' after key "${key}"`);
      }
      this.pos++;
      const val = this.parseValue();
      if (!FORBIDDEN_SEGMENTS.has(key)) {
        obj[key] = val;
      }
      this.skipSpaceAndComments();
      if (s[this.pos] === ',') {
        this.pos++;
        this.skipSpaceAndComments();
      } else {
        break;
      }
    }
    if (s[this.pos] !== '}') {
      throw new Error('Expected closing }');
    }
    this.pos++;
    return obj;
  }

  private parseObjectKey(): string {
    this.skipSpaceAndComments();
    const ch = this.src[this.pos];
    if (ch === "'" || ch === '"' || ch === '`') {
      return this.parseString(ch);
    }
    let key = '';
    while (this.pos < this.src.length) {
      const c = this.src[this.pos];
      if (c === ':' || /\s/.test(c) || c === ',' || c === '}') break;
      key += c;
      this.pos++;
    }
    if (!key) {
      throw new Error(`Expected object key at position ${this.pos}`);
    }
    return key;
  }

  private parseNumberOrBare(): unknown {
    const s = this.src;
    const start = this.pos;
    let token = '';
    while (this.pos < s.length) {
      const c = s[this.pos];
      if (/[0-9a-zA-Z_.+\-]/.test(c)) {
        token += c;
        this.pos++;
      } else {
        break;
      }
    }
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(token)) {
      const num = Number(token);
      if (Number.isFinite(num)) return num;
    }
    this.pos = start;
    throw new Error(`Invalid number literal: ${token}`);
  }

  private parseKeywordOrIdentifier(): unknown {
    const s = this.src;
    let ident = '';
    while (this.pos < s.length) {
      const c = s[this.pos];
      if (/\s/.test(c) || c === ',' || c === '}' || c === ']' || c === ':') break;
      ident += c;
      this.pos++;
    }
    if (ident === 'true') return true;
    if (ident === 'false') return false;
    if (ident === 'null') return null;
    if (ident === 'undefined') return undefined;
    if (ident === 'NaN') return Number.NaN;
    if (ident === 'Infinity') return Number.POSITIVE_INFINITY;
    throw new Error(`Unexpected identifier: ${ident}`);
  }
}

function parseArgumentLiteral(raw: string): unknown {
  const parser = new LiteralParser(raw);
  try {
    return parser.parse();
  } catch {
    return raw.trim();
  }
}

interface ParsedCall {
  method: 'set' | 'insert' | 'assign' | 'add' | 'unset' | 'delete' | 'remove';
  args: unknown[];
}

function stripCodeFences(block: string): string {
  return block
    .replace(/<\/?(?:Analyze|Analysis)\b[^>]*>[\s\S]*?<\/(?:Analyze|Analysis)>/gi, '')
    .replace(/^\s*```[a-zA-Z0-9_-]*\s*$/gm, '')
    .trim();
}

function splitCallArguments(src: string, openParenIdx: number): { rawArgs: string[]; endIdx: number } | null {
  let i = openParenIdx + 1;
  const len = src.length;
  let quote: string | null = null;
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let current = '';
  const rawArgs: string[] = [];

  while (i < len) {
    const ch = src[i];

    if (quote) {
      current += ch;
      if (ch === '\\' && i + 1 < len) {
        current += src[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i++;
      continue;
    }

    // Comments outside quotes
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < len && src[i] !== '\n') i++;
      current += '\n';
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) i++;
      if (i < len) i += 2;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      current += ch;
      i++;
      continue;
    }

    if (ch === '(') {
      depthParen++;
      current += ch;
      i++;
      continue;
    }
    if (ch === ')') {
      if (depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
        if (current.trim().length > 0) {
          rawArgs.push(current.trim());
        }
        return { rawArgs, endIdx: i + 1 };
      }
      depthParen = Math.max(0, depthParen - 1);
      current += ch;
      i++;
      continue;
    }
    if (ch === '{') {
      depthBrace++;
      current += ch;
      i++;
      continue;
    }
    if (ch === '}') {
      depthBrace = Math.max(0, depthBrace - 1);
      current += ch;
      i++;
      continue;
    }
    if (ch === '[') {
      depthBracket++;
      current += ch;
      i++;
      continue;
    }
    if (ch === ']') {
      depthBracket = Math.max(0, depthBracket - 1);
      current += ch;
      i++;
      continue;
    }

    if (ch === ',' && depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
      rawArgs.push(current.trim());
      current = '';
      i++;
      continue;
    }

    current += ch;
    i++;
  }

  return null;
}

const SUPPORTED_METHODS = new Set([
  'set',
  'insert',
  'assign',
  'add',
  'unset',
  'delete',
  'remove',
]);

function extractMvuCalls(rawBlock: string): ParsedCall[] {
  const src = stripCodeFences(rawBlock);
  const calls: ParsedCall[] = [];
  let i = 0;

  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch) || ch === ';') {
      i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      if (i < src.length) i += 2;
      continue;
    }

    const slice = src.slice(i);
    const match = /^_\.(set|insert|assign|add|unset|delete|remove)\s*\(/.exec(slice);
    if (match && SUPPORTED_METHODS.has(match[1])) {
      const method = match[1] as ParsedCall['method'];
      const openParenIdx = i + match[0].length - 1;
      const split = splitCallArguments(src, openParenIdx);
      if (split) {
        const args = split.rawArgs.map((arg) => parseArgumentLiteral(arg));
        calls.push({ method, args });
        i = split.endIdx;
        continue;
      }
    }

    i++;
  }

  return calls;
}

function applyJsonPointerOp(
  state: MvuState,
  op: { op?: unknown; path?: unknown; value?: unknown },
): MvuAppliedPatch | null {
  if (typeof op.op !== 'string' || typeof op.path !== 'string') return null;
  const pointer = op.path;
  const rawSegments = pointer
    .replace(/^\/+/, '')
    .split('/')
    .filter((s) => s.length > 0)
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));

  if (rawSegments.length === 0) return null;

  const segments: PathSegment[] = rawSegments.map((s) =>
    /^\d+$/.test(s) ? Number.parseInt(s, 10) : s,
  );
  const dottedPath = segments
    .map((seg, idx) => (typeof seg === 'number' ? `[${seg}]` : idx === 0 ? seg : `.${seg}`))
    .join('');

  if (op.op === 'add') {
    const last = rawSegments[rawSegments.length - 1];
    if (last === '-') {
      const parentPath = segments
        .slice(0, -1)
        .map((seg, idx) => (typeof seg === 'number' ? `[${seg}]` : idx === 0 ? seg : `.${seg}`))
        .join('');
      const target = parentPath ? getByPath(state, parentPath) : state;
      if (Array.isArray(target)) {
        target.push(deepClone(op.value));
      } else {
        setByPath(state, dottedPath, op.value);
      }
    } else {
      const parentSegments = segments.slice(0, -1);
      const parentPath = parentSegments
        .map((seg, idx) => (typeof seg === 'number' ? `[${seg}]` : idx === 0 ? seg : `.${seg}`))
        .join('');
      const parent = parentPath ? getByPath(state, parentPath) : undefined;
      const lastSeg = segments[segments.length - 1];
      if (Array.isArray(parent) && typeof lastSeg === 'number') {
        parent.splice(lastSeg, 0, deepClone(op.value));
      } else {
        setByPath(state, dottedPath, op.value);
      }
    }
    return {
      op: 'add',
      path: pointer,
      value: deepClone(op.value),
      source: 'json_patch',
    };
  }

  if (op.op === 'replace') {
    const prev = deepClone(getByPath(state, dottedPath));
    setByPath(state, dottedPath, op.value);
    return {
      op: 'replace',
      path: pointer,
      value: deepClone(op.value),
      previousValue: prev,
      source: 'json_patch',
    };
  }

  if (op.op === 'remove') {
    const prev = deepClone(getByPath(state, dottedPath));
    const removed = unsetByPath(state, dottedPath);
    if (!removed) return null;
    return {
      op: 'remove',
      path: pointer,
      previousValue: prev,
      source: 'json_patch',
    };
  }

  return null;
}

function executeParsedCall(state: MvuState, call: ParsedCall): MvuAppliedPatch | null {
  const { method, args } = call;

  if (method === 'set') {
    if (args.length < 2) return null;
    const path = String(args[0]);
    const value = args[1];
    const prev = deepClone(getByPath(state, path));
    setByPath(state, path, value);
    return { op: 'set', path, value: deepClone(value), previousValue: prev, source: 'update_variable' };
  }

  if (method === 'insert') {
    if (args.length < 2) return null;
    const path = String(args[0]);
    if (args.length >= 3) {
      const key = args[1] as string | number;
      const val = args[2];
      insertByPath(state, path, key, val);
      return {
        op: 'insert',
        path,
        key,
        value: deepClone(val),
        source: 'update_variable',
      };
    }
    const val = args[1];
    insertByPath(state, path, val);
    return {
      op: 'insert',
      path,
      value: deepClone(val),
      source: 'update_variable',
    };
  }

  if (method === 'assign') {
    if (args.length === 1 && isPlainObject(args[0])) {
      const target = isPlainObject(state.stat_data) ? state.stat_data : state;
      for (const [k, v] of Object.entries(args[0])) {
        if (!FORBIDDEN_SEGMENTS.has(k)) {
          target[k] = deepClone(v);
        }
      }
      return {
        op: 'assign',
        path: isPlainObject(state.stat_data) ? 'stat_data' : '',
        value: deepClone(args[0]),
        source: 'update_variable',
      };
    }
    if (args.length < 2 || !isPlainObject(args[1])) return null;
    const path = String(args[0]);
    const partial = args[1];
    const cur = getByPath(state, path);
    if (isPlainObject(cur)) {
      for (const [k, v] of Object.entries(partial)) {
        if (!FORBIDDEN_SEGMENTS.has(k)) {
          cur[k] = deepClone(v);
        }
      }
    } else {
      setByPath(state, path, partial);
    }
    return {
      op: 'assign',
      path,
      value: deepClone(partial),
      source: 'update_variable',
    };
  }

  if (method === 'add') {
    if (args.length < 2) return null;
    const path = String(args[0]);
    const delta = args[1];
    const prev = getByPath(state, path);

    if (typeof delta === 'number') {
      const baseNum =
        prev === undefined || prev === null
          ? 0
          : typeof prev === 'number'
            ? prev
            : Number(prev);
      if (!Number.isFinite(baseNum)) return null;
      const nextVal = baseNum + delta;
      setByPath(state, path, nextVal);
      return {
        op: 'add',
        path,
        value: nextVal,
        previousValue: prev,
        source: 'update_variable',
      };
    }

    if (Array.isArray(prev)) {
      prev.push(deepClone(delta));
      return {
        op: 'add',
        path,
        value: deepClone(delta),
        source: 'update_variable',
      };
    }

    const nextStr = `${prev === undefined || prev === null ? '' : String(prev)}${String(delta)}`;
    setByPath(state, path, nextStr);
    return {
      op: 'add',
      path,
      value: nextStr,
      previousValue: prev,
      source: 'update_variable',
    };
  }

  if (method === 'unset' || method === 'delete' || method === 'remove') {
    if (args.length < 1) return null;
    const path = String(args[0]);
    const keyOrIdx = args.length >= 2 ? args[1] : undefined;
    const prev =
      keyOrIdx !== undefined
        ? deepClone(getByPath(state, path))
        : deepClone(getByPath(state, path));
    const ok = unsetByPath(state, path, keyOrIdx);
    if (!ok) return null;
    return {
      op: method,
      path,
      key: typeof keyOrIdx === 'string' || typeof keyOrIdx === 'number' ? keyOrIdx : undefined,
      previousValue: prev,
      source: 'update_variable',
    };
  }

  return null;
}

export function applyMvuUpdatesFromText(rawText: string, currentState: MvuState): MvuApplyResult {
  const nextState = deepClone(currentState ?? {});
  const patches: MvuAppliedPatch[] = [];

  if (!rawText) {
    return { nextState, patches, cleanedText: '' };
  }

  const updateVarRegex = /<UpdateVariable\b[^>]*>([\s\S]*?)<\/UpdateVariable>/gi;
  let match: RegExpExecArray | null;
  while ((match = updateVarRegex.exec(rawText)) !== null) {
    const calls = extractMvuCalls(match[1]);
    for (const call of calls) {
      const applied = executeParsedCall(nextState, call);
      if (applied) {
        patches.push(applied);
      }
    }
  }

  const jsonPatchRegex = /<JSONPatch\b[^>]*>([\s\S]*?)<\/JSONPatch>/gi;
  while ((match = jsonPatchRegex.exec(rawText)) !== null) {
    const body = stripCodeFences(match[1]);
    if (!body) continue;
    try {
      const parsed = new LiteralParser(body).parse();
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (isPlainObject(item)) {
            const applied = applyJsonPointerOp(nextState, item);
            if (applied) {
              patches.push(applied);
            }
          }
        }
      }
    } catch {
      // Ignore malformed JSONPatch block safely
    }
  }

  const cleanedText = rawText
    .replace(/<UpdateVariable\b[^>]*>[\s\S]*?<\/UpdateVariable>/gi, '')
    .replace(/<JSONPatch\b[^>]*>[\s\S]*?<\/JSONPatch>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    nextState,
    patches,
    cleanedText,
  };
}

function sanitizeJsonc(raw: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < raw.length && raw[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  const attempts = [raw, sanitizeJsonc(raw)];
  for (const candidate of attempts) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (isPlainObject(parsed)) return parsed;
    } catch {
      if (candidate.trimStart().startsWith('{')) {
        const match = candidate.match(/\{[\s\S]*\}/);
        if (match) {
          try {
            const parsed = JSON.parse(match[0]) as unknown;
            if (isPlainObject(parsed)) return parsed;
          } catch {
            // ignore
          }
        }
      }
    }
  }
  return null;
}

function tryParseYamlObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = parseYaml(raw) as unknown;
    if (isPlainObject(parsed)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function deepMergeMvuObjects(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
): Record<string, unknown> {
  for (const [k, v] of Object.entries(source)) {
    if (FORBIDDEN_SEGMENTS.has(k)) continue;
    const existing = target[k];
    if (isPlainObject(v) && isPlainObject(existing)) {
      deepMergeMvuObjects(existing, v);
    } else {
      target[k] = deepClone(v);
    }
  }
  return target;
}

function isInitVarEntry(title: string, keys: string[]): boolean {
  const t = (title || '').trim().toLowerCase();
  if (t === 'initvar' || t.includes('[initvar]')) return true;
  return keys.some((k) => {
    const lk = k.trim().toLowerCase();
    return lk === 'initvar' || lk.includes('[initvar]');
  });
}

/**
 * Extracts and deep-merges initial MVU structured state from `[initvar]` / `[InitVar]*`
 * entries across active lorebooks (supporting JSON, JSONC, and YAML).
 */
export function extractInitVarFromLorebooks(
  lorebooks: Lorebook[],
  userName = 'User',
  charName?: string,
): Record<string, unknown> | null {
  const merged: Record<string, unknown> = {};
  let foundAny = false;

  for (const book of lorebooks) {
    const matched = book.entries
      .filter((entry) => isInitVarEntry(entry.title, entry.keys))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

    for (const entry of matched) {
      let raw = entry.content
        .trim()
        .replace(/^```(?:jsonc?|yaml)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .replace(/<user>/gi, userName)
        .replace(/\{\{user\}\}/gi, userName);
      if (charName) {
        raw = raw.replace(/<char>/gi, charName).replace(/\{\{char\}\}/gi, charName);
      }
      const parsed = tryParseJsonObject(raw) ?? tryParseYamlObject(raw);
      if (parsed) {
        deepMergeMvuObjects(merged, parsed);
        foundAny = true;
      }
    }
  }
  return foundAny ? merged : null;
}

export interface TavernHelperScript {
  id: string;
  name: string;
  content: string;
  enabled: boolean;
}

export function extractHelperScriptsFromExtensions(
  extensions?: Record<string, unknown>,
): TavernHelperScript[] {
  if (!extensions || typeof extensions !== 'object') return [];
  const rawHelper = extensions.tavern_helper ?? extensions.TavernHelper;
  if (!rawHelper) return [];

  let rawScripts: unknown[] = [];
  if (Array.isArray(rawHelper)) {
    const scriptsTuple = rawHelper.find(
      (item) => Array.isArray(item) && item[0] === 'scripts' && Array.isArray(item[1]),
    ) as [string, unknown[]] | undefined;
    if (scriptsTuple) {
      rawScripts = scriptsTuple[1];
    } else if (
      rawHelper.every((x) => x && typeof x === 'object' && !Array.isArray(x))
    ) {
      rawScripts = rawHelper;
    }
  } else if (typeof rawHelper === 'object') {
    const helperObj = rawHelper as Record<string, unknown>;
    if (Array.isArray(helperObj.scripts)) {
      rawScripts = helperObj.scripts;
    }
  }

  const out: TavernHelperScript[] = [];
  rawScripts.forEach((item, idx) => {
    if (!item || typeof item !== 'object') return;
    const obj = item as Record<string, unknown>;
    const content = typeof obj.content === 'string' ? obj.content : '';
    if (!content.trim()) return;
    out.push({
      id: typeof obj.id === 'string' && obj.id ? obj.id : `helper-${idx}`,
      name: typeof obj.name === 'string' && obj.name ? obj.name : `Helper Script ${idx + 1}`,
      content,
      enabled: obj.enabled !== false,
    });
  });
  return out;
}
