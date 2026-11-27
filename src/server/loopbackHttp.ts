import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import type { PromptPreviewResult } from '../core/types.ts';
import {
  streamWithDriver,
  watchAgyConversationTranscript,
} from './llm/drivers.ts';
import { markDirectorTurnDone, type AgyBridgeMode } from './hooks/directorState.ts';
import type { TavernService } from './tavernService.ts';

export interface LoopbackServerHandle {
  port: number;
  apiBase: string;
  sessionToken: string;
  close: () => Promise<void>;
}

const MAX_BODY_BYTES = 24 * 1024 * 1024; // 24 MB for high-res PNG character cards
const MAX_PROXY_BYTES = 10 * 1024 * 1024;

function isPrivateOrLoopbackIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isBlockedIpAddress(rawIp: string): boolean {
  const ip = rawIp.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  const ver = isIP(ip);
  if (ver === 4) {
    return isPrivateOrLoopbackIpv4(ip);
  }
  if (ver === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('ff')) {
      return true;
    }
    if (ip.startsWith('::ffff:')) {
      const v4Part = ip.slice('::ffff:'.length);
      if (isIP(v4Part) === 4) return isPrivateOrLoopbackIpv4(v4Part);
      const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v4Part);
      if (hexMatch) {
        const hi = Number.parseInt(hexMatch[1], 16);
        const lo = Number.parseInt(hexMatch[2], 16);
        const mapped = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrLoopbackIpv4(mapped);
      }
    }
    return false;
  }
  return true;
}

async function validatePublicProxyUrl(rawTarget: string): Promise<URL> {
  let target: URL;
  try {
    target = new URL(rawTarget);
  } catch {
    throw new Error('Invalid proxy url parameter');
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error('Proxy only supports public http/https URLs');
  }
  const hostname = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error(`Blocked internal hostname: ${hostname}`);
  }
  if (isIP(hostname) !== 0) {
    if (isBlockedIpAddress(hostname)) {
      throw new Error(`Blocked private or loopback IP: ${hostname}`);
    }
    return target;
  }
  const resolved = await lookup(hostname, { all: true });
  if (resolved.length === 0 || resolved.some((entry) => isBlockedIpAddress(entry.address))) {
    throw new Error(`Blocked host resolving to private or loopback IP: ${hostname}`);
  }
  return target;
}

function setCorsHeaders(res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Tavern-Token');
  res.setHeader('Cache-Control', 'no-store');
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  setCorsHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function sendSse(res: ServerResponse, eventObj: Record<string, unknown>): void {
  res.write(`data: ${JSON.stringify(eventObj)}\n\n`);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf-8').trim();
        resolve(text ? (JSON.parse(text) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

export async function startLoopbackServer(
  service: TavernService,
  options: { resolveUiHtml?: () => string | null; standalone?: boolean } = {},
): Promise<LoopbackServerHandle> {
  const sessionToken = randomBytes(24).toString('hex');
  const activeAbortControllers = new Map<string, AbortController>();

  const server = createServer(async (req, res) => {
    setCorsHeaders(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }

    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = reqUrl.pathname;

    if (pathname === '/healthz') {
      sendJson(res, 200, { ok: true, service: 'agy-tavern' });
      return;
    }

    if (options.standalone && req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      const html = options.resolveUiHtml?.();
      if (!html) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('UI HTML not built');
        return;
      }
      const apiBase = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const injected = injectBootScript(html, {
        apiBase,
        token: sessionToken,
        dataDir: service.store.dataDir,
      });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(injected);
      return;
    }

    const headerToken =
      typeof req.headers['x-tavern-token'] === 'string' ? req.headers['x-tavern-token'] : '';
    const queryToken = reqUrl.searchParams.get('token') || '';
    if (headerToken !== sessionToken && queryToken !== sessionToken) {
      sendJson(res, 401, { error: 'Unauthorized: invalid X-Tavern-Token' });
      return;
    }

    try {
      if (req.method === 'GET' && pathname === '/api/bootstrap') {
        const data = await service.getBootstrap();
        sendJson(res, 200, data);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/proxy') {
        const rawTarget = reqUrl.searchParams.get('url') || '';
        if (!rawTarget) {
          sendJson(res, 400, { error: 'Missing url query parameter' });
          return;
        }
        let currentUrl: URL;
        try {
          currentUrl = await validatePublicProxyUrl(rawTarget);
        } catch (err) {
          sendJson(res, 403, { error: err instanceof Error ? err.message : String(err) });
          return;
        }

        let upstreamRes: Response | null = null;
        for (let hop = 0; hop < 4; hop++) {
          const resp = await fetch(currentUrl.toString(), {
            method: 'GET',
            redirect: 'manual',
            signal: AbortSignal.timeout(15_000),
          });
          if (resp.status >= 300 && resp.status < 400) {
            const loc = resp.headers.get('location');
            if (!loc) {
              upstreamRes = resp;
              break;
            }
            const nextUrl = new URL(loc, currentUrl).toString();
            try {
              currentUrl = await validatePublicProxyUrl(nextUrl);
            } catch (err) {
              sendJson(res, 403, { error: err instanceof Error ? err.message : String(err) });
              return;
            }
            continue;
          }
          upstreamRes = resp;
          break;
        }

        if (!upstreamRes) {
          sendJson(res, 502, { error: 'Too many redirects' });
          return;
        }

        const buf = new Uint8Array(await upstreamRes.arrayBuffer());
        if (buf.byteLength > MAX_PROXY_BYTES) {
          sendJson(res, 413, { error: 'Upstream response too large' });
          return;
        }
        setCorsHeaders(res);
        const contentType = upstreamRes.headers.get('content-type') || 'application/octet-stream';
        res.writeHead(upstreamRes.status, {
          'Content-Type': contentType,
        });
        res.end(buf);
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/assets/')) {
        const filename = decodeURIComponent(pathname.slice('/api/assets/'.length));
        const bytes = service.store.readAsset(filename);
        if (!bytes) {
          res.writeHead(404).end('Not found');
          return;
        }
        const lower = filename.toLowerCase();
        const mime = lower.endsWith('.webp')
          ? 'image/webp'
          : lower.endsWith('.jpg') || lower.endsWith('.jpeg')
            ? 'image/jpeg'
            : lower.endsWith('.svg')
              ? 'image/svg+xml'
              : 'image/png';
        res.writeHead(200, {
          'Content-Type': mime,
          'Cache-Control': 'private, max-age=3600',
        });
        res.end(bytes);
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/cards/') && pathname.endsWith('/export.png')) {
        const cardId = decodeURIComponent(
          pathname.slice('/api/cards/'.length, pathname.length - '/export.png'.length),
        );
        const exported = service.exportCardPng(cardId);
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
        });
        res.end(exported.bytes);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/rpc') {
        const body = await readJsonBody(req);
        const action = String(body.action || '');
        const payload = (body.payload && typeof body.payload === 'object'
          ? body.payload
          : {}) as Record<string, unknown>;
        const result = await service.dispatchAction(action, payload);
        sendJson(res, 200, { result });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/chat/abort') {
        const body = await readJsonBody(req);
        const chatId = String(body.chatId || '');
        const ctrl = activeAbortControllers.get(chatId);
        if (ctrl) {
          ctrl.abort();
          activeAbortControllers.delete(chatId);
        }
        sendJson(res, 200, { aborted: Boolean(ctrl) });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/chat/generate') {
        const body = await readJsonBody(req);
        const chatId = String(body.chatId || '');
        const userMessage = typeof body.userMessage === 'string' ? body.userMessage : undefined;
        const regenerateNodeId =
          typeof body.regenerateNodeId === 'string' ? body.regenerateNodeId : undefined;
        const settings = service.store.getSettings();
        const connId =
          typeof body.connectionId === 'string'
            ? body.connectionId
            : settings.activeConnectionId;

        const connFound = service.store.getConnectionWithSecret(connId);
        if (!connFound) {
          sendJson(res, 400, { error: `Connection profile ${connId} not found` });
          return;
        }
        if (connFound.profile.driver === 'agy-host-bridge') {
          sendJson(res, 400, {
            error: 'AGY Host Bridge must use agyBridge.prepare + /api/agy-bridge/watch',
          });
          return;
        }

        const built = service.buildPromptForChat({
          chatId,
          pendingUserMessage: userMessage,
          regenerateNodeId,
        });

        const prevCtrl = activeAbortControllers.get(chatId);
        if (prevCtrl) prevCtrl.abort();
        const controller = new AbortController();
        activeAbortControllers.set(chatId, controller);
        req.on('close', () => {
          if (!res.writableEnded) controller.abort();
        });

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });

        sendSse(res, {
          type: 'start',
          chat: built.chat,
          userMessageNodeId: built.userMessageNodeId,
          preview: built.preview,
        });

        try {
          const prepared = service.prepareExternalStreamRequest({
            built,
            profile: connFound.profile,
            settings,
          });

          const out = await streamWithDriver({
            profile: connFound.profile,
            apiKey: connFound.apiKey,
            messages: prepared.messages,
            richMessages: prepared.richMessages,
            tools: prepared.tools,
            toolChoice: prepared.toolChoice,
            toolUnpacker: prepared.toolUnpacker,
            params: built.preset.params,
            signal: controller.signal,
            callbacks: {
              onDelta: (text) => sendSse(res, { type: 'delta', text }),
              onThinking: (text) => sendSse(res, { type: 'thinking', text }),
              onMeta: (meta) => sendSse(res, { type: 'meta', meta }),
            },
          });

          if (out.content.trim().length > 0) {
            const finalized = service.finalizeAssistantReply({
              chatId: built.chat.id,
              parentId: built.parentIdForReply,
              rawContent: out.content,
              reasoning: out.reasoning,
              preview: built.preview,
              card: built.card,
              persona: built.persona,
              scripts: built.scripts,
              connection: connFound.profile,
            });
            sendSse(res, {
              type: 'done',
              chat: finalized.chat,
              nodeId: finalized.nodeId,
              settings: finalized.settings,
              aborted: controller.signal.aborted,
            });
          } else {
            sendSse(res, {
              type: 'error',
              error: controller.signal.aborted ? '已停止生成' : '模型返回了空响应',
            });
          }
        } catch (err) {
          sendSse(res, {
            type: 'error',
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          activeAbortControllers.delete(chatId);
          res.end();
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/agy-bridge/watch') {
        const body = await readJsonBody(req);
        const chatId = String(body.chatId || '');
        const recapture = Boolean(body.recapture);
        const rawConvId = typeof body.conversationId === 'string' ? body.conversationId : '';
        const rawPreferredConvId =
          typeof body.preferredConversationId === 'string' ? body.preferredConversationId : '';
        const rawTurnToken = typeof body.turnToken === 'string' ? body.turnToken : undefined;
        let bridgeMode: AgyBridgeMode | undefined =
          body.bridgeMode === 'director-hook' ||
          body.bridgeMode === 'new' ||
          body.bridgeMode === 'reuse'
            ? body.bridgeMode
            : undefined;
        let triggeredLoreIds = Array.isArray(body.triggeredLoreIds)
          ? body.triggeredLoreIds.filter((x): x is string => typeof x === 'string')
          : [];
        let isIncremental = Boolean(body.isIncremental);
        let parentIdForReply =
          typeof body.parentIdForReply === 'string' ? body.parentIdForReply : null;
        let preview = body.preview as PromptPreviewResult | undefined;
        let turnToken = rawTurnToken;
        let conversationId = rawConvId;
        let preferredConversationId = rawPreferredConvId;
        let fallbackUserMessage: string | undefined;

        if (recapture || !preview) {
          const rec = service.prepareRecaptureContext(
            chatId,
            rawTurnToken,
            rawConvId || rawPreferredConvId,
          );
          turnToken = rec.turnToken;
          bridgeMode = bridgeMode || rec.bridgeMode;
          preferredConversationId = rec.preferredConversationId;
          fallbackUserMessage = rec.fallbackUserMessage;
          triggeredLoreIds = rec.triggeredLoreIds;
          isIncremental = rec.isIncremental;
          parentIdForReply = rec.leaf.id;
          preview = rec.built.preview;
        }

        const chat = service.store.getChat(chatId);
        const card = chat ? service.store.getCard(chat.characterId) : null;
        if (!chat || !card || !preview) {
          sendJson(res, 404, { error: 'Chat or character card not found' });
          return;
        }
        const settings = service.store.getSettings();
        const personas = service.store.listPersonas();
        const persona = personas.find((p) => p.id === (chat.personaId || settings.activePersonaId)) || personas[0];
        const activePreset =
          service.store.getPreset(settings.activePresetId) || service.store.listPresets()[0];
        const scripts = service.getEffectiveScripts(card, activePreset);
        const connFound = service.store.getConnectionWithSecret(settings.activeConnectionId);

        const prevCtrl = activeAbortControllers.get(chatId);
        if (prevCtrl) prevCtrl.abort();
        const controller = new AbortController();
        activeAbortControllers.set(chatId, controller);
        req.on('close', () => {
          if (!res.writableEnded) controller.abort();
        });

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });

        try {
          const out = await watchAgyConversationTranscript({
            bridgeMode,
            conversationId: conversationId || undefined,
            preferredConversationId: preferredConversationId || undefined,
            turnToken,
            fallbackUserMessage,
            dataDirHint: service.store.dataDir,
            signal: controller.signal,
            callbacks: {
              onDelta: (text) => sendSse(res, { type: 'delta', text }),
              onThinking: (text) => sendSse(res, { type: 'thinking', text }),
            },
          });

          if (out.content.trim().length > 0) {
            const finalized = service.finalizeAssistantReply({
              chatId,
              parentId: parentIdForReply,
              rawContent: out.content,
              reasoning: out.reasoning,
              preview,
              card,
              persona,
              scripts,
              connection: connFound?.profile || {
                id: 'conn-agy-host',
                name: 'AGY Native Bridge',
                driver: 'agy-host-bridge',
                baseUrl: 'agy://host-conversation',
                model: 'Antigravity Active Model',
                hasApiKey: false,
                agyBridgeMode: bridgeMode || 'director-hook',
                updatedAt: Date.now(),
              },
              agyBridgeUpdate:
                bridgeMode !== 'director-hook' && out.conversationId
                  ? {
                      hostConversationId: out.conversationId,
                      syncedLoreIds: triggeredLoreIds,
                      mergeWithPreviousLore: isIncremental,
                    }
                  : undefined,
            });
            if (bridgeMode === 'director-hook' && (turnToken || out.turnToken)) {
              markDirectorTurnDone(service.store.dataDir, (turnToken || out.turnToken)!);
            }
            sendSse(res, {
              type: 'done',
              chat: finalized.chat,
              nodeId: finalized.nodeId,
              settings: finalized.settings,
            });
          } else {
            sendSse(res, { type: 'error', error: 'AGY 后台会话未返回有效文本' });
          }
        } catch (err) {
          sendSse(res, {
            type: 'error',
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          activeAbortControllers.delete(chatId);
          res.end();
        }
        return;
      }

      sendJson(res, 404, { error: `Unknown endpoint: ${pathname}` });
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address() as { port: number };
  const apiBase = `http://127.0.0.1:${addr.port}`;
  service.setApiBase(apiBase);

  return {
    port: addr.port,
    apiBase,
    sessionToken,
    close: () =>
      new Promise<void>((resolve) => {
        for (const ctrl of activeAbortControllers.values()) ctrl.abort();
        activeAbortControllers.clear();
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

export function injectBootScript(html: string, boot: Record<string, unknown>): string {
  const safeJson = JSON.stringify(boot).replace(/</g, '\\u003c');
  const bootScript = `<script>window.__AGY_TAVERN_BOOT__=${safeJson};</script>`;
  const headMatch = /<head(?:\s[^>]*)?>/i.exec(html);
  if (headMatch && headMatch.index !== undefined) {
    const insertPos = headMatch.index + headMatch[0].length;
    return `${html.slice(0, insertPos)}\n    ${bootScript}${html.slice(insertPos)}`;
  }
  return `${bootScript}${html}`;
}

export function resolveUiHtmlFromDisk(candidates: string[]): string | null {
  for (const p of candidates) {
    if (p && existsSync(p)) {
      return readFileSync(p, 'utf-8');
    }
  }
  return null;
}
