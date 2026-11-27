import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, describe, expect, it } from 'vitest';
import { watchAgyConversationTranscript } from '../src/server/llm/drivers.ts';

const DEPLOYED_SERVER = join(
  homedir(),
  '.gemini',
  'config',
  'plugins',
  'agy-tavern',
  'dist',
  'server',
  'index.mjs',
);

describe('AgyTavern Deployed Plugin MCP + HTTP + SSE E2E Smoke Test', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'agy-tavern-smoke-'));
  const tempDataDir = join(tempRoot, 'plugin_data', 'agy-tavern');
  let mockServer: ReturnType<typeof createServer> | null = null;
  let mcpClient: Client | null = null;
  let transport: StdioClientTransport | null = null;

  afterAll(async () => {
    try {
      await mcpClient?.close();
    } catch {
      // ignore
    }
    try {
      await transport?.close();
    } catch {
      // ignore
    }
    if (mockServer) {
      await new Promise<void>((resolve) => mockServer!.close(() => resolve()));
    }
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it('completes MCP handshake, exposes entrypoints & CSP UI resource, previews recursive lore, round-trips PNG, and streams SSE', async () => {
    // 1. Start mock OpenAI SSE backend
    let capturedRequestBody: {
      messages?: Array<{ role: string; content: string | null }>;
      tools?: Array<{ function?: { name?: string } }>;
      tool_choice?: unknown;
    } | null = null;
    mockServer = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        capturedRequestBody = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as {
          messages?: Array<{ role: string; content: string | null }>;
          tools?: Array<{ function?: { name?: string } }>;
          tool_choice?: unknown;
        };

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        if (Array.isArray(capturedRequestBody?.tools) && capturedRequestBody.tools.length > 0) {
          const toolArgs = JSON.stringify({
            think_nya: '喵呜~ 认真构思星轨与雨夜光影细节喵！',
            game_content: '银色的星图在雨夜光影中流转。',
            options: '1. 询问星盘来源\n2. 查看窗外暴风\n3. 端起热茶',
            summary: '雨夜中，旅人与艾琳在星轨档案馆内展开初遇对话。',
            comment: '这波氛围拉满喵！',
          });
          const half = Math.floor(toolArgs.length / 2);
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        function: { name: 'soliumbra_reply', arguments: toolArgs.slice(0, half) },
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        function: { arguments: toolArgs.slice(half) },
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { reasoning_content: '正在校准星盘坐标...' } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: '星光照亮了回廊。' } }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content:
                    '<hud hp="98/100" mp="85/100" loc="暗影回廊" mood="欣慰" quests="继续探索" />',
                },
              },
            ],
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => mockServer!.listen(0, '127.0.0.1', () => resolve()));
    const mockPort = (mockServer.address() as { port: number }).port;

    // 2. Connect to deployed MCP server over stdio
    transport = new StdioClientTransport({
      command: 'node',
      args: [DEPLOYED_SERVER, '--data-dir', tempDataDir],
    });
    mcpClient = new Client({ name: 'smoke-test-client', version: '1.0.0' });
    await mcpClient.connect(transport);

    const toolsList = await mcpClient.listTools();
    const openTool = toolsList.tools.find((t) => t.name === 'open_tavern');
    expect(openTool).toBeDefined();
    expect((openTool?._meta?.ui as Record<string, unknown>)?.resourceUri).toBe(
      'ui://agy-tavern/app.html',
    );
    const agyUiMeta = openTool?._meta?.['com.google.antigravity/ui'] as {
      entrypoints: Array<{ type: string; title: string }>;
    };
    expect(agyUiMeta.entrypoints.map((e) => e.type)).toEqual(['global', 'aux_pane']);

    expect(toolsList.tools.some((t) => t.name === 'tavern_list_cards')).toBe(true);
    expect(toolsList.tools.some((t) => t.name === 'tavern_upsert_card')).toBe(true);
    expect(toolsList.tools.some((t) => t.name === 'tavern_upsert_lorebook')).toBe(true);

    // Verify empty {} entrypoint invocation succeeds
    const openRes = await mcpClient.callTool({ name: 'open_tavern', arguments: {} });
    expect(openRes.isError).not.toBe(true);

    // Verify UI resource & injected boot config + CSP
    const resList = await mcpClient.listResources();
    expect(resList.resources.some((r) => r.uri === 'ui://agy-tavern/app.html')).toBe(true);

    const uiResource = await mcpClient.readResource({ uri: 'ui://agy-tavern/app.html' });
    const item = uiResource.contents[0] as {
      mimeType?: string;
      text?: string;
      _meta?: { ui?: { csp?: { connectDomains?: string[] } } };
    };
    expect(item.mimeType).toBe('text/html;profile=mcp-app');
    const html = item.text || '';
    const bootMatch = /window\.__AGY_TAVERN_BOOT__=(\{[^;]+\});/.exec(html);
    expect(bootMatch).not.toBeNull();
    // Regression checks: boot script sits before the main module script, and no premature </script> or </head> splits the JS bundle
    const bootIdx = html.indexOf('window.__AGY_TAVERN_BOOT__=');
    const moduleIdx = html.indexOf('<script type="module"');
    expect(bootIdx).toBeGreaterThan(-1);
    expect(moduleIdx).toBeGreaterThan(bootIdx);
    expect((html.match(/<\/script>/gi) || []).length).toBe(2);
    expect(html.slice(html.lastIndexOf('</script>'))).toMatch(/<\/head>\s*<body>/i);
    const boot = JSON.parse(bootMatch![1]) as { apiBase: string; token: string };
    expect(boot.apiBase).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(item._meta?.ui?.csp?.connectDomains).toContain(boot.apiBase);

    // 3. Unauthorized check
    const unauth = await fetch(`${boot.apiBase}/api/bootstrap`);
    expect(unauth.status).toBe(401);

    // 4. Bootstrap check
    const bootRes = await fetch(`${boot.apiBase}/api/bootstrap`, {
      headers: { 'X-Tavern-Token': boot.token },
    });
    expect(bootRes.status).toBe(200);
    const bootJson = (await bootRes.json()) as {
      cards: Array<{ id: string; name: string }>;
      presets: Array<{ id: string; name: string; regexScripts?: unknown[] }>;
      chats: Array<{ id: string }>;
    };
    expect(bootJson.cards[0]?.id).toBe('card-irene-astral');
    const defaultPreset = bootJson.presets.find((p) => p.id === 'preset-default-st');
    expect(defaultPreset).toBeDefined();
    const chatId = bootJson.chats[0].id;

    // 5. Prompt preview X-Ray check (triggers constant + keyword + recursive lore)
    const previewRes = await fetch(`${boot.apiBase}/api/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Tavern-Token': boot.token,
      },
      body: JSON.stringify({
        action: 'prompt.preview',
        payload: {
          chatId,
          draftUserMessage: '请带我参观星轨档案馆吧。',
        },
      }),
    });
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      result: {
        triggeredLore: Array<{ entryTitle: string; recursionStep: number }>;
      };
    };
    expect(
      previewJson.result.triggeredLore.some((t) => t.entryTitle.includes('星轨档案馆')),
    ).toBe(true);
    expect(
      previewJson.result.triggeredLore.some((t) => t.recursionStep >= 1),
    ).toBe(true);

    // 6. Export starter card PNG and re-import over HTTP
    const pngRes = await fetch(
      `${boot.apiBase}/api/cards/card-irene-astral/export.png?token=${encodeURIComponent(boot.token)}`,
    );
    expect(pngRes.status).toBe(200);
    const pngBuf = Buffer.from(await pngRes.arrayBuffer());
    const reimportRes = await fetch(`${boot.apiBase}/api/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Tavern-Token': boot.token,
      },
      body: JSON.stringify({
        action: 'card.import',
        payload: {
          filename: 'irene.png',
          contentBase64: pngBuf.toString('base64'),
        },
      }),
    });
    expect(reimportRes.status).toBe(200);
    const reimportData = (await reimportRes.json()) as {
      result: { id: string; name: string; alternateGreetings: string[] };
    };
    expect(reimportData.result.name).toBe('艾琳·星轨');
    expect(reimportData.result.alternateGreetings.length).toBe(2);

    // 7. Upsert mock OpenAI connection and verify SSE streaming generation
    await fetch(`${boot.apiBase}/api/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Tavern-Token': boot.token,
      },
      body: JSON.stringify({
        action: 'connection.upsert',
        payload: {
          profile: {
            id: 'conn-mock-openai',
            name: 'Mock OpenAI SSE',
            driver: 'openai-compatible',
            baseUrl: `http://127.0.0.1:${mockPort}/v1`,
            model: 'mock-gpt',
            hasApiKey: true,
            updatedAt: Date.now(),
          },
          apiKey: 'sk-mock-secret-1234',
        },
      }),
    });

    const sseRes = await fetch(`${boot.apiBase}/api/chat/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Tavern-Token': boot.token,
      },
      body: JSON.stringify({
        chatId,
        userMessage: '我走向档案馆深处。',
        connectionId: 'conn-mock-openai',
      }),
    });
    expect(sseRes.status).toBe(200);
    const sseText = await sseRes.text();
    expect(sseText).toContain('"type":"thinking"');
    expect(sseText).toContain('"type":"delta"');
    expect(sseText).toContain('"type":"done"');
    expect(sseText).toContain('星光照亮了回廊。');

    // Verify assembled messages sent to mock LLM included system profile + user message
    const sentMsgs =
      (capturedRequestBody as { messages?: Array<{ role: string; content: string }> } | null)
        ?.messages || [];
    expect(sentMsgs.some((m) => m.content.includes('艾琳·星轨'))).toBe(true);
    expect(sentMsgs.some((m) => m.content.includes('我走向档案馆深处。'))).toBe(true);

    // Verify API key is masked in bootstrap
    const verifyBoot = await (
      await fetch(`${boot.apiBase}/api/bootstrap`, {
        headers: { 'X-Tavern-Token': boot.token },
      })
    ).json() as {
      connections: Array<{
        id: string;
        name: string;
        driver: string;
        baseUrl: string;
        model: string;
        hasApiKey: boolean;
        agyBridgeMode?: string;
        apiKeyMasked?: string;
        updatedAt: number;
      }>;
    };
    const mockConn = verifyBoot.connections.find((c) => c.id === 'conn-mock-openai');
    expect(mockConn?.apiKeyMasked).toBe('sk-m••••1234');

    const defaultHostConn = verifyBoot.connections.find((c) => c.id === 'conn-agy-host');
    expect(defaultHostConn?.agyBridgeMode).toBe('director-hook');

    // 8. Verify AGY Host Bridge reuse (incremental) & resync lifecycle on deployed server
    const switchReuseRes = await fetch(`${boot.apiBase}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tavern-Token': boot.token },
      body: JSON.stringify({
        action: 'connection.upsert',
        payload: {
          profile: {
            ...defaultHostConn!,
            agyBridgeMode: 'reuse',
          },
        },
      }),
    });
    expect(switchReuseRes.status).toBe(200);

    const newChatRes = await fetch(`${boot.apiBase}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tavern-Token': boot.token },
      body: JSON.stringify({ action: 'chat.new', payload: { cardId: 'card-irene-astral' } }),
    });
    const reuseChat = ((await newChatRes.json()) as { result: { id: string } }).result;

    // Turn 1 prepare (must be full packet in reuse mode because chat isn't synced yet)
    const prep1Res = await fetch(`${boot.apiBase}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tavern-Token': boot.token },
      body: JSON.stringify({
        action: 'agyBridge.prepare',
        payload: {
          chatId: reuseChat.id,
          userMessage: '我想看看星图。',
          connectionId: 'conn-agy-host',
        },
      }),
    });
    const prep1 = (
      (await prep1Res.json()) as {
        result: {
          bridgeMode: string;
          isIncremental: boolean;
          turnToken: string;
          promptText: string;
          parentIdForReply: string | null;
          triggeredLoreIds: string[];
          preview: unknown;
        };
      }
    ).result;
    expect(prep1.bridgeMode).toBe('reuse');
    expect(prep1.isIncremental).toBe(false);
    expect(prep1.promptText.startsWith(`[AT-TURN:${prep1.turnToken}]`)).toBe(true);
    expect(prep1.promptText).toContain('<SYSTEM_CONTEXT>');

    // Simulate AGY writing Turn 1 transcript to <tempRoot>/brain/<fakeConvId>/.system_generated/logs/transcript.jsonl
    const fakeConvId = 'conv-reuse-12345678';
    const fakeLogsDir = join(tempRoot, 'brain', fakeConvId, '.system_generated', 'logs');
    mkdirSync(fakeLogsDir, { recursive: true });
    const transcriptFile = join(fakeLogsDir, 'transcript.jsonl');
    writeFileSync(
      transcriptFile,
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', status: 'DONE', content: 'old question' }),
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', content: 'OLD REPLY MUST BE IGNORED' }),
        JSON.stringify({ step_index: 2, type: 'USER_INPUT', status: 'DONE', content: prep1.promptText }),
        JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', status: 'DONE', content: '艾琳指向穹顶星图。' }),
      ].join('\n') + '\n',
      'utf-8',
    );

    const watch1Res = await fetch(`${boot.apiBase}/api/agy-bridge/watch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tavern-Token': boot.token },
      body: JSON.stringify({
        chatId: reuseChat.id,
        turnToken: prep1.turnToken,
        triggeredLoreIds: prep1.triggeredLoreIds,
        isIncremental: prep1.isIncremental,
        parentIdForReply: prep1.parentIdForReply,
        preview: prep1.preview,
      }),
    });
    expect(watch1Res.status).toBe(200);
    const watch1Text = await watch1Res.text();
    expect(watch1Text).toContain('艾琳指向穹顶星图。');
    expect(watch1Text).not.toContain('OLD REPLY MUST BE IGNORED');

    const doneMatch = /data:\s*(\{"type":"done"[^\n]+\})/.exec(watch1Text);
    expect(doneMatch).not.toBeNull();
    const donePayload = JSON.parse(doneMatch![1]) as {
      nodeId: string;
      chat: { agyBridgeState?: { hostConversationId: string; syncedLeafNodeId: string } };
    };
    expect(donePayload.chat.agyBridgeState?.hostConversationId).toBe(fakeConvId);
    expect(donePayload.chat.agyBridgeState?.syncedLeafNodeId).toBe(donePayload.nodeId);

    // Turn 2 prepare: sequential turn with newly triggered lore keyword ("星轨档案馆") -> incremental!
    const prep2Res = await fetch(`${boot.apiBase}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tavern-Token': boot.token },
      body: JSON.stringify({
        action: 'agyBridge.prepare',
        payload: {
          chatId: reuseChat.id,
          userMessage: '带我参观星轨档案馆吧。',
          connectionId: 'conn-agy-host',
        },
      }),
    });
    const prep2 = (
      (await prep2Res.json()) as {
        result: {
          isIncremental: boolean;
          turnToken: string;
          promptText: string;
          preferredConversationId: string;
        };
      }
    ).result;
    expect(prep2.isIncremental).toBe(true);
    expect(prep2.preferredConversationId).toBe(fakeConvId);
    expect(prep2.promptText.startsWith(`[AT-TURN:${prep2.turnToken}]`)).toBe(true);
    expect(prep2.promptText).toContain('<NEW_WORLD_INFO>');
    expect(prep2.promptText).not.toContain('<SYSTEM_CONTEXT>');
    expect(prep2.promptText.length).toBeLessThan(prep1.promptText.length);

    // Swipe regenerate prepare: must fall back to full packet with BRANCH RESYNC notice
    const prepSwipeRes = await fetch(`${boot.apiBase}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tavern-Token': boot.token },
      body: JSON.stringify({
        action: 'agyBridge.prepare',
        payload: {
          chatId: reuseChat.id,
          regenerateNodeId: donePayload.nodeId,
          connectionId: 'conn-agy-host',
        },
      }),
    });
    const prepSwipe = (
      (await prepSwipeRes.json()) as {
        result: { isIncremental: boolean; promptText: string };
      }
    ).result;
    expect(prepSwipe.isIncremental).toBe(false);
    expect(prepSwipe.promptText).toContain('[BRANCH RESYNC:');

    // 9. Verify synthetic SPreset tool-calling generation + streaming unpack + noteAutoClear
    await fetch(`${boot.apiBase}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tavern-Token': boot.token },
      body: JSON.stringify({
        action: 'preset.save',
        payload: {
          id: 'preset-smoke-spreset',
          name: 'Smoke SPreset Fixture',
          blocks: [
            {
              id: 'sp-init',
              name: 'Init',
              kind: 'custom',
              role: 'system',
              enabled: true,
              content: '{{trim}}<run_tool_replacement><<<|catgodml|enableMenu>>>',
            },
            {
              id: 'sp-think',
              name: 'Think',
              kind: 'custom',
              role: 'system',
              enabled: true,
              content: '<<<|catgodml|registerThinkingStep:10:校验:检查场景>>>',
            },
          ],
          authorNote: { enabled: false, content: '', depth: 4, role: 'system', interval: 1 },
          params: {
            maxContextTokens: 8192,
            maxResponseTokens: 1024,
            temperature: 0.8,
            topP: 0.95,
            minP: 0,
            frequencyPenalty: 0,
            presencePenalty: 0,
            stream: true,
            stopStrings: [],
          },
          spreset: { enabled: true, toolCalling: true },
          updatedAt: Date.now(),
        },
      }),
    });

    await fetch(`${boot.apiBase}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tavern-Token': boot.token },
      body: JSON.stringify({
        action: 'settings.update',
        payload: {
          activePresetId: 'preset-smoke-spreset',
          catgodOracle: {
            mode: 'theater',
            autoReturn: true,
            deepThink: true,
            noteText: '测试小纸条：强化雨夜光影',
            noteAutoClear: true,
          },
        },
      }),
    });

    const catgodSseRes = await fetch(`${boot.apiBase}/api/chat/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tavern-Token': boot.token },
      body: JSON.stringify({
        chatId,
        userMessage: '我望向窗外的以太暴雨。',
        connectionId: 'conn-mock-openai',
      }),
    });
    expect(catgodSseRes.status).toBe(200);
    const catgodSseText = await catgodSseRes.text();
    const catgodReq = capturedRequestBody as {
      tools?: Array<{ function?: { name?: string } }>;
      tool_choice?: unknown;
    } | null;
    expect(catgodReq?.tool_choice).toBe('required');
    expect(catgodReq?.tools?.some((t) => t.function?.name === 'soliumbra_reply')).toBe(
      true,
    );
    expect(catgodSseText).toContain('银色的星图在雨夜光影中流转。');
    expect(catgodSseText).toContain('<think_nya>');
    expect(catgodSseText).toContain('<options>');
    const catgodDoneMatch = /data:\s*(\{"type":"done"[^\n]+\})/.exec(catgodSseText);
    expect(catgodDoneMatch).not.toBeNull();
    const catgodDone = JSON.parse(catgodDoneMatch![1]) as {
      settings?: { catgodOracle?: { noteText: string } };
    };
    expect(catgodDone.settings?.catgodOracle?.noteText).toBe('');

    // 10. Verify pure MCP tavern_rpc fallbacks (immune to loopback port change / host CSP)
    const assetRpc = await mcpClient.callTool({
      name: 'tavern_rpc',
      arguments: {
        action: 'asset.getDataUrl',
        payload: { filename: 'card-irene-astral.png' },
      },
    });
    expect(assetRpc.isError).not.toBe(true);
    const assetSc = assetRpc.structuredContent as { result?: { dataUrl?: string } };
    expect(assetSc.result?.dataUrl).toMatch(/^data:image\/png;base64,/);

    // 10b. Verify agyBridge.poll discovers turn, finalizes once, and is idempotent on repeat poll
    const rpcChatRes = await mcpClient.callTool({
      name: 'tavern_rpc',
      arguments: { action: 'chat.new', payload: { cardId: 'card-irene-astral' } },
    });
    const rpcChatId = (rpcChatRes.structuredContent as { result: { id: string } }).result.id;
    const rpcPrepRes = await mcpClient.callTool({
      name: 'tavern_rpc',
      arguments: {
        action: 'agyBridge.prepare',
        payload: { chatId: rpcChatId, userMessage: 'RPC降级测试回合', connectionId: 'conn-agy-host' },
      },
    });
    const rpcPrep = (
      rpcPrepRes.structuredContent as {
        result: { turnToken: string; promptText: string };
      }
    ).result;
    const rpcConvId = 'conv-rpc-fallback-99';
    const rpcLogsDir = join(tempRoot, 'brain', rpcConvId, '.system_generated', 'logs');
    mkdirSync(rpcLogsDir, { recursive: true });
    writeFileSync(
      join(rpcLogsDir, 'transcript.jsonl'),
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', status: 'DONE', content: rpcPrep.promptText }),
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', thinking: '思索中', content: 'RPC降级回复成功！' }),
      ].join('\n') + '\n',
      'utf-8',
    );
    const poll1 = (
      (
        await mcpClient.callTool({
          name: 'tavern_rpc',
          arguments: { action: 'agyBridge.poll', payload: { chatId: rpcChatId, turnToken: rpcPrep.turnToken } },
        })
      ).structuredContent as {
        result: { status: string; content: string; nodeId: string; chat: { nodes: Record<string, unknown> } };
      }
    ).result;
    expect(poll1.status).toBe('done');
    expect(poll1.content).toBe('RPC降级回复成功！');
    const poll2 = (
      (
        await mcpClient.callTool({
          name: 'tavern_rpc',
          arguments: { action: 'agyBridge.poll', payload: { chatId: rpcChatId, turnToken: rpcPrep.turnToken } },
        })
      ).structuredContent as {
        result: { status: string; nodeId: string; chat: { nodes: Record<string, unknown> } };
      }
    ).result;
    expect(poll2.nodeId).toBe(poll1.nodeId);
    expect(Object.keys(poll2.chat.nodes).length).toBe(Object.keys(poll1.chat.nodes).length);

    // 10c. Verify chat.generateStart + chat.generatePoll over pure MCP tavern_rpc
    const genStart = (
      (
        await mcpClient.callTool({
          name: 'tavern_rpc',
          arguments: {
            action: 'chat.generateStart',
            payload: { chatId: rpcChatId, userMessage: '外部RPC流式轮询', connectionId: 'conn-mock-openai' },
          },
        })
      ).structuredContent as { result: { jobId: string } }
    ).result;
    expect(genStart.jobId).toMatch(/^job-/);
    let genStatus = 'running';
    let genContent = '';
    for (let attempt = 0; attempt < 25; attempt++) {
      const p = (
        (
          await mcpClient.callTool({
            name: 'tavern_rpc',
            arguments: { action: 'chat.generatePoll', payload: { jobId: genStart.jobId } },
          })
        ).structuredContent as { result: { status: string; content: string } }
      ).result;
      genStatus = p.status;
      genContent = p.content;
      if (genStatus !== 'running') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(genStatus).toBe('done');
    expect(genContent).toContain('银色的星图在雨夜光影中流转。');

    // 11. Verify per-conversation save isolation in bootstrap({ isAuxPane: true })
    // Bound conversation conv-rpc-fallback-99 has progressed chat rpcChatId;
    // creating a brand-new AGY conversation without [AT-TURN:] must auto-open a clean Floor #1 save!
    const brandNewConvDir = join(tempRoot, 'brain', 'conv-brand-new-001', '.system_generated', 'logs');
    mkdirSync(brandNewConvDir, { recursive: true });
    writeFileSync(
      join(brandNewConvDir, 'transcript.jsonl'),
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', status: 'DONE', content: '新开的普通对话' }) + '\n',
      'utf-8',
    );
    const auxBootNew = (
      (
        await mcpClient.callTool({
          name: 'tavern_rpc',
          arguments: { action: 'bootstrap', payload: { isAuxPane: true } },
        })
      ).structuredContent as {
        result: {
          settings: { activeChatIdByCard: Record<string, string>; globalLorebookIds: string[] };
          chats: Array<{ id: string; nodes: Record<string, { parentId: string | null }> }>;
        };
      }
    ).result;
    // Clean migration removes Irene's lorebook from globalLorebookIds
    expect(auxBootNew.settings.globalLorebookIds).not.toContain('lore-irene-archivum');
    const newActiveChatId = auxBootNew.settings.activeChatIdByCard['card-irene-astral'];
    expect(newActiveChatId).not.toBe(rpcChatId);
    const newActiveChat = auxBootNew.chats.find((c) => c.id === newActiveChatId);
    expect(newActiveChat).toBeDefined();
    expect(Object.keys(newActiveChat!.nodes).length).toBe(3);
    expect(Object.values(newActiveChat!.nodes).every((n) => n.parentId === null)).toBe(true);
    // Earlier progressed chat must remain preserved in chats list
    expect(auxBootNew.chats.some((c) => c.id === rpcChatId)).toBe(true);

    // 12. Verify post-timeout / restart recapture over agyBridge.poll({ recapture: true }) without cached prep or token
    const recChatRes = await mcpClient.callTool({
      name: 'tavern_rpc',
      arguments: { action: 'chat.new', payload: { cardId: 'card-irene-astral' } },
    });
    const recChatId = (recChatRes.structuredContent as { result: { id: string } }).result.id;
    const recPrepRes = await mcpClient.callTool({
      name: 'tavern_rpc',
      arguments: {
        action: 'agyBridge.prepare',
        payload: {
          chatId: recChatId,
          userMessage: '帮我重抓这条长设定猫娘回复',
          connectionId: 'conn-agy-host',
        },
      },
    });
    const recPrep = (
      recPrepRes.structuredContent as {
        result: { turnToken: string; promptText: string };
      }
    ).result;
    const recConvId = 'conv-recapture-test-007';
    const recLogsDir = join(tempRoot, 'brain', recConvId, '.system_generated', 'logs');
    mkdirSync(recLogsDir, { recursive: true });
    writeFileSync(
      join(recLogsDir, 'transcript.jsonl'),
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', status: 'DONE', content: recPrep.promptText }),
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', content: '重新捕捉到的完整回复！' }),
      ].join('\n') + '\n',
      'utf-8',
    );
    // Call agyBridge.poll WITHOUT passing turnToken/preview (exercises persisted pendingTurn + fallback user-message match)
    const recPoll = (
      (
        await mcpClient.callTool({
          name: 'tavern_rpc',
          arguments: { action: 'agyBridge.poll', payload: { chatId: recChatId, recapture: true } },
        })
      ).structuredContent as {
        result: { status: string; content: string; conversationId: string };
      }
    ).result;
    expect(recPoll.status).toBe('done');
    expect(recPoll.conversationId).toBe(recConvId);
    expect(recPoll.content).toBe('重新捕捉到的完整回复！');
  });

  it('watchAgyConversationTranscript auto-discovers conversationId by turnToken and skips prior turns', async () => {
    const unitRoot = mkdtempSync(join(tmpdir(), 'agy-watch-unit-'));
    try {
      const hintDir = join(unitRoot, 'plugin_data', 'agy-tavern');
      const convId = 'conv-unit-abcdef12';
      const logsDir = join(unitRoot, 'brain', convId, '.system_generated', 'logs');
      mkdirSync(logsDir, { recursive: true });
      const turnToken = 'tok998877';
      writeFileSync(
        join(logsDir, 'transcript.jsonl'),
        [
          JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Previous turn' }),
          JSON.stringify({ step_index: 2, type: 'USER_INPUT', status: 'DONE', content: `[AT-TURN:${turnToken}]\nHello` }),
          JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', status: 'DONE', thinking: 'hmm', content: 'Target reply' }),
        ].join('\n') + '\n',
        'utf-8',
      );

      let deltas = '';
      let think = '';
      const ac = new AbortController();
      const res = await watchAgyConversationTranscript({
        conversationId: '',
        turnToken,
        dataDirHint: hintDir,
        signal: ac.signal,
        callbacks: {
          onDelta: (d) => {
            deltas += d;
          },
          onThinking: (t) => {
            think += t;
          },
        },
        timeoutMs: 3000,
      });

      expect(res.conversationId).toBe(convId);
      expect(res.content).toBe('Target reply');
      expect(deltas).toBe('Target reply');
      expect(think).toBe('hmm');
    } finally {
      rmSync(unitRoot, { recursive: true, force: true });
    }
  });
});
