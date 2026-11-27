import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type {
  AssembledMessage,
  ConnectionProfile,
  GenerationParams,
} from '../../core/types.ts';
import {
  getStagedDirectorTurn,
  resolvePluginDataDir,
  type AgyBridgeMode,
} from '../hooks/directorState.ts';
import {
  CatGodToolStreamUnpacker,
  stripStrayThinkTags,
  type RichApiMessage,
  type ToolDefinition,
} from '../../core/prompt/catgodCompiler.ts';

export interface StreamCallbacks {
  onDelta: (text: string) => void;
  onThinking?: (text: string) => void;
  onMeta?: (meta: Record<string, unknown>) => void;
}

export interface StreamGenerateOptions {
  profile: ConnectionProfile;
  apiKey: string;
  messages: AssembledMessage[];
  richMessages?: RichApiMessage[];
  tools?: ToolDefinition[];
  toolChoice?: 'auto' | { mode: 'required'; functionName?: string };
  toolUnpacker?: CatGodToolStreamUnpacker;
  params: GenerationParams;
  signal: AbortSignal;
  callbacks: StreamCallbacks;
}

function safeParseJsonObj(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { value: parsed };
  } catch {
    return { raw };
  }
}

async function readSseLines(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onEvent: (data: string, eventName?: string) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let currentEvent: string | undefined;

  try {
    while (true) {
      if (signal.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
          continue;
        }
        if (line.startsWith('data:')) {
          const payload = line.slice(5).trim();
          onEvent(payload, currentEvent);
          continue;
        }
        if (line.trim() === '') {
          currentEvent = undefined;
        }
      }
    }
    if (buffer.trim().startsWith('data:')) {
      onEvent(buffer.trim().slice(5).trim(), currentEvent);
    }
  } finally {
    reader.releaseLock();
  }
}

async function streamOpenAICompatible(opts: StreamGenerateOptions): Promise<{ content: string; reasoning: string }> {
  const base = opts.profile.baseUrl.replace(/\/+$/, '');
  const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(opts.profile.customHeaders || {}),
  };
  if (opts.apiKey) {
    headers.Authorization = `Bearer ${opts.apiKey}`;
  }

  const outboundMessages = opts.richMessages
    ? opts.richMessages.map((m) => {
        const obj: Record<string, unknown> = {
          role: m.role,
          content: m.content,
        };
        if (m.name) obj.name = m.name;
        if (m.tool_call_id) obj.tool_call_id = m.tool_call_id;
        if (m.tool_calls && m.tool_calls.length > 0) {
          obj.tool_calls = m.tool_calls.map((tc) => ({
            id: tc.id,
            type: tc.type,
            function: tc.function,
          }));
        }
        return obj;
      })
    : opts.messages.map((m) => ({ role: m.role, content: m.content }));

  const payload: Record<string, unknown> = {
    model: opts.profile.model,
    messages: outboundMessages,
    temperature: opts.params.temperature,
    top_p: opts.params.topP,
    max_tokens: opts.params.maxResponseTokens,
    stream: true,
  };
  if (opts.tools && opts.tools.length > 0) {
    payload.tools = opts.tools;
    payload.tool_choice = opts.toolChoice === 'auto' ? 'auto' : 'required';
  }
  if (opts.params.frequencyPenalty !== 0) {
    payload.frequency_penalty = opts.params.frequencyPenalty;
  }
  if (opts.params.presencePenalty !== 0) {
    payload.presence_penalty = opts.params.presencePenalty;
  }
  if (opts.params.stopStrings.length > 0) {
    payload.stop = opts.params.stopStrings;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: opts.signal,
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`OpenAI API HTTP ${res.status}: ${errBody.slice(0, 500)}`);
  }

  let fullContent = '';
  let fullReasoning = '';

  if (!res.body) {
    throw new Error('Empty response stream from OpenAI-compatible endpoint');
  }

  const ctype = res.headers.get('content-type') || '';
  if (!ctype.includes('text/event-stream')) {
    const json = (await res.json()) as Record<string, unknown>;
    const choices = (json.choices as Array<Record<string, unknown>>) || [];
    const msg = (choices[0]?.message as Record<string, unknown>) || {};
    const txt = typeof msg.content === 'string' ? msg.content : '';
    const rsn = typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '';
    if (rsn) {
      fullReasoning += rsn;
      opts.callbacks.onThinking?.(rsn);
    }
    const toolCalls = Array.isArray(msg.tool_calls)
      ? (msg.tool_calls as Array<Record<string, unknown>>)
      : [];
    if (opts.toolUnpacker && toolCalls.length > 0) {
      toolCalls.forEach((tc, idx) => {
        const fn = (tc.function as Record<string, unknown> | undefined) || {};
        const name = typeof fn.name === 'string' ? fn.name : 'soliumbra_reply';
        const args = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || {});
        opts.toolUnpacker!.pushArgsDelta(idx, name, args);
      });
      const fin = opts.toolUnpacker.finalize();
      if (fin.fullText) {
        fullContent = fin.fullText;
        opts.callbacks.onDelta(fin.fullText);
      }
    } else if (txt) {
      fullContent += opts.toolUnpacker ? stripStrayThinkTags(txt, true) : txt;
      opts.callbacks.onDelta(fullContent);
    }
    return { content: fullContent, reasoning: fullReasoning };
  }

  await readSseLines(res.body, opts.signal, (data) => {
    if (!data || data === '[DONE]') return;
    try {
      const parsed = JSON.parse(data) as Record<string, unknown>;
      const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
      if (!choices || choices.length === 0) return;
      const delta = (choices[0].delta as Record<string, unknown>) || {};
      const reasoning =
        typeof delta.reasoning_content === 'string'
          ? delta.reasoning_content
          : typeof delta.reasoning === 'string'
            ? delta.reasoning
            : '';
      if (reasoning) {
        fullReasoning += reasoning;
        opts.callbacks.onThinking?.(reasoning);
      }
      if (opts.toolUnpacker && Array.isArray(delta.tool_calls)) {
        for (const tcRaw of delta.tool_calls as Array<Record<string, unknown>>) {
          const idx = typeof tcRaw.index === 'number' ? tcRaw.index : 0;
          const fn = (tcRaw.function as Record<string, unknown> | undefined) || {};
          const fnName = typeof fn.name === 'string' ? fn.name : undefined;
          const argChunk = typeof fn.arguments === 'string' ? fn.arguments : '';
          if (fnName || argChunk) {
            const unpackedDelta = opts.toolUnpacker.pushArgsDelta(idx, fnName, argChunk);
            if (unpackedDelta) {
              fullContent += unpackedDelta;
              opts.callbacks.onDelta(unpackedDelta);
            }
          }
        }
      }
      if (typeof delta.content === 'string' && delta.content.length > 0 && !opts.toolUnpacker?.hasToolOutput()) {
        fullContent += delta.content;
        opts.callbacks.onDelta(delta.content);
      }
    } catch {
      // Ignore partial keepalive comments
    }
  });

  if (opts.toolUnpacker?.hasToolOutput()) {
    const fin = opts.toolUnpacker.finalize();
    if (fin.unsentTail) {
      opts.callbacks.onDelta(fin.unsentTail);
    }
    fullContent = fin.fullText;
  } else if (opts.toolUnpacker && fullContent) {
    fullContent = stripStrayThinkTags(fullContent, true);
  }

  return { content: fullContent, reasoning: fullReasoning };
}

async function streamGeminiApi(opts: StreamGenerateOptions): Promise<{ content: string; reasoning: string }> {
  if (!opts.apiKey) {
    throw new Error('Gemini API 需要提供 API Key');
  }
  const base = (opts.profile.baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(
    /\/+$/,
    '',
  );
  const modelPath = opts.profile.model.startsWith('models/')
    ? opts.profile.model
    : `models/${opts.profile.model}`;
  const url = `${base}/${modelPath}:streamGenerateContent?alt=sse&key=${encodeURIComponent(opts.apiKey)}`;

  const systemParts: Array<{ text: string }> = [];
  const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];

  const pushGeminiParts = (role: 'user' | 'model', parts: Array<Record<string, unknown>>) => {
    if (parts.length === 0) return;
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      last.parts.push(...parts);
    } else {
      contents.push({ role, parts });
    }
  };

  if (opts.richMessages) {
    for (const msg of opts.richMessages) {
      if (msg.role === 'system') {
        if (msg.content) systemParts.push({ text: msg.content });
      } else if (msg.role === 'user') {
        if (msg.content) pushGeminiParts('user', [{ text: msg.content }]);
      } else if (msg.role === 'assistant') {
        const parts: Array<Record<string, unknown>> = [];
        if (msg.content) parts.push({ text: msg.content });
        if (msg.tool_calls) {
          for (const tc of msg.tool_calls) {
            parts.push({
              functionCall: {
                name: tc.function.name,
                args: safeParseJsonObj(tc.function.arguments),
              },
              ...(tc.thoughtSignature ? { thoughtSignature: tc.thoughtSignature } : {}),
            });
          }
        }
        pushGeminiParts('model', parts);
      } else if (msg.role === 'tool') {
        pushGeminiParts('user', [
          {
            functionResponse: {
              name: msg.name || 'context',
              response: safeParseJsonObj(msg.content || '{}'),
            },
          },
        ]);
      }
    }
  } else {
    for (const msg of opts.messages) {
      if (msg.role === 'system') {
        systemParts.push({ text: msg.content });
      } else {
        const mappedRole = msg.role === 'assistant' ? 'model' : 'user';
        const last = contents[contents.length - 1];
        if (last && last.role === mappedRole && typeof last.parts[0]?.text === 'string') {
          last.parts[0].text = `${String(last.parts[0].text)}\n\n${msg.content}`;
        } else {
          contents.push({ role: mappedRole, parts: [{ text: msg.content }] });
        }
      }
    }
  }

  if (contents.length === 0) {
    contents.push({ role: 'user', parts: [{ text: 'Continue.' }] });
  }

  const body: Record<string, unknown> = {
    contents,
    generationConfig: {
      temperature: opts.params.temperature,
      topP: opts.params.topP,
      maxOutputTokens: opts.params.maxResponseTokens,
      ...(opts.params.stopStrings.length > 0 ? { stopSequences: opts.params.stopStrings } : {}),
    },
    safetySettings: [
      { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
      { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
      { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
      { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
    ],
  };

  if (systemParts.length > 0) {
    body.systemInstruction = { parts: systemParts };
  }
  if (opts.tools && opts.tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: opts.tools.map((t) => ({
          name: t.function.name,
          description: t.function.description,
          parameters: t.function.parameters,
        })),
      },
    ];
    body.toolConfig =
      opts.toolChoice === 'auto'
        ? { functionCallingConfig: { mode: 'AUTO' } }
        : {
            functionCallingConfig: {
              mode: 'ANY',
              allowedFunctionNames: [opts.toolChoice?.functionName || 'soliumbra_reply'],
            },
          };
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: opts.signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini API HTTP ${res.status}: ${errText.slice(0, 500)}`);
  }
  if (!res.body) throw new Error('Empty response body from Gemini API');

  let fullContent = '';
  let fullReasoning = '';
  let geminiFnIdx = 0;

  await readSseLines(res.body, opts.signal, (data) => {
    if (!data || data === '[DONE]') return;
    try {
      const parsed = JSON.parse(data) as Record<string, unknown>;
      const candidates = parsed.candidates as Array<Record<string, unknown>> | undefined;
      const parts = (candidates?.[0]?.content as Record<string, unknown> | undefined)?.parts as
        | Array<Record<string, unknown>>
        | undefined;
      if (!parts) return;
      for (const p of parts) {
        if (opts.toolUnpacker && p.functionCall && typeof p.functionCall === 'object') {
          const fc = p.functionCall as { name?: string; args?: Record<string, unknown> };
          const delta = opts.toolUnpacker.pushCompleteObject(
            geminiFnIdx++,
            fc.name || 'soliumbra_reply',
            fc.args || {},
          );
          if (delta) {
            fullContent += delta;
            opts.callbacks.onDelta(delta);
          }
          continue;
        }
        const text = typeof p.text === 'string' ? p.text : '';
        if (!text) continue;
        if (p.thought) {
          fullReasoning += text;
          opts.callbacks.onThinking?.(text);
        } else if (!opts.toolUnpacker?.hasToolOutput()) {
          fullContent += text;
          opts.callbacks.onDelta(text);
        }
      }
    } catch {
      // ignore
    }
  });

  if (opts.toolUnpacker?.hasToolOutput()) {
    const fin = opts.toolUnpacker.finalize();
    if (fin.unsentTail) opts.callbacks.onDelta(fin.unsentTail);
    fullContent = fin.fullText;
  } else if (opts.toolUnpacker && fullContent) {
    fullContent = stripStrayThinkTags(fullContent, true);
  }

  return { content: fullContent, reasoning: fullReasoning };
}

async function streamAnthropicApi(opts: StreamGenerateOptions): Promise<{ content: string; reasoning: string }> {
  if (!opts.apiKey) {
    throw new Error('Anthropic Claude API 需要提供 API Key');
  }
  const base = (opts.profile.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '');
  const url = base.endsWith('/v1/messages') ? base : `${base}/v1/messages`;

  const sysBlocks: string[] = [];
  const chatMessages: Array<{
    role: 'user' | 'assistant';
    content: string | Array<Record<string, unknown>>;
  }> = [];

  if (opts.richMessages) {
    const pushAnthropicBlocks = (role: 'user' | 'assistant', blocks: Array<Record<string, unknown>>) => {
      if (blocks.length === 0) return;
      const last = chatMessages[chatMessages.length - 1];
      if (last && last.role === role && Array.isArray(last.content)) {
        last.content.push(...blocks);
      } else {
        chatMessages.push({ role, content: blocks });
      }
    };
    for (const msg of opts.richMessages) {
      if (msg.role === 'system') {
        if (msg.content) sysBlocks.push(msg.content);
      } else if (msg.role === 'user') {
        if (msg.content) pushAnthropicBlocks('user', [{ type: 'text', text: msg.content }]);
      } else if (msg.role === 'assistant') {
        const blocks: Array<Record<string, unknown>> = [];
        if (msg.content) blocks.push({ type: 'text', text: msg.content });
        if (msg.tool_calls) {
          for (const tc of msg.tool_calls) {
            blocks.push({
              type: 'tool_use',
              id: tc.id,
              name: tc.function.name,
              input: safeParseJsonObj(tc.function.arguments),
            });
          }
        }
        pushAnthropicBlocks('assistant', blocks);
      } else if (msg.role === 'tool') {
        pushAnthropicBlocks('user', [
          {
            type: 'tool_result',
            tool_use_id: msg.tool_call_id || 'tool_0',
            content: msg.content || '',
          },
        ]);
      }
    }
  } else {
    for (const msg of opts.messages) {
      if (msg.role === 'system') {
        sysBlocks.push(msg.content);
      } else {
        const last = chatMessages[chatMessages.length - 1];
        if (last && last.role === msg.role && typeof last.content === 'string') {
          last.content += `\n\n${msg.content}`;
        } else {
          chatMessages.push({ role: msg.role, content: msg.content });
        }
      }
    }
  }

  if (chatMessages.length === 0 || chatMessages[0].role !== 'user') {
    chatMessages.unshift({ role: 'user', content: '[Start the scene]' });
  }

  const body: Record<string, unknown> = {
    model: opts.profile.model,
    max_tokens: opts.params.maxResponseTokens,
    temperature: opts.params.temperature,
    top_p: opts.params.topP,
    stream: true,
    messages: chatMessages,
    ...(sysBlocks.length > 0 ? { system: sysBlocks.join('\n\n') } : {}),
    ...(opts.params.stopStrings.length > 0 ? { stop_sequences: opts.params.stopStrings } : {}),
  };
  if (opts.tools && opts.tools.length > 0) {
    body.tools = opts.tools.map((t) => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters,
    }));
    body.tool_choice =
      opts.toolChoice === 'auto'
        ? { type: 'auto' }
        : opts.toolChoice?.functionName
          ? { type: 'tool', name: opts.toolChoice.functionName }
          : { type: 'any' };
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': opts.apiKey,
      'anthropic-version': '2023-06-01',
      ...(opts.profile.customHeaders || {}),
    },
    body: JSON.stringify(body),
    signal: opts.signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Anthropic API HTTP ${res.status}: ${errText.slice(0, 500)}`);
  }
  if (!res.body) throw new Error('Empty response body from Anthropic API');

  let fullContent = '';
  let fullReasoning = '';
  const blockToolNames = new Map<number, string>();

  await readSseLines(res.body, opts.signal, (data) => {
    if (!data || data === '[DONE]') return;
    try {
      const parsed = JSON.parse(data) as Record<string, unknown>;
      if (parsed.type === 'content_block_start' && parsed.content_block && typeof parsed.content_block === 'object') {
        const cb = parsed.content_block as Record<string, unknown>;
        const idx = typeof parsed.index === 'number' ? parsed.index : 0;
        if (cb.type === 'tool_use' && typeof cb.name === 'string') {
          blockToolNames.set(idx, cb.name);
        }
      } else if (parsed.type === 'content_block_delta' && parsed.delta && typeof parsed.delta === 'object') {
        const delta = parsed.delta as Record<string, unknown>;
        const idx = typeof parsed.index === 'number' ? parsed.index : 0;
        if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string' && opts.toolUnpacker) {
          const unpackedDelta = opts.toolUnpacker.pushArgsDelta(
            idx,
            blockToolNames.get(idx),
            delta.partial_json,
          );
          if (unpackedDelta) {
            fullContent += unpackedDelta;
            opts.callbacks.onDelta(unpackedDelta);
          }
        } else if (delta.type === 'text_delta' && typeof delta.text === 'string' && !opts.toolUnpacker?.hasToolOutput()) {
          fullContent += delta.text;
          opts.callbacks.onDelta(delta.text);
        } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
          fullReasoning += delta.thinking;
          opts.callbacks.onThinking?.(delta.thinking);
        }
      }
    } catch {
      // ignore
    }
  });

  if (opts.toolUnpacker?.hasToolOutput()) {
    const fin = opts.toolUnpacker.finalize();
    if (fin.unsentTail) opts.callbacks.onDelta(fin.unsentTail);
    fullContent = fin.fullText;
  } else if (opts.toolUnpacker && fullContent) {
    fullContent = stripStrayThinkTags(fullContent, true);
  }

  return { content: fullContent, reasoning: fullReasoning };
}

export async function checkAgyPythonSdk(): Promise<{ available: boolean; reason?: string }> {
  return new Promise((resolve) => {
    execFile(
      'python',
      ['-c', 'import google.antigravity; print("OK")'],
      { timeout: 4000, windowsHide: true },
      (err, stdout) => {
        if (!err && stdout.includes('OK')) {
          resolve({ available: true });
        } else {
          resolve({
            available: false,
            reason: 'Python package google-antigravity is not installed (pip install google-antigravity).',
          });
        }
      },
    );
  });
}

async function streamAgyPythonSdk(opts: StreamGenerateOptions): Promise<{ content: string; reasoning: string }> {
  const sysPrompt = opts.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const convTranscript = opts.messages
    .filter((m) => m.role !== 'system')
    .map((m) => `[${m.role.toUpperCase()}]: ${m.content}`)
    .join('\n\n');

  const pyScript = `
import asyncio, json, sys
from google.antigravity import Agent, LocalAgentConfig

async def main():
    payload = json.loads(sys.stdin.read())
    cfg = LocalAgentConfig(system_instructions=payload["system"], capabilities=None)
    async with Agent(cfg) as agent:
        resp = await agent.chat(payload["prompt"])
        async for tok in resp:
            print(json.dumps({"type": "delta", "text": tok}), flush=True)

asyncio.run(main())
`;

  return new Promise((resolve, reject) => {
    const proc = spawn('python', ['-u', '-c', pyScript], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let fullContent = '';
    let stderrBuf = '';
    let lineBuf = '';

    const onAbort = () => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    };
    opts.signal.addEventListener('abort', onAbort, { once: true });

    proc.stdout.on('data', (chunk: Buffer) => {
      lineBuf += chunk.toString('utf8');
      const lines = lineBuf.split(/\r?\n/);
      lineBuf = lines.pop() ?? '';
      for (const l of lines) {
        if (!l.trim()) continue;
        try {
          const ev = JSON.parse(l) as { type: string; text?: string };
          if (ev.type === 'delta' && ev.text) {
            fullContent += ev.text;
            opts.callbacks.onDelta(ev.text);
          }
        } catch {
          // ignore
        }
      }
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
    });

    proc.on('error', (err) => {
      opts.signal.removeEventListener('abort', onAbort);
      reject(err);
    });

    proc.on('close', (code) => {
      opts.signal.removeEventListener('abort', onAbort);
      if (opts.signal.aborted) {
        resolve({ content: fullContent, reasoning: '' });
      } else if (code !== 0 && !fullContent) {
        reject(new Error(`AGY Python SDK exited ${code}: ${stderrBuf.slice(0, 400)}`));
      } else {
        resolve({ content: fullContent, reasoning: '' });
      }
    });

    proc.stdin.write(JSON.stringify({ system: sysPrompt, prompt: convTranscript }));
    proc.stdin.end();
  });
}

export function formatAgyHostBridgePrompt(
  messages: AssembledMessage[],
  options: { turnToken?: string; resyncNotice?: boolean } = {},
): string {
  const sections = messages.map((m) => {
    const tag = m.role === 'system' ? 'SYSTEM_CONTEXT' : m.role === 'user' ? 'USER_TURN' : 'ASSISTANT_TURN';
    return `<${tag}>\n${m.content}\n</${tag}>`;
  });

  const lines: string[] = [];
  if (options.turnToken) {
    lines.push(`[AT-TURN:${options.turnToken}]`);
  }
  lines.push('You are executing a pure creative roleplay / narrative turn inside AgyTavern.');
  if (options.resyncNotice) {
    lines.push(
      '[BRANCH RESYNC: The user edited, regenerated, or switched branches in AgyTavern. Treat ONLY the canonical history blocks below as ground truth and disregard any earlier conflicting turns in this conversation.]',
    );
  }
  lines.push(
    'Do NOT invoke workspace tools, file tools, or shell commands. Follow ONLY the persona, world info, dialogue history, and formatting tags inside the blocks below, and output ONLY the in-character continuation for the next assistant turn.',
    '',
    ...sections,
  );
  return lines.join('\n');
}

export function formatAgyHostBridgeIncrementalPrompt(options: {
  turnToken: string;
  charName: string;
  userName: string;
  userMessage: string;
  newLoreContents: string[];
  depthReminders: string[];
  postHistoryInstructions?: string;
  variables: Record<string, string>;
}): string {
  const parts: string[] = [`[AT-TURN:${options.turnToken}]`];

  if (options.newLoreContents.length > 0) {
    parts.push(`<NEW_WORLD_INFO>\n${options.newLoreContents.join('\n\n')}\n</NEW_WORLD_INFO>`);
  }

  const varEntries = Object.entries(options.variables);
  const stateLines: string[] = [];
  if (varEntries.length > 0) {
    stateLines.push(
      `Variables: ${varEntries.map(([k, v]) => `${k}=${v}`).join(', ')}`,
    );
  }
  for (const rem of options.depthReminders) {
    if (rem.trim()) stateLines.push(rem.trim());
  }
  if (options.postHistoryInstructions?.trim()) {
    stateLines.push(options.postHistoryInstructions.trim());
  }
  if (stateLines.length > 0) {
    parts.push(`<ACTIVE_STATE_AND_REMINDERS>\n${stateLines.join('\n')}\n</ACTIVE_STATE_AND_REMINDERS>`);
  }

  parts.push(`<USER_TURN name="${options.userName}">\n${options.userMessage}\n</USER_TURN>`);
  parts.push(
    `Continue the roleplay as ${options.charName} purely in-character without calling any workspace tools, keeping any required formatting tags.`,
  );
  return parts.join('\n\n');
}

function getBrainRootDirs(dataDirHint?: string): string[] {
  const seen = new Set<string>();
  const roots: string[] = [];
  const addIfExists = (p: string) => {
    const abs = resolve(p);
    if (!seen.has(abs) && existsSync(abs)) {
      seen.add(abs);
      roots.push(abs);
    }
  };

  if (dataDirHint) {
    let cur = dataDirHint;
    for (let i = 0; i < 4; i++) {
      addIfExists(join(cur, 'brain'));
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }

  const geminiRoot = join(homedir(), '.gemini');
  if (existsSync(geminiRoot)) {
    try {
      for (const entry of readdirSync(geminiRoot)) {
        addIfExists(join(geminiRoot, entry, 'brain'));
      }
    } catch {
      // ignore
    }
  }
  return roots;
}

export function findTranscriptPathsForConversation(
  conversationId: string,
  dataDirHint?: string,
): { compact: string; full: string } | null {
  if (!/^[a-zA-Z0-9_-]{8,}$/.test(conversationId)) return null;

  for (const brainDir of getBrainRootDirs(dataDirHint)) {
    const dir = join(brainDir, conversationId, '.system_generated', 'logs');
    const compact = join(dir, 'transcript.jsonl');
    const full = join(dir, 'transcript_full.jsonl');
    if (existsSync(compact) || existsSync(full)) {
      return { compact, full };
    }
  }
  return null;
}

function parseJsonlSteps(filePath: string): Array<Record<string, unknown>> {
  if (!existsSync(filePath)) return [];
  const raw = readFileSync(filePath, 'utf-8');
  return raw
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l) as Record<string, unknown>;
      } catch {
        return null;
      }
    })
    .filter((x): x is Record<string, unknown> => Boolean(x));
}

function readFullStep(fullPath: string, stepIdx: number): Record<string, unknown> | null {
  try {
    if (!existsSync(fullPath)) return null;
    for (const obj of parseJsonlSteps(fullPath)) {
      if (obj.step_index === stepIdx) return obj;
    }
  } catch {
    // ignore partial write
  }
  return null;
}

function stepIndexOf(step: Record<string, unknown>, arrayIdx: number): number {
  return typeof step.step_index === 'number' ? step.step_index : arrayIdx;
}

function findTaggedStepIndexInTranscript(
  paths: { compact: string; full: string },
  tag: string,
): number | null {
  const steps = parseJsonlSteps(paths.compact);
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (s.type !== 'USER_INPUT') continue;
    let content = typeof s.content === 'string' ? s.content : '';
    if (!content.includes(tag) && Array.isArray(s.truncated_fields) && typeof s.step_index === 'number') {
      const full = readFullStep(paths.full, s.step_index);
      if (full && typeof full.content === 'string') content = full.content;
    }
    if (content.includes(tag)) {
      return stepIndexOf(s, i);
    }
  }
  return null;
}

export function discoverConversationByTag(
  tag: string,
  dataDirHint?: string,
  preferredConvId?: string,
): { conversationId: string; paths: { compact: string; full: string }; userStepIndex: number } | null {
  if (preferredConvId) {
    const prefPaths = findTranscriptPathsForConversation(preferredConvId, dataDirHint);
    if (prefPaths) {
      const idx = findTaggedStepIndexInTranscript(prefPaths, tag);
      if (idx !== null) {
        return { conversationId: preferredConvId, paths: prefPaths, userStepIndex: idx };
      }
    }
  }

  const candidates: Array<{
    conversationId: string;
    paths: { compact: string; full: string };
    mtimeMs: number;
  }> = [];

  for (const brainDir of getBrainRootDirs(dataDirHint)) {
    let entries: string[] = [];
    try {
      entries = readdirSync(brainDir);
    } catch {
      continue;
    }
    for (const convId of entries) {
      if (convId === preferredConvId || !/^[a-zA-Z0-9_-]{8,}$/.test(convId)) continue;
      const logDir = join(brainDir, convId, '.system_generated', 'logs');
      const compact = join(logDir, 'transcript.jsonl');
      const full = join(logDir, 'transcript_full.jsonl');
      if (!existsSync(compact)) continue;
      try {
        const st = statSync(compact);
        candidates.push({ conversationId: convId, paths: { compact, full }, mtimeMs: st.mtimeMs });
      } catch {
        // ignore
      }
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const cand of candidates.slice(0, 25)) {
    const idx = findTaggedStepIndexInTranscript(cand.paths, tag);
    if (idx !== null) {
      return { conversationId: cand.conversationId, paths: cand.paths, userStepIndex: idx };
    }
  }

  return null;
}

export function discoverConversationByTurnToken(
  turnToken: string,
  dataDirHint?: string,
  preferredConvId?: string,
): { conversationId: string; paths: { compact: string; full: string }; userStepIndex: number } | null {
  return discoverConversationByTag(`[AT-TURN:${turnToken}]`, dataDirHint, preferredConvId);
}

export function detectLatestInteractiveAgyConversation(
  dataDirHint?: string,
): { conversationId: string; hasTavernTurns: boolean; mtimeMs: number } | null {
  const localRoots: string[] = [];
  if (dataDirHint) {
    let cur = dataDirHint;
    for (let i = 0; i < 4; i++) {
      const candidate = resolve(join(cur, 'brain'));
      if (existsSync(candidate) && !localRoots.includes(candidate)) {
        localRoots.push(candidate);
      }
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  const searchRoots = localRoots.length > 0 ? localRoots : getBrainRootDirs(dataDirHint);

  let best: { conversationId: string; hasTavernTurns: boolean; mtimeMs: number } | null = null;
  for (const brainDir of searchRoots) {
    let entries: string[] = [];
    try {
      entries = readdirSync(brainDir);
    } catch {
      continue;
    }
    for (const convId of entries) {
      if (!/^[a-zA-Z0-9_-]{8,}$/.test(convId)) continue;
      const compact = join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
      if (!existsSync(compact)) continue;
      try {
        const st = statSync(compact);
        if (!best || st.mtimeMs > best.mtimeMs) {
          const steps = parseJsonlSteps(compact);
          const hasTavernTurns = steps.some((s) => {
            if (s.type !== 'USER_INPUT') return false;
            const text = typeof s.content === 'string' ? s.content : '';
            return /(?:^|<USER_REQUEST>\s*)\[AT-TURN:[a-f0-9]+\]/i.test(text);
          });
          best = { conversationId: convId, hasTavernTurns, mtimeMs: st.mtimeMs };
        }
      } catch {
        // ignore transient file access
      }
    }
  }
  return best;
}

export function discoverLatestTavernTurnByUserMessage(
  userMessage: string,
  dataDirHint?: string,
  preferredConvId?: string,
): {
  conversationId: string;
  paths: { compact: string; full: string };
  userStepIndex: number;
  turnToken?: string;
} | null {
  const needle = userMessage.trim().slice(0, 100);
  if (!needle) return null;

  const findMatchingUserStep = (paths: {
    compact: string;
    full: string;
  }): { userStepIndex: number; turnToken?: string } | null => {
    const steps = parseJsonlSteps(paths.compact);
    for (let i = steps.length - 1; i >= 0; i--) {
      const s = steps[i];
      if (s.type !== 'USER_INPUT') continue;
      let content = typeof s.content === 'string' ? s.content : '';
      if (
        (!content.includes(needle) || !content.includes('[AT-TURN:')) &&
        Array.isArray(s.truncated_fields) &&
        typeof s.step_index === 'number'
      ) {
        const full = readFullStep(paths.full, s.step_index);
        if (full && typeof full.content === 'string') content = full.content;
      }
      if (content.includes('[AT-TURN:') && content.includes(needle)) {
        const m = /\[AT-TURN:([a-f0-9]+)\]/i.exec(content);
        return { userStepIndex: stepIndexOf(s, i), turnToken: m?.[1] };
      }
    }
    return null;
  };

  if (preferredConvId) {
    const prefPaths = findTranscriptPathsForConversation(preferredConvId, dataDirHint);
    if (prefPaths) {
      const matched = findMatchingUserStep(prefPaths);
      if (matched) {
        return {
          conversationId: preferredConvId,
          paths: prefPaths,
          userStepIndex: matched.userStepIndex,
          turnToken: matched.turnToken,
        };
      }
    }
  }

  const candidates: Array<{
    conversationId: string;
    paths: { compact: string; full: string };
    mtimeMs: number;
  }> = [];

  for (const brainDir of getBrainRootDirs(dataDirHint)) {
    let entries: string[] = [];
    try {
      entries = readdirSync(brainDir);
    } catch {
      continue;
    }
    for (const convId of entries) {
      if (convId === preferredConvId || !/^[a-zA-Z0-9_-]{8,}$/.test(convId)) continue;
      const logDir = join(brainDir, convId, '.system_generated', 'logs');
      const compact = join(logDir, 'transcript.jsonl');
      const full = join(logDir, 'transcript_full.jsonl');
      if (!existsSync(compact)) continue;
      try {
        const st = statSync(compact);
        candidates.push({ conversationId: convId, paths: { compact, full }, mtimeMs: st.mtimeMs });
      } catch {
        // ignore
      }
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const cand of candidates.slice(0, 25)) {
    const matched = findMatchingUserStep(cand.paths);
    if (matched) {
      return {
        conversationId: cand.conversationId,
        paths: cand.paths,
        userStepIndex: matched.userStepIndex,
        turnToken: matched.turnToken,
      };
    }
  }
  return null;
}

export interface AgyTurnSnapshot {
  status: 'pending' | 'streaming' | 'done' | 'error';
  content: string;
  reasoning: string;
  conversationId: string;
  turnToken?: string;
  error?: string;
}

function resolveDirectorWriterTranscript(opts: {
  turnToken: string;
  dataDirHint?: string;
}): {
  conversationId: string;
  paths: { compact: string; full: string };
  userStepIndex: number;
} | null {
  const effectiveDataDir = resolvePluginDataDir(opts.dataDirHint);
  const staged = getStagedDirectorTurn(effectiveDataDir, opts.turnToken);

  if (staged?.writerTranscriptPath && existsSync(staged.writerTranscriptPath)) {
    return {
      conversationId: staged.writerConversationId || '',
      paths: {
        compact: staged.writerTranscriptPath,
        full: join(dirname(staged.writerTranscriptPath), 'transcript_full.jsonl'),
      },
      userStepIndex: -1,
    };
  }

  if (staged?.writerConversationId) {
    const paths = findTranscriptPathsForConversation(
      staged.writerConversationId,
      opts.dataDirHint,
    );
    if (paths && existsSync(paths.compact)) {
      return {
        conversationId: staged.writerConversationId,
        paths,
        userStepIndex: -1,
      };
    }
  }

  const discovered = discoverConversationByTag(
    `[AT-WRITER:${opts.turnToken}]`,
    opts.dataDirHint,
  );
  if (discovered) {
    return discovered;
  }

  return null;
}

export function readDirectorWriterTurnSnapshot(opts: {
  turnToken: string;
  dataDirHint?: string;
}): AgyTurnSnapshot {
  const effectiveDataDir = resolvePluginDataDir(opts.dataDirHint);
  const staged = getStagedDirectorTurn(effectiveDataDir, opts.turnToken);
  const resolvedTarget = resolveDirectorWriterTranscript(opts);
  const resolvedConvId =
    resolvedTarget?.conversationId || staged?.writerConversationId || '';

  let transcriptThinking = '';
  let transcriptContent = '';
  let transcriptStatus: 'pending' | 'streaming' | 'done' | 'error' = 'pending';
  let transcriptError = '';

  if (resolvedTarget && existsSync(resolvedTarget.paths.compact)) {
    try {
      const steps = parseJsonlSteps(resolvedTarget.paths.compact);
      const turnSteps =
        resolvedTarget.userStepIndex >= 0
          ? steps.filter((s, idx) => stepIndexOf(s, idx) > resolvedTarget.userStepIndex)
          : steps;
      const plannerSteps = turnSteps.filter((s) => s.type === 'PLANNER_RESPONSE');
      const errorStep = turnSteps.find((s) => s.type === 'ERROR_MESSAGE');
      transcriptError =
        errorStep && typeof errorStep.content === 'string' ? errorStep.content : '';

      if (plannerSteps.length > 0) {
        const latest = plannerSteps[plannerSteps.length - 1];
        let resolved = latest;
        if (Array.isArray(latest.truncated_fields) && typeof latest.step_index === 'number') {
          const fullObj = readFullStep(resolvedTarget.paths.full, latest.step_index);
          if (fullObj) resolved = fullObj;
        }

        transcriptThinking = typeof resolved.thinking === 'string' ? resolved.thinking : '';
        transcriptContent = typeof resolved.content === 'string' ? resolved.content : '';
        const hasPendingTools =
          Array.isArray(resolved.tool_calls) && resolved.tool_calls.length > 0;
        const isDone =
          resolved.status === 'DONE' &&
          !hasPendingTools &&
          transcriptContent.trim().length > 0;
        transcriptStatus = isDone ? 'done' : 'streaming';
      } else if (transcriptError) {
        transcriptStatus = 'error';
      }
    } catch {
      // Ignore transient partial JSONL line during write
    }
  }

  // Priority 1: Tool-committed narrative via `tavern_commit_turn`
  if (staged?.committedNarrative && staged.committedNarrative.trim().length > 0) {
    return {
      status: 'done',
      content: staged.committedNarrative,
      reasoning: staged.committedThinking || transcriptThinking,
      conversationId: resolvedConvId,
      turnToken: opts.turnToken,
    };
  }

  // Priority 2: Tool delivery mode waiting for `tavern_commit_turn`
  if (staged?.deliveryMode === 'tool') {
    if (transcriptStatus === 'error') {
      return {
        status: 'error',
        content: '',
        reasoning: '',
        conversationId: resolvedConvId,
        turnToken: opts.turnToken,
        error: transcriptError,
      };
    }
    if (transcriptStatus === 'done') {
      // Fallback if the subagent finished cleanly with plain text instead of calling tavern_commit_turn
      return {
        status: 'done',
        content: transcriptContent,
        reasoning: transcriptThinking,
        conversationId: resolvedConvId,
        turnToken: opts.turnToken,
      };
    }
    if (transcriptStatus === 'streaming') {
      return {
        status: 'streaming',
        content: '',
        reasoning: transcriptThinking,
        conversationId: resolvedConvId,
        turnToken: opts.turnToken,
      };
    }
    return {
      status: 'pending',
      content: '',
      reasoning: '',
      conversationId: resolvedConvId,
      turnToken: opts.turnToken,
    };
  }

  // Priority 3: Standard plain-text streaming mode
  if (transcriptStatus === 'error') {
    return {
      status: 'error',
      content: '',
      reasoning: '',
      conversationId: resolvedConvId,
      turnToken: opts.turnToken,
      error: transcriptError,
    };
  }
  return {
    status: transcriptStatus,
    content: transcriptContent,
    reasoning: transcriptThinking,
    conversationId: resolvedConvId,
    turnToken: opts.turnToken,
  };
}

export function readAgyTurnSnapshot(opts: {
  bridgeMode?: AgyBridgeMode;
  conversationId?: string;
  preferredConversationId?: string;
  turnToken?: string;
  fallbackUserMessage?: string;
  dataDirHint?: string;
}): AgyTurnSnapshot {
  if (opts.bridgeMode === 'director-hook' && opts.turnToken) {
    return readDirectorWriterTurnSnapshot({
      turnToken: opts.turnToken,
      dataDirHint: opts.dataDirHint,
    });
  }

  let resolvedConvId = opts.conversationId || '';
  let resolvedPaths: { compact: string; full: string } | null = null;
  let userStepIndex: number | null = null;
  let resolvedToken = opts.turnToken;

  if (opts.turnToken) {
    const found = discoverConversationByTurnToken(
      opts.turnToken,
      opts.dataDirHint,
      opts.conversationId || opts.preferredConversationId,
    );
    if (found) {
      resolvedConvId = found.conversationId;
      resolvedPaths = found.paths;
      userStepIndex = found.userStepIndex;
    }
  }

  if ((!resolvedPaths || userStepIndex === null) && opts.fallbackUserMessage) {
    const matched = discoverLatestTavernTurnByUserMessage(
      opts.fallbackUserMessage,
      opts.dataDirHint,
      opts.conversationId || opts.preferredConversationId,
    );
    if (matched) {
      resolvedConvId = matched.conversationId;
      resolvedPaths = matched.paths;
      userStepIndex = matched.userStepIndex;
      if (matched.turnToken) resolvedToken = matched.turnToken;
    }
  } else if (!resolvedPaths && opts.conversationId && !opts.turnToken) {
    const paths = findTranscriptPathsForConversation(opts.conversationId, opts.dataDirHint);
    if (paths && existsSync(paths.compact)) {
      resolvedConvId = opts.conversationId;
      resolvedPaths = paths;
      userStepIndex = -1;
    }
  }

  if (!resolvedPaths || userStepIndex === null || !existsSync(resolvedPaths.compact)) {
    return {
      status: 'pending',
      content: '',
      reasoning: '',
      conversationId: resolvedConvId,
      turnToken: resolvedToken,
    };
  }

  try {
    const steps = parseJsonlSteps(resolvedPaths.compact);
    const turnSteps = steps.filter((s, idx) => stepIndexOf(s, idx) > userStepIndex!);
    const plannerSteps = turnSteps.filter((s) => s.type === 'PLANNER_RESPONSE');
    const errorStep = turnSteps.find((s) => s.type === 'ERROR_MESSAGE');
    const lastError =
      errorStep && typeof errorStep.content === 'string' ? errorStep.content : '';

    if (plannerSteps.length > 0) {
      const latest = plannerSteps[plannerSteps.length - 1];
      let resolved = latest;
      if (Array.isArray(latest.truncated_fields) && typeof latest.step_index === 'number') {
        const fullObj = readFullStep(resolvedPaths.full, latest.step_index);
        if (fullObj) resolved = fullObj;
      }

      const thinking = typeof resolved.thinking === 'string' ? resolved.thinking : '';
      const content = typeof resolved.content === 'string' ? resolved.content : '';
      const hasPendingTools =
        Array.isArray(resolved.tool_calls) && resolved.tool_calls.length > 0;
      const isDone =
        resolved.status === 'DONE' && !hasPendingTools && content.trim().length > 0;

      return {
        status: isDone ? 'done' : 'streaming',
        content,
        reasoning: thinking,
        conversationId: resolvedConvId,
        turnToken: resolvedToken,
      };
    }

    if (lastError) {
      return {
        status: 'error',
        content: '',
        reasoning: '',
        conversationId: resolvedConvId,
        turnToken: resolvedToken,
        error: lastError,
      };
    }
  } catch {
    // Ignore transient partial JSONL line during write
  }

  return {
    status: 'pending',
    content: '',
    reasoning: '',
    conversationId: resolvedConvId,
    turnToken: resolvedToken,
  };
}

export async function watchAgyConversationTranscript(opts: {
  bridgeMode?: AgyBridgeMode;
  conversationId?: string;
  preferredConversationId?: string;
  turnToken?: string;
  fallbackUserMessage?: string;
  dataDirHint?: string;
  signal: AbortSignal;
  callbacks: StreamCallbacks;
  timeoutMs?: number;
}): Promise<{ content: string; reasoning: string; conversationId: string; turnToken?: string }> {
  const defaultWindowMs = 600_000;
  let deadline = Date.now() + (opts.timeoutMs ?? defaultWindowMs);
  let emittedContent = '';
  let emittedThinking = '';
  let resolvedConvId = opts.conversationId || '';
  let resolvedToken = opts.turnToken;
  let lastMtimeMs = 0;

  while (!opts.signal.aborted && Date.now() < deadline) {
    const snap = readAgyTurnSnapshot({
      bridgeMode: opts.bridgeMode,
      conversationId: resolvedConvId || opts.conversationId,
      preferredConversationId: opts.preferredConversationId,
      turnToken: resolvedToken || opts.turnToken,
      fallbackUserMessage: opts.fallbackUserMessage,
      dataDirHint: opts.dataDirHint,
    });
    if (snap.conversationId) resolvedConvId = snap.conversationId;
    if (snap.turnToken) resolvedToken = snap.turnToken;

    let hasNewActivity = false;
    if (snap.reasoning.length > emittedThinking.length) {
      const delta = snap.reasoning.slice(emittedThinking.length);
      emittedThinking = snap.reasoning;
      opts.callbacks.onThinking?.(delta);
      hasNewActivity = true;
    }
    if (snap.content.length > emittedContent.length) {
      const delta = snap.content.slice(emittedContent.length);
      emittedContent = snap.content;
      opts.callbacks.onDelta(delta);
      hasNewActivity = true;
    }

    if (opts.timeoutMs === undefined) {
      let compactPath: string | undefined;
      if (opts.bridgeMode === 'director-hook' && (resolvedToken || opts.turnToken)) {
        const writerTarget = resolveDirectorWriterTranscript({
          turnToken: (resolvedToken || opts.turnToken)!,
          dataDirHint: opts.dataDirHint,
        });
        compactPath = writerTarget?.paths.compact;
      } else if (resolvedConvId) {
        compactPath = findTranscriptPathsForConversation(
          resolvedConvId,
          opts.dataDirHint,
        )?.compact;
      }

      if (compactPath && existsSync(compactPath)) {
        try {
          const mtime = statSync(compactPath).mtimeMs;
          if (mtime > lastMtimeMs) {
            lastMtimeMs = mtime;
            hasNewActivity = true;
          }
        } catch {
          // ignore
        }
      }
    }

    if (opts.timeoutMs === undefined && (hasNewActivity || snap.status === 'streaming')) {
      deadline = Math.max(deadline, Date.now() + 300_000);
    }

    if (snap.status === 'done') {
      return {
        content: emittedContent,
        reasoning: emittedThinking,
        conversationId: snap.conversationId || resolvedConvId,
        turnToken: resolvedToken,
      };
    }
    if (snap.status === 'error' && snap.error) {
      throw new Error(snap.error);
    }

    await new Promise((r) => setTimeout(r, 250));
  }

  if (opts.signal.aborted) {
    return {
      content: emittedContent,
      reasoning: emittedThinking,
      conversationId: resolvedConvId,
      turnToken: resolvedToken,
    };
  }
  throw new Error(
    emittedContent
      ? 'AGY 会话响应超时，已保留当前接收内容（若左侧模型还在写或已写完，可点「重新捕捉宿主回复」）。'
      : '未能读取到 AGY 宿主响应（transcript.jsonl 超时；若左侧模型仍在生成或已完成，请点击「重新捕捉宿主回复」）。',
  );
}

export async function streamWithDriver(
  opts: StreamGenerateOptions,
): Promise<{ content: string; reasoning: string }> {
  switch (opts.profile.driver) {
    case 'openai-compatible':
      return streamOpenAICompatible(opts);
    case 'gemini-api':
      return streamGeminiApi(opts);
    case 'anthropic':
      return streamAnthropicApi(opts);
    case 'agy-python-sdk':
      return streamAgyPythonSdk(opts);
    case 'agy-host-bridge':
      throw new Error(
        'agy-host-bridge must be initiated via /api/agy-bridge/prepare + frontend app.sendMessage + /api/agy-bridge/watch',
      );
    default:
      throw new Error(`Unsupported LLM driver: ${String(opts.profile.driver)}`);
  }
}

export async function testConnectionProfile(
  profile: ConnectionProfile,
  apiKey: string,
): Promise<{ ok: boolean; message: string; latencyMs: number }> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);

  try {
    if (profile.driver === 'agy-host-bridge') {
      return {
        ok: true,
        message: 'AGY 宿主会话桥接无需外部 Key，可在辅助面板/支持 ui/message 的宿主中直接使用。',
        latencyMs: Date.now() - started,
      };
    }
    if (profile.driver === 'agy-python-sdk') {
      const chk = await checkAgyPythonSdk();
      return {
        ok: chk.available,
        message: chk.available ? 'google-antigravity Python SDK 已就绪' : chk.reason || 'SDK 未安装',
        latencyMs: Date.now() - started,
      };
    }

    const res = await streamWithDriver({
      profile,
      apiKey,
      messages: [{ role: 'user', content: 'Reply with OK only.' }],
      params: {
        maxContextTokens: 1024,
        maxResponseTokens: 16,
        temperature: 0,
        topP: 1,
        minP: 0,
        frequencyPenalty: 0,
        presencePenalty: 0,
        stream: true,
        stopStrings: [],
      },
      signal: controller.signal,
      callbacks: { onDelta: () => {} },
    });

    return {
      ok: true,
      message: `连接成功 (${profile.model}): ${res.content.slice(0, 60) || 'OK'}`,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
      latencyMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}
