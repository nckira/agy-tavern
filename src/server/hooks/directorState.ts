import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { AgyDirectorDelivery, AssembledMessage } from '../../core/types.ts';

export type { AgyDirectorDelivery };
export type AgyBridgeMode = 'director-hook' | 'reuse' | 'new';

export interface StagedDirectorTurn {
  turnToken: string;
  chatId: string;
  charName: string;
  userName: string;
  systemChunks: string[];
  deliveryMode?: AgyDirectorDelivery;
  status: 'staged' | 'dispatched' | 'writing' | 'done';
  createdAt: number;
  dispatchedAt?: number;
  directorConversationId?: string;
  writerConversationId?: string;
  writerTranscriptPath?: string;
  committedNarrative?: string;
  committedThinking?: string;
  committedAt?: number;
}

export interface DirectorHookState {
  stagedTurns: Record<string, StagedDirectorTurn>;
  rpBoundConversations: Record<string, number>;
  writerConversationIds: Record<string, number>;
}

const TURN_RETENTION_MS = 15 * 60_000;
const WRITER_CONV_RETENTION_MS = 60 * 60_000;

export function resolvePluginDataDir(explicitDir?: string): string {
  return resolve(
    explicitDir ||
      process.env.PLUGIN_DATA ||
      process.env.AGY_TAVERN_DATA_DIR ||
      join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-tavern'),
  );
}

export function getDirectorStatePath(dataDir?: string): string {
  return join(resolvePluginDataDir(dataDir), 'director_hook_state.json');
}

function createEmptyState(): DirectorHookState {
  return {
    stagedTurns: {},
    rpBoundConversations: {},
    writerConversationIds: {},
  };
}

function pruneState(raw: DirectorHookState, now = Date.now()): DirectorHookState {
  const stagedTurns: Record<string, StagedDirectorTurn> = {};
  for (const [token, turn] of Object.entries(raw.stagedTurns || {})) {
    if (!turn || typeof turn !== 'object') continue;
    const age = now - (typeof turn.createdAt === 'number' ? turn.createdAt : 0);
    if (age <= TURN_RETENTION_MS) {
      stagedTurns[token] = turn;
    }
  }

  const writerConversationIds: Record<string, number> = {};
  for (const [convId, ts] of Object.entries(raw.writerConversationIds || {})) {
    if (typeof ts === 'number' && now - ts <= WRITER_CONV_RETENTION_MS) {
      writerConversationIds[convId] = ts;
    }
  }

  const rpBoundConversations: Record<string, number> = {};
  for (const [convId, ts] of Object.entries(raw.rpBoundConversations || {})) {
    if (typeof ts === 'number') {
      rpBoundConversations[convId] = ts;
    }
  }

  return {
    stagedTurns,
    rpBoundConversations,
    writerConversationIds,
  };
}

export function readDirectorState(dataDir?: string): DirectorHookState {
  const filePath = getDirectorStatePath(dataDir);
  if (!existsSync(filePath)) {
    return createEmptyState();
  }
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as Partial<DirectorHookState>;
    return pruneState({
      stagedTurns: raw.stagedTurns || {},
      rpBoundConversations: raw.rpBoundConversations || {},
      writerConversationIds: raw.writerConversationIds || {},
    });
  } catch {
    return createEmptyState();
  }
}

export function writeDirectorState(state: DirectorHookState, dataDir?: string): void {
  const filePath = getDirectorStatePath(dataDir);
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const pruned = pruneState(state);
  const serialized = JSON.stringify(pruned, null, 2);
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  try {
    writeFileSync(tmpPath, serialized, 'utf-8');
    renameSync(tmpPath, filePath);
  } catch {
    // Fallback for Windows AV/file-indexer locks on rename
    writeFileSync(filePath, serialized, 'utf-8');
  }
}

export function stageDirectorTurn(
  dataDir: string,
  turn: Omit<StagedDirectorTurn, 'status' | 'createdAt'>,
): StagedDirectorTurn {
  const state = readDirectorState(dataDir);
  const staged: StagedDirectorTurn = {
    ...turn,
    status: 'staged',
    createdAt: Date.now(),
  };
  state.stagedTurns[turn.turnToken] = staged;
  writeDirectorState(state, dataDir);
  return staged;
}

export function getStagedDirectorTurn(
  dataDir: string,
  turnToken: string,
): StagedDirectorTurn | null {
  if (!turnToken) return null;
  const state = readDirectorState(dataDir);
  return state.stagedTurns[turnToken] || null;
}

export function markDirectorTurnDone(dataDir: string, turnToken: string): void {
  if (!turnToken) return;
  const state = readDirectorState(dataDir);
  const turn = state.stagedTurns[turnToken];
  if (!turn) return;
  turn.status = 'done';
  writeDirectorState(state, dataDir);
}

export function commitDirectorTurnNarrative(
  dataDir: string,
  turnToken: string,
  narrative: string,
  thinking?: string,
): StagedDirectorTurn | null {
  const state = readDirectorState(dataDir);
  let turn = turnToken ? state.stagedTurns[turnToken] : undefined;

  if (!turn) {
    const now = Date.now();
    const candidates = Object.values(state.stagedTurns).filter(
      (t) =>
        t &&
        (t.status === 'writing' || t.status === 'dispatched') &&
        !t.committedNarrative &&
        now - (t.dispatchedAt ?? t.createdAt) <= 600_000,
    );
    candidates.sort((a, b) => (b.dispatchedAt ?? b.createdAt) - (a.dispatchedAt ?? a.createdAt));
    turn = candidates[0];
  }

  if (!turn) return null;

  turn.committedNarrative = narrative;
  if (typeof thinking === 'string' && thinking.trim()) {
    turn.committedThinking = thinking;
  }
  turn.committedAt = Date.now();
  writeDirectorState(state, dataDir);
  return turn;
}

function splitOversizedSegment(segment: string, maxChunkChars: number): string[] {
  const out: string[] = [];
  let remaining = segment;
  while (remaining.length > maxChunkChars) {
    let splitAt = remaining.lastIndexOf('\n', maxChunkChars);
    if (splitAt <= 0) {
      splitAt = maxChunkChars;
    }
    const piece = remaining.slice(0, splitAt).trim();
    if (piece) out.push(piece);
    remaining = remaining.slice(splitAt).replace(/^\n+/, '');
  }
  const tail = remaining.trim();
  if (tail) out.push(tail);
  return out;
}

export function splitIntoSystemChunks(text: string, maxChunkChars = 18000): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChunkChars) return [trimmed];

  const paragraphs = trimmed.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = '';

  const flushCurrent = () => {
    const clean = current.trim();
    if (clean) chunks.push(clean);
    current = '';
  };

  for (const para of paragraphs) {
    const cleanPara = para.trim();
    if (!cleanPara) continue;

    if (cleanPara.length > maxChunkChars) {
      flushCurrent();
      chunks.push(...splitOversizedSegment(cleanPara, maxChunkChars));
      continue;
    }

    const candidate = current ? `${current}\n\n${cleanPara}` : cleanPara;
    if (candidate.length > maxChunkChars) {
      flushCurrent();
      current = cleanPara;
    } else {
      current = candidate;
    }
  }

  flushCurrent();
  return chunks;
}

export function formatDirectorSystemChunks(
  messages: AssembledMessage[],
  opts?: { maxChunkChars?: number; finalPrefill?: string },
): string[] {
  const sections: string[] = [];
  let lastRawContent = '';

  for (const msg of messages) {
    const content = typeof msg.content === 'string' ? msg.content.trim() : '';
    if (!content) continue;
    lastRawContent = content;

    if (msg.role === 'system') {
      sections.push(content);
    } else if (msg.role === 'user') {
      sections.push(`[User]\n${content}`);
    } else {
      sections.push(`[Assistant]\n${content}`);
    }
  }

  const prefill = opts?.finalPrefill?.trim();
  if (prefill && prefill !== lastRawContent) {
    sections.push(`[Assistant]\n${prefill}`);
  }

  return splitIntoSystemChunks(sections.join('\n\n'), opts?.maxChunkChars ?? 18000);
}
