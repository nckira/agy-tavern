import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostCapabilities,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import type { AppSettings, ChatSession, PromptPreviewResult } from '../../core/types.ts';

interface BootConfig {
  apiBase: string;
  token: string;
  dataDir?: string;
}

declare global {
  interface Window {
    __AGY_TAVERN_BOOT__?: BootConfig;
  }
}

export interface BridgeState {
  connectedToHost: boolean;
  hostCapabilities: McpUiHostCapabilities | undefined;
  hostContext: McpUiHostContext | undefined;
  apiBase: string;
  token: string;
  initialCardId?: string;
  initialView?: string;
}

export class TavernBridgeClient {
  public app: App | null = null;
  private boot: BootConfig = window.__AGY_TAVERN_BOOT__ || { apiBase: '', token: '' };
  private hostCapabilities: McpUiHostCapabilities | undefined;
  private hostContext: McpUiHostContext | undefined;
  private connectedToHost = false;
  private onContextChangeCallbacks = new Set<(state: BridgeState) => void>();
  private onToolPayloadCallbacks = new Set<(data: { cardId?: string; view?: string }) => void>();
  private assetDataUrlCache = new Map<string, string>();
  private activeRpcAbort: { chatId: string; jobId?: string; cancelled: boolean } | null = null;
  private lastBridgePrepByChat = new Map<
    string,
    {
      turnToken: string;
      bridgeMode: 'director-hook' | 'reuse' | 'new';
      conversationId?: string;
      preferredConversationId?: string;
      triggeredLoreIds: string[];
      isIncremental: boolean;
      parentIdForReply: string | null;
      preview: PromptPreviewResult;
    }
  >();

  public async init(): Promise<BridgeState> {
    const isEmbedded = typeof window !== 'undefined' && window.parent && window.parent !== window;
    if (!isEmbedded) {
      this.applyFallbackTheme();
      return this.getState();
    }

    const app = new App({ name: 'AgyTavern', version: '1.0.0' }, {});
    this.app = app;

    app.addEventListener('hostcontextchanged', (ctx) => {
      this.hostContext = { ...(this.hostContext || {}), ...ctx };
      if (ctx.theme) applyDocumentTheme(ctx.theme);
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      this.emitState();
    });

    app.addEventListener('toolinput', (params) => {
      const args = params.arguments as Record<string, unknown> | undefined;
      if (args) {
        const cardId = typeof args.cardId === 'string' ? args.cardId : undefined;
        const view = typeof args.view === 'string' ? args.view : undefined;
        this.onToolPayloadCallbacks.forEach((cb) => cb({ cardId, view }));
      }
    });

    app.addEventListener('toolresult', (result) => {
      const sc = result.structuredContent as Record<string, unknown> | undefined;
      if (sc) {
        if (typeof sc.apiBase === 'string' && typeof sc.token === 'string') {
          this.boot = {
            apiBase: sc.apiBase,
            token: sc.token,
            dataDir: typeof sc.dataDir === 'string' ? sc.dataDir : this.boot.dataDir,
          };
        }
        const cardId = typeof sc.activeCardId === 'string' ? sc.activeCardId : undefined;
        const view = typeof sc.view === 'string' ? sc.view : undefined;
        this.onToolPayloadCallbacks.forEach((cb) => cb({ cardId, view }));
        this.emitState();
      }
    });

    try {
      await Promise.race([
        app.connect(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Host handshake timeout')), 2500)),
      ]);
      this.connectedToHost = true;
      this.hostCapabilities = app.getHostCapabilities();
      this.hostContext = app.getHostContext();
      if (this.hostContext?.theme) applyDocumentTheme(this.hostContext.theme);
      if (this.hostContext?.styles?.variables) {
        applyHostStyleVariables(this.hostContext.styles.variables);
      }
    } catch {
      this.connectedToHost = false;
      this.applyFallbackTheme();
    }

    return this.getState();
  }

  private applyFallbackTheme(): void {
    const prefersLight =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-color-scheme: light)').matches;
    applyDocumentTheme(prefersLight ? 'light' : 'dark');
  }

  public getState(): BridgeState {
    return {
      connectedToHost: this.connectedToHost,
      hostCapabilities: this.hostCapabilities,
      hostContext: this.hostContext,
      apiBase: this.boot.apiBase,
      token: this.boot.token,
    };
  }

  public onStateChange(cb: (state: BridgeState) => void): () => void {
    this.onContextChangeCallbacks.add(cb);
    return () => this.onContextChangeCallbacks.delete(cb);
  }

  public onToolPayload(cb: (data: { cardId?: string; view?: string }) => void): () => void {
    this.onToolPayloadCallbacks.add(cb);
    return () => this.onToolPayloadCallbacks.delete(cb);
  }

  private emitState(): void {
    const s = this.getState();
    this.onContextChangeCallbacks.forEach((cb) => cb(s));
  }

  public getAssetUrl(filename?: string): string | undefined {
    if (!filename || !this.boot.apiBase) return undefined;
    return `${this.boot.apiBase}/api/assets/${encodeURIComponent(filename)}?token=${encodeURIComponent(this.boot.token)}`;
  }

  public async getAssetDataUrl(filename?: string): Promise<string | null> {
    if (!filename) return null;
    const cached = this.assetDataUrlCache.get(filename);
    if (cached) return cached;
    try {
      const res = await this.rpc<{ dataUrl: string | null }>('asset.getDataUrl', { filename });
      if (res?.dataUrl) {
        this.assetDataUrlCache.set(filename, res.dataUrl);
        return res.dataUrl;
      }
      return null;
    } catch {
      return null;
    }
  }

  public getExportPngUrl(cardId: string): string {
    return `${this.boot.apiBase}/api/cards/${encodeURIComponent(cardId)}/export.png?token=${encodeURIComponent(this.boot.token)}`;
  }

  public async rpc<T = unknown>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
    if (this.boot.apiBase) {
      try {
        const res = await fetch(`${this.boot.apiBase}/api/rpc`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Tavern-Token': this.boot.token,
          },
          body: JSON.stringify({ action, payload }),
        });
        if (res.ok) {
          const json = (await res.json()) as { result: T };
          return json.result;
        }
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `HTTP ${res.status}`);
      } catch (err) {
        if (!this.connectedToHost || !this.app) throw err;
        // Fallback via MCP App callServerTool if loopback fetch blocked
      }
    }

    if (this.connectedToHost && this.app) {
      const res = await this.app.callServerTool({
        name: 'tavern_rpc',
        arguments: { action, payload },
      });
      if (res.isError) {
        const msg = res.content?.find((c) => c.type === 'text')?.text || 'MCP RPC failed';
        throw new Error(msg);
      }
      const sc = res.structuredContent as { result?: T } | undefined;
      return sc?.result as T;
    }

    throw new Error('No backend API or MCP host connection available');
  }

  public canUseHostBridge(): boolean {
    return Boolean(this.connectedToHost && this.app && this.hostCapabilities?.message);
  }

  public async abortGeneration(chatId: string): Promise<void> {
    let jobId: string | undefined;
    if (this.activeRpcAbort && this.activeRpcAbort.chatId === chatId) {
      this.activeRpcAbort.cancelled = true;
      jobId = this.activeRpcAbort.jobId;
    }
    if (this.boot.apiBase) {
      await fetch(`${this.boot.apiBase}/api/chat/abort`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Tavern-Token': this.boot.token,
        },
        body: JSON.stringify({ chatId }),
      }).catch(() => {});
    }
    if (this.connectedToHost && this.app) {
      await this.callMcpRpc('chat.abortJob', { chatId, jobId }).catch(() => {});
    }
  }

  private async callMcpRpc<T = unknown>(
    action: string,
    payload: Record<string, unknown> = {},
  ): Promise<T> {
    if (!this.connectedToHost || !this.app) {
      throw new Error('No MCP host connection available');
    }
    const res = await this.app.callServerTool({
      name: 'tavern_rpc',
      arguments: { action, payload },
    });
    if (res.isError) {
      const msg = res.content?.find((c) => c.type === 'text')?.text || 'MCP RPC failed';
      throw new Error(msg);
    }
    const sc = res.structuredContent as { result?: T } | undefined;
    return sc?.result as T;
  }

  public async streamGenerate(opts: {
    chatId: string;
    userMessage?: string;
    regenerateNodeId?: string;
    connectionId: string;
    isAgyHostBridge: boolean;
    onStart?: (data: { chat: ChatSession; preview: PromptPreviewResult }) => void;
    onDelta: (text: string) => void;
    onThinking: (text: string) => void;
    onDone: (data: { chat: ChatSession; nodeId: string; settings?: AppSettings }) => void;
    onError: (message: string) => void;
  }): Promise<void> {
    const canRpc = Boolean(this.connectedToHost && this.app);
    if (!this.boot.apiBase && !canRpc) {
      opts.onError('缺少后端 SSE 与 MCP 宿主连接，无法进行生成。');
      return;
    }

    if (opts.isAgyHostBridge) {
      await this.runAgyHostBridgeStream(opts);
      return;
    }

    if (this.boot.apiBase) {
      try {
        const res = await fetch(`${this.boot.apiBase}/api/chat/generate`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Tavern-Token': this.boot.token,
          },
          body: JSON.stringify({
            chatId: opts.chatId,
            userMessage: opts.userMessage,
            regenerateNodeId: opts.regenerateNodeId,
            connectionId: opts.connectionId,
          }),
        });

        if (res.ok && res.body) {
          await this.consumeSseResponse(res.body, opts);
          return;
        }
        const errJson = (await res.json().catch(() => ({}))) as { error?: string };
        opts.onError(errJson.error || `生成请求失败 (HTTP ${res.status})`);
        return;
      } catch (err) {
        if (!canRpc) {
          opts.onError(err instanceof Error ? err.message : String(err));
          return;
        }
        // Loopback SSE fetch failed (e.g. after MCP server restart); fall back cleanly via MCP tavern_rpc.
      }
    }

    await this.runExternalGenerateViaRpc(opts);
  }

  private async runExternalGenerateViaRpc(opts: {
    chatId: string;
    userMessage?: string;
    regenerateNodeId?: string;
    connectionId: string;
    onStart?: (data: { chat: ChatSession; preview: PromptPreviewResult }) => void;
    onDelta: (text: string) => void;
    onThinking: (text: string) => void;
    onDone: (data: { chat: ChatSession; nodeId: string; settings?: AppSettings }) => void;
    onError: (message: string) => void;
  }): Promise<void> {
    const abortHandle = { chatId: opts.chatId, jobId: undefined as string | undefined, cancelled: false };
    this.activeRpcAbort = abortHandle;

    try {
      const startRes = await this.callMcpRpc<{
        jobId: string;
        chat: ChatSession;
        preview: PromptPreviewResult;
      }>('chat.generateStart', {
        chatId: opts.chatId,
        userMessage: opts.userMessage,
        regenerateNodeId: opts.regenerateNodeId,
        connectionId: opts.connectionId,
      });
      abortHandle.jobId = startRes.jobId;
      opts.onStart?.({ chat: startRes.chat, preview: startRes.preview });

      let emittedContent = '';
      let emittedThinking = '';
      const deadline = Date.now() + 180_000;

      while (Date.now() < deadline) {
        const poll = await this.callMcpRpc<{
          status: 'running' | 'done' | 'error';
          content: string;
          reasoning: string;
          chat?: ChatSession;
          nodeId?: string;
          settings?: AppSettings;
          error?: string;
        }>('chat.generatePoll', { jobId: startRes.jobId });

        if (poll.reasoning.length > emittedThinking.length) {
          opts.onThinking(poll.reasoning.slice(emittedThinking.length));
          emittedThinking = poll.reasoning;
        }
        if (poll.content.length > emittedContent.length) {
          opts.onDelta(poll.content.slice(emittedContent.length));
          emittedContent = poll.content;
        }

        if (poll.status === 'done' && poll.chat) {
          opts.onDone({
            chat: poll.chat,
            nodeId: poll.nodeId || '',
            settings: poll.settings,
          });
          return;
        }
        if (poll.status === 'error') {
          opts.onError(poll.error || '生成失败');
          return;
        }

        if (abortHandle.cancelled) {
          await new Promise((r) => setTimeout(r, 150));
          continue;
        }
        await new Promise((r) => setTimeout(r, 350));
      }

      opts.onError('生成轮询超时');
    } catch (err) {
      opts.onError(err instanceof Error ? err.message : String(err));
    } finally {
      if (this.activeRpcAbort === abortHandle) {
        this.activeRpcAbort = null;
      }
    }
  }

  private async runAgyHostBridgeStream(opts: {
    chatId: string;
    userMessage?: string;
    regenerateNodeId?: string;
    connectionId: string;
    onStart?: (data: { chat: ChatSession; preview: PromptPreviewResult }) => void;
    onDelta: (text: string) => void;
    onThinking: (text: string) => void;
    onDone: (data: { chat: ChatSession; nodeId: string; settings?: AppSettings }) => void;
    onError: (message: string) => void;
  }): Promise<void> {
    if (!this.canUseHostBridge() || !this.app) {
      opts.onError(
        '当前视图（例如全局独立视图）不支持 ui/message 宿主桥接。请切换为「外部/本地 API」或从右侧辅助面板（aux_pane）打开 AgyTavern 使用 AGY 原生桥接。',
      );
      return;
    }

    const prep = await this.rpc<{
      promptText: string;
      turnToken: string;
      bridgeMode: 'director-hook' | 'reuse' | 'new';
      isIncremental: boolean;
      triggeredLoreIds: string[];
      preferredConversationId: string;
      chatId: string;
      parentIdForReply: string | null;
      chat: ChatSession;
      preview: PromptPreviewResult;
    }>('agyBridge.prepare', {
      chatId: opts.chatId,
      userMessage: opts.userMessage,
      regenerateNodeId: opts.regenerateNodeId,
      connectionId: opts.connectionId,
    });

    opts.onStart?.({ chat: prep.chat, preview: prep.preview });

    const prepSnapshot = {
      turnToken: prep.turnToken,
      bridgeMode: prep.bridgeMode,
      preferredConversationId: prep.preferredConversationId || undefined,
      triggeredLoreIds: prep.triggeredLoreIds,
      isIncremental: prep.isIncremental,
      parentIdForReply: prep.parentIdForReply,
      preview: prep.preview,
    };
    this.lastBridgePrepByChat.set(prep.chatId, prepSnapshot);

    const messagePayload: Record<string, unknown> = {
      role: 'user',
      content: [{ type: 'text', text: prep.promptText }],
    };
    if (prep.bridgeMode === 'new') {
      messagePayload._meta = {
        'com.google.antigravity/message': { target: 'new' },
      };
    }

    const msgResult = await (
      this.app.sendMessage as unknown as (p: Record<string, unknown>) => Promise<Record<string, unknown>>
    )(messagePayload);

    if (msgResult.isError) {
      opts.onError('Antigravity 宿主拒绝了后台会话消息请求。');
      return;
    }

    const agyMeta = (msgResult._meta as Record<string, unknown> | undefined)?.[
      'com.google.antigravity/message'
    ] as Record<string, unknown> | undefined;
    const conversationId =
      typeof agyMeta?.conversationId === 'string'
        ? agyMeta.conversationId
        : typeof msgResult.conversationId === 'string'
          ? msgResult.conversationId
          : '';

    this.lastBridgePrepByChat.set(prep.chatId, {
      ...prepSnapshot,
      conversationId: conversationId || undefined,
    });

    if (prep.bridgeMode === 'new' && !conversationId) {
      opts.onError('宿主未返回后台会话 conversationId，请改用外部自定义 API 或检查 AGY 版本。');
      return;
    }

    if (this.boot.apiBase) {
      try {
        const watchRes = await fetch(`${this.boot.apiBase}/api/agy-bridge/watch`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Tavern-Token': this.boot.token,
          },
          body: JSON.stringify({
            chatId: prep.chatId,
            bridgeMode: prep.bridgeMode,
            conversationId: conversationId || undefined,
            preferredConversationId: prep.preferredConversationId || undefined,
            turnToken: prep.turnToken,
            triggeredLoreIds: prep.triggeredLoreIds,
            isIncremental: prep.isIncremental,
            parentIdForReply: prep.parentIdForReply,
            preview: prep.preview,
          }),
        });

        if (watchRes.ok && watchRes.body) {
          await this.consumeSseResponse(watchRes.body, opts);
          return;
        }
      } catch {
        // Loopback SSE fetch failed (e.g. MCP server restarted on a new port); fall back cleanly via MCP tavern_rpc.
      }
    }

    await this.pollAgyHostBridgeViaRpc({
      chatId: prep.chatId,
      bridgeMode: prep.bridgeMode,
      conversationId: conversationId || undefined,
      preferredConversationId: prep.preferredConversationId || undefined,
      turnToken: prep.turnToken,
      fallbackPrep: prepSnapshot,
      callbacks: opts,
    });
  }

  public async recaptureAgyHostReply(opts: {
    chatId: string;
    onDelta: (text: string) => void;
    onThinking: (text: string) => void;
    onDone: (data: { chat: ChatSession; nodeId: string; settings?: AppSettings }) => void;
    onError: (message: string) => void;
  }): Promise<void> {
    const canRpc = Boolean(this.connectedToHost && this.app);
    if (!this.boot.apiBase && !canRpc) {
      opts.onError('缺少后端连接，无法捕捉宿主回复。');
      return;
    }
    const cached = this.lastBridgePrepByChat.get(opts.chatId);

    if (this.boot.apiBase) {
      try {
        const watchRes = await fetch(`${this.boot.apiBase}/api/agy-bridge/watch`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Tavern-Token': this.boot.token,
          },
          body: JSON.stringify({
            chatId: opts.chatId,
            recapture: true,
            bridgeMode: cached?.bridgeMode,
            conversationId: cached?.conversationId,
            preferredConversationId: cached?.preferredConversationId,
            turnToken: cached?.turnToken,
            triggeredLoreIds: cached?.triggeredLoreIds,
            isIncremental: cached?.isIncremental,
            parentIdForReply: cached?.parentIdForReply,
            preview: cached?.preview,
          }),
        });
        if (watchRes.ok && watchRes.body) {
          await this.consumeSseResponse(watchRes.body, opts);
          return;
        }
        if (!canRpc) {
          const errJson = (await watchRes.json().catch(() => ({}))) as { error?: string };
          opts.onError(errJson.error || `重新捕捉失败 (HTTP ${watchRes.status})`);
          return;
        }
      } catch {
        if (!canRpc) {
          opts.onError('重新捕捉请求失败，请检查后端连接。');
          return;
        }
      }
    }

    await this.pollAgyHostBridgeViaRpc({
      chatId: opts.chatId,
      recapture: true,
      bridgeMode: cached?.bridgeMode,
      conversationId: cached?.conversationId,
      preferredConversationId: cached?.preferredConversationId,
      turnToken: cached?.turnToken || '',
      fallbackPrep: cached,
      callbacks: opts,
    });
  }

  private async pollAgyHostBridgeViaRpc(params: {
    chatId: string;
    recapture?: boolean;
    bridgeMode?: 'director-hook' | 'reuse' | 'new';
    conversationId?: string;
    preferredConversationId?: string;
    turnToken: string;
    fallbackPrep?: {
      bridgeMode?: 'director-hook' | 'reuse' | 'new';
      triggeredLoreIds: string[];
      isIncremental: boolean;
      parentIdForReply: string | null;
      preview: PromptPreviewResult;
    };
    callbacks: {
      onDelta: (text: string) => void;
      onThinking: (text: string) => void;
      onDone: (data: { chat: ChatSession; nodeId: string; settings?: AppSettings }) => void;
      onError: (message: string) => void;
    };
  }): Promise<void> {
    const abortHandle = { chatId: params.chatId, cancelled: false };
    this.activeRpcAbort = abortHandle;
    let deadline = Date.now() + 600_000;
    let emittedContent = '';
    let emittedThinking = '';
    let resolvedConvId = params.conversationId || '';

    try {
      while (!abortHandle.cancelled && Date.now() < deadline) {
        const poll = await this.callMcpRpc<{
          status: 'pending' | 'streaming' | 'done' | 'error';
          content: string;
          reasoning: string;
          conversationId: string;
          chat?: ChatSession;
          nodeId?: string;
          settings?: AppSettings;
          error?: string;
        }>('agyBridge.poll', {
          chatId: params.chatId,
          recapture: params.recapture || undefined,
          bridgeMode: params.bridgeMode || params.fallbackPrep?.bridgeMode,
          conversationId: resolvedConvId || undefined,
          preferredConversationId: params.preferredConversationId || undefined,
          turnToken: params.turnToken || undefined,
          ...(params.fallbackPrep
            ? {
                triggeredLoreIds: params.fallbackPrep.triggeredLoreIds,
                isIncremental: params.fallbackPrep.isIncremental,
                parentIdForReply: params.fallbackPrep.parentIdForReply,
                preview: params.fallbackPrep.preview,
              }
            : {}),
        });

        if (poll.conversationId) resolvedConvId = poll.conversationId;
        let hasGrowth = false;
        if (poll.reasoning && poll.reasoning.length > emittedThinking.length) {
          params.callbacks.onThinking(poll.reasoning.slice(emittedThinking.length));
          emittedThinking = poll.reasoning;
          hasGrowth = true;
        }
        if (poll.content && poll.content.length > emittedContent.length) {
          params.callbacks.onDelta(poll.content.slice(emittedContent.length));
          emittedContent = poll.content;
          hasGrowth = true;
        }
        if (hasGrowth || poll.status === 'streaming') {
          deadline = Math.max(deadline, Date.now() + 300_000);
        }

        if (poll.status === 'done' && poll.chat) {
          params.callbacks.onDone({
            chat: poll.chat,
            nodeId: poll.nodeId || '',
            settings: poll.settings,
          });
          return;
        }
        if (poll.status === 'error') {
          params.callbacks.onError(poll.error || 'AGY 会话返回错误');
          return;
        }

        await new Promise((r) => setTimeout(r, 400));
      }

      if (abortHandle.cancelled) {
        params.callbacks.onError('已停止等待 AGY 宿主响应');
      } else {
        params.callbacks.onError(
          emittedContent
            ? 'AGY 会话响应超时，已保留当前接收内容（若左侧模型还在写或已写完，可点「重新捕捉宿主回复」）。'
            : '未能读取到 AGY 宿主响应（transcript.jsonl 超时；若左侧模型仍在生成或已完成，请点击「重新捕捉宿主回复」）。',
        );
      }
    } catch (err) {
      params.callbacks.onError(err instanceof Error ? err.message : String(err));
    } finally {
      if (this.activeRpcAbort === abortHandle) {
        this.activeRpcAbort = null;
      }
    }
  }

  private async consumeSseResponse(
    body: ReadableStream<Uint8Array>,
    opts: {
      onStart?: (data: { chat: ChatSession; preview: PromptPreviewResult }) => void;
      onDelta: (text: string) => void;
      onThinking: (text: string) => void;
      onDone: (data: { chat: ChatSession; nodeId: string; settings?: AppSettings }) => void;
      onError: (message: string) => void;
    },
  ): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let gotDoneOrError = false;

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          try {
            const ev = JSON.parse(payload) as Record<string, unknown>;
            if (ev.type === 'start') {
              opts.onStart?.({
                chat: ev.chat as ChatSession,
                preview: ev.preview as PromptPreviewResult,
              });
            } else if (ev.type === 'delta' && typeof ev.text === 'string') {
              opts.onDelta(ev.text);
            } else if (ev.type === 'thinking' && typeof ev.text === 'string') {
              opts.onThinking(ev.text);
            } else if (ev.type === 'done') {
              gotDoneOrError = true;
              opts.onDone({
                chat: ev.chat as ChatSession,
                nodeId: String(ev.nodeId || ''),
                settings: ev.settings as AppSettings | undefined,
              });
            } else if (ev.type === 'error') {
              gotDoneOrError = true;
              opts.onError(String(ev.error || '未知错误'));
            }
          } catch {
            // ignore keepalive
          }
        }
      }
      if (!gotDoneOrError) {
        opts.onError('生成流意外中断');
      }
    } finally {
      reader.releaseLock();
    }
  }
}

export const bridgeClient = new TavernBridgeClient();
