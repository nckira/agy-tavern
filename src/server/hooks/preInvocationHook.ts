import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDirectorState, writeDirectorState } from './directorState.ts';

export interface PreInvocationPayload {
  conversationId?: string;
  lastUserInput?: string;
  transcriptPath?: string;
  invocationNum?: number;
  workspacePaths?: string[];
  modelName?: string;
}

export interface HookOutput {
  injectSteps?: Array<{ systemMessage: { systemMessage: string } }>;
}

const DIRECTOR_TRIGGER_RE = /\[AT-DIRECTOR:([a-f0-9]+)\]/i;
const TURN_TTL_MS = 300_000;

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function handlePreInvocation(
  payload: PreInvocationPayload,
  dataDir?: string,
): HookOutput {
  const lastUserInput = (payload.lastUserInput ?? '').trim();
  if (!lastUserInput) {
    return {};
  }

  const convId = payload.conversationId || 'default';

  const rpCmdMatch = /^\/rp(?:\s+(.*))?$/i.exec(lastUserInput);
  if (rpCmdMatch) {
    const arg = (rpCmdMatch[1] ?? '').trim().toLowerCase();
    const state = readDirectorState(dataDir);
    if (arg === 'off' || arg === 'stop' || arg === 'exit' || arg === 'close') {
      delete state.rpBoundConversations[convId];
    } else {
      state.rpBoundConversations[convId] = Date.now();
    }
    writeDirectorState(state, dataDir);
    return {};
  }

  if (/^\/[a-z0-9_-]+(?:\s|$)/i.test(lastUserInput)) {
    return {};
  }

  const state = readDirectorState(dataDir);
  if (convId && state.writerConversationIds[convId]) {
    return {};
  }

  const triggerMatch = DIRECTOR_TRIGGER_RE.exec(lastUserInput);
  if (!triggerMatch) {
    return {};
  }

  const turnToken = triggerMatch[1];
  const turn = state.stagedTurns[turnToken];
  if (!turn || turn.status !== 'staged' || Date.now() - turn.createdAt > TURN_TTL_MS) {
    return {};
  }

  turn.status = 'dispatched';
  turn.dispatchedAt = Date.now();
  turn.directorConversationId = convId;
  writeDirectorState(state, dataDir);

  const deliveryMode = turn.deliveryMode === 'tool' ? 'tool' : 'stream';
  const writerPrompt =
    deliveryMode === 'tool'
      ? `[AT-WRITER:${turnToken}] [DELIVERY:TOOL] Write the complete next story turn based on your SessionStart context and submit the entire output (including all preset/card tags) via call_mcp_tool(ServerName=\\"agy-tavern_tavern\\", ToolName=\\"tavern_commit_turn\\", Arguments={ turnToken: \\"${turnToken}\\", narrative: \\"...\\" }). After the tool succeeds, reply with only one brief confirmation line.`
      : `[AT-WRITER:${turnToken}] Write the next story turn in full based on your SessionStart context.`;

  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage:
            `[AgyTavern Director · Turn ${turnToken}] Delegate this story turn immediately:\n` +
            `1. Call invoke_subagent with TypeName="tavern-writer", Role="Tavern Story Writer", Model="inherit", Prompt="${writerPrompt}".\n` +
            `2. Wait for the subagent to finish.\n` +
            `3. Call manage_subagents with Action="kill" and ConversationIds=[<subagent conversationId>].\n` +
            `4. Reply to the user with ONLY one brief line: "✦ 剧情已落笔至 AgyTavern 侧边栏（${turn.charName}）". Do NOT draft or repeat story text in this main window.`,
        },
      },
    ],
  };
}

async function main(): Promise<void> {
  const raw = (await readStdin()).trim();
  const payload: PreInvocationPayload = raw ? (JSON.parse(raw) as PreInvocationPayload) : {};
  const result = handlePreInvocation(payload);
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
