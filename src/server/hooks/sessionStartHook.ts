import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDirectorState, writeDirectorState, type StagedDirectorTurn } from './directorState.ts';
import type { HookOutput } from './preInvocationHook.ts';

export interface SessionStartPayload {
  conversationId?: string;
  transcriptPath?: string;
  workspacePaths?: string[];
  modelName?: string;
}

const DISPATCH_TTL_MS = 300_000;

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function handleSessionStart(
  payload: SessionStartPayload,
  dataDir?: string,
): HookOutput {
  const state = readDirectorState(dataDir);
  const now = Date.now();

  const candidates = Object.values(state.stagedTurns).filter((t): t is StagedDirectorTurn => {
    if (!t || t.status !== 'dispatched') return false;
    const stamp = t.dispatchedAt ?? t.createdAt;
    if (now - stamp > DISPATCH_TTL_MS) return false;
    if (payload.conversationId && t.directorConversationId === payload.conversationId) {
      return false;
    }
    return true;
  });

  if (candidates.length === 0) {
    return {};
  }

  candidates.sort((a, b) => (b.dispatchedAt ?? b.createdAt) - (a.dispatchedAt ?? a.createdAt));
  const turn = candidates[0];

  turn.status = 'writing';
  if (payload.conversationId) {
    turn.writerConversationId = payload.conversationId;
    state.writerConversationIds[payload.conversationId] = now;
  }
  if (payload.transcriptPath) {
    turn.writerTranscriptPath = payload.transcriptPath;
  }
  writeDirectorState(state, dataDir);

  if (turn.systemChunks.length === 0) {
    return {};
  }

  return {
    injectSteps: turn.systemChunks.map((chunk) => ({
      systemMessage: {
        systemMessage: chunk,
      },
    })),
  };
}

async function main(): Promise<void> {
  const raw = (await readStdin()).trim();
  const payload: SessionStartPayload = raw ? (JSON.parse(raw) as SessionStartPayload) : {};
  const result = handleSessionStart(payload);
  process.stdout.write(JSON.stringify(result));
}

const isDirectMain =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectMain) {
  main().catch(() => {
    process.stdout.write(JSON.stringify({}));
  });
}
