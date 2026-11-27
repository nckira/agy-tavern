import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  commitDirectorTurnNarrative,
  formatDirectorSystemChunks,
  getStagedDirectorTurn,
  readDirectorState,
} from '../src/server/hooks/directorState.ts';
import { handlePreInvocation } from '../src/server/hooks/preInvocationHook.ts';
import { handleSessionStart } from '../src/server/hooks/sessionStartHook.ts';
import { TavernService } from '../src/server/tavernService.ts';

describe('Director-Hook lifecycle & streaming integration', () => {
  const createdDirs: string[] = [];

  function makeTempDataDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'agy-tavern-director-'));
    createdDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const d of createdDirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('keeps normal coding conversations and unrelated slash commands 100% untouched', () => {
    const dataDir = makeTempDataDir();

    expect(
      handlePreInvocation(
        { conversationId: 'conv-coding-1', lastUserInput: 'Fix the failing unit test' },
        dataDir,
      ),
    ).toEqual({});

    expect(
      handlePreInvocation(
        { conversationId: 'conv-coding-1', lastUserInput: '/compact' },
        dataDir,
      ),
    ).toEqual({});

    expect(
      handlePreInvocation(
        { conversationId: 'conv-coding-1', lastUserInput: '/plan build feature' },
        dataDir,
      ),
    ).toEqual({});

    expect(handleSessionStart({ conversationId: 'conv-coding-1' }, dataDir)).toEqual({});
  });

  it('toggles /rp and /rp off cleanly per conversation without injecting steps', () => {
    const dataDir = makeTempDataDir();

    expect(
      handlePreInvocation({ conversationId: 'conv-rp-1', lastUserInput: '/rp' }, dataDir),
    ).toEqual({});
    expect(readDirectorState(dataDir).rpBoundConversations['conv-rp-1']).toBeTypeOf('number');

    expect(
      handlePreInvocation({ conversationId: 'conv-rp-1', lastUserInput: '/rp off' }, dataDir),
    ).toEqual({});
    expect(readDirectorState(dataDir).rpBoundConversations['conv-rp-1']).toBeUndefined();
  });

  it('formats and chunks >18KB prompts cleanly in exact message order with prefill', () => {
    const bigSystem = Array.from({ length: 120 }, (_, i) => `Lore paragraph #${i}: ${'x'.repeat(220)}`).join('\n\n');
    const chunks = formatDirectorSystemChunks(
      [
        { role: 'system', content: bigSystem },
        { role: 'user', content: 'Hello there' },
        { role: 'assistant', content: 'Welcome back.' },
      ],
      { maxChunkChars: 18000, finalPrefill: 'She smiled softly.' },
    );

    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(18000);
    }
    const joined = chunks.join('\n\n');
    expect(joined).toContain('Lore paragraph #0:');
    expect(joined).toContain('Lore paragraph #119:');
    expect(joined).toContain('[User]\nHello there');
    expect(joined).toContain('[Assistant]\nWelcome back.');
    expect(joined).toContain('[Assistant]\nShe smiled softly.');
  });

  it('executes full director-hook prepare -> PreInvocation -> SessionStart -> streaming -> done -> DAG commit', async () => {
    const rootDir = makeTempDataDir();
    const dataDir = join(rootDir, 'plugin_data');
    const service = new TavernService(dataDir);
    const boot = await service.getBootstrap();

    const hostConn = boot.connections.find((c) => c.id === 'conn-agy-host');
    expect(hostConn).toBeDefined();
    expect(hostConn?.agyBridgeMode).toBe('director-hook');

    const activeChat = boot.chats[0];
    expect(activeChat).toBeDefined();

    // 1. Prepare director-hook turn
    const prep = (await service.dispatchAction('agyBridge.prepare', {
      chatId: activeChat.id,
      userMessage: '推开天文台的铜门，抬头望向星图。',
      connectionId: 'conn-agy-host',
    })) as {
      promptText: string;
      turnToken: string;
      bridgeMode: string;
      parentIdForReply: string | null;
      preview: unknown;
    };

    expect(prep.bridgeMode).toBe('director-hook');
    expect(prep.promptText).toContain(`[AT-DIRECTOR:${prep.turnToken}]`);
    expect(prep.promptText.split('\n')).toHaveLength(1);

    const staged = getStagedDirectorTurn(dataDir, prep.turnToken);
    expect(staged).not.toBeNull();
    expect(staged?.status).toBe('staged');
    expect(staged?.systemChunks.length).toBeGreaterThan(0);

    // 2. Main window PreInvocation dispatches tavern-writer and deduplicates subsequent calls
    const preOut1 = handlePreInvocation(
      {
        conversationId: 'conv-main-director',
        lastUserInput: prep.promptText,
        invocationNum: 1,
      },
      dataDir,
    );
    expect(preOut1.injectSteps?.length).toBe(1);
    const routerMsg = preOut1.injectSteps![0].systemMessage.systemMessage;
    expect(routerMsg).toContain('TypeName="tavern-writer"');
    expect(routerMsg).toContain(`[AT-WRITER:${prep.turnToken}]`);
    expect(getStagedDirectorTurn(dataDir, prep.turnToken)?.status).toBe('dispatched');

    const preOut2 = handlePreInvocation(
      {
        conversationId: 'conv-main-director',
        lastUserInput: prep.promptText,
        invocationNum: 2,
      },
      dataDir,
    );
    expect(preOut2).toEqual({});

    // 3. Spawned writer subagent triggers SessionStart and receives full system chunks
    const writerTranscript = join(rootDir, 'writer_transcript.jsonl');
    const sessionOut = handleSessionStart(
      {
        conversationId: 'conv-writer-subagent',
        transcriptPath: writerTranscript,
      },
      dataDir,
    );
    expect(sessionOut.injectSteps?.length).toBe(staged!.systemChunks.length);
    expect(sessionOut.injectSteps!.map((s) => s.systemMessage.systemMessage)).toEqual(
      staged!.systemChunks,
    );

    const afterSession = getStagedDirectorTurn(dataDir, prep.turnToken);
    expect(afterSession?.status).toBe('writing');
    expect(afterSession?.writerConversationId).toBe('conv-writer-subagent');
    expect(afterSession?.writerTranscriptPath).toBe(writerTranscript);

    // Writer subagent's own PreInvocation is isolated
    expect(
      handlePreInvocation(
        {
          conversationId: 'conv-writer-subagent',
          lastUserInput: `[AT-WRITER:${prep.turnToken}] Write the next story turn`,
        },
        dataDir,
      ),
    ).toEqual({});

    // 4. Streaming transcript updates surface live in agyBridge.poll
    mkdirSync(rootDir, { recursive: true });
    writeFileSync(
      writerTranscript,
      JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        content: `[AT-WRITER:${prep.turnToken}] Write the next story turn`,
      }) +
        '\n' +
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          status: 'RUNNING',
          thinking: '构思星图转动',
          content: '铜门发出一声沉闷的轻响',
        }) +
        '\n',
      'utf-8',
    );

    const streamingPoll = (await service.dispatchAction('agyBridge.poll', {
      chatId: activeChat.id,
      turnToken: prep.turnToken,
      bridgeMode: 'director-hook',
    })) as { status: string; content: string; reasoning: string };

    expect(streamingPoll.status).toBe('streaming');
    expect(streamingPoll.reasoning).toBe('构思星图转动');
    expect(streamingPoll.content).toBe('铜门发出一声沉闷的轻响');

    // 5. Final DONE transcript commits reply into DAG tree and marks director turn done
    writeFileSync(
      writerTranscript,
      JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        content: `[AT-WRITER:${prep.turnToken}] Write the next story turn`,
      }) +
        '\n' +
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          thinking: '构思星图转动与细节收束',
          content: '铜门发出一声沉闷的轻响，穹顶上的银质星轨缓缓亮起。',
        }) +
        '\n',
      'utf-8',
    );

    const donePoll = (await service.dispatchAction('agyBridge.poll', {
      chatId: activeChat.id,
      turnToken: prep.turnToken,
      bridgeMode: 'director-hook',
    })) as {
      status: string;
      content: string;
      reasoning: string;
      nodeId: string;
      chat: { nodes: Record<string, { content: string; reasoning?: string }> };
    };

    expect(donePoll.status).toBe('done');
    expect(donePoll.content).toBe('铜门发出一声沉闷的轻响，穹顶上的银质星轨缓缓亮起。');
    expect(donePoll.chat.nodes[donePoll.nodeId]?.content).toContain('穹顶上的银质星轨缓缓亮起');
    expect(donePoll.chat.nodes[donePoll.nodeId]?.reasoning).toBe('构思星图转动与细节收束');
    expect(getStagedDirectorTurn(dataDir, prep.turnToken)?.status).toBe('done');
  });

  it('supports tool-commit delivery mode (tavern_commit_turn) while streaming writer thinking live', async () => {
    const rootDir = makeTempDataDir();
    const dataDir = join(rootDir, 'plugin_data');
    const service = new TavernService(dataDir);
    const boot = await service.getBootstrap();

    const hostConn = boot.connections.find((c) => c.id === 'conn-agy-host')!;
    await service.dispatchAction('connection.upsert', {
      profile: {
        ...hostConn,
        agyBridgeMode: 'director-hook',
        agyDirectorDelivery: 'tool',
      },
    });

    const activeChat = boot.chats[0];
    const prep = (await service.dispatchAction('agyBridge.prepare', {
      chatId: activeChat.id,
      userMessage: '切换到 Tool Call 模式测试提交。',
      connectionId: 'conn-agy-host',
    })) as { promptText: string; turnToken: string; deliveryMode?: string };

    expect(prep.deliveryMode).toBe('tool');
    expect(getStagedDirectorTurn(dataDir, prep.turnToken)?.deliveryMode).toBe('tool');

    const preOut = handlePreInvocation(
      {
        conversationId: 'conv-main-tool',
        lastUserInput: prep.promptText,
        invocationNum: 1,
      },
      dataDir,
    );
    const routerMsg = preOut.injectSteps![0].systemMessage.systemMessage;
    expect(routerMsg).toContain('[DELIVERY:TOOL]');
    expect(routerMsg).toContain('tavern_commit_turn');

    const writerTranscript = join(rootDir, 'writer_tool_transcript.jsonl');
    handleSessionStart(
      {
        conversationId: 'conv-writer-tool',
        transcriptPath: writerTranscript,
      },
      dataDir,
    );

    mkdirSync(rootDir, { recursive: true });
    writeFileSync(
      writerTranscript,
      JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        content: `[AT-WRITER:${prep.turnToken}] [DELIVERY:TOOL]`,
      }) +
        '\n' +
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          status: 'RUNNING',
          thinking: '正在组织工具提交内容',
          content: '调用提交中...',
          tool_calls: [{ id: 'tc-1', name: 'tavern_commit_turn' }],
        }) +
        '\n',
      'utf-8',
    );

    const waitingPoll = (await service.dispatchAction('agyBridge.poll', {
      chatId: activeChat.id,
      turnToken: prep.turnToken,
      bridgeMode: 'director-hook',
    })) as { status: string; content: string; reasoning: string };

    expect(waitingPoll.status).toBe('streaming');
    expect(waitingPoll.reasoning).toBe('正在组织工具提交内容');
    expect(waitingPoll.content).toBe('');

    const fullNarrative = '这是通过 tavern_commit_turn 工具参数完整提交的剧情正文。';
    const committed = commitDirectorTurnNarrative(dataDir, prep.turnToken, fullNarrative);
    expect(committed?.committedNarrative).toBe(fullNarrative);

    const donePoll = (await service.dispatchAction('agyBridge.poll', {
      chatId: activeChat.id,
      turnToken: prep.turnToken,
      bridgeMode: 'director-hook',
    })) as {
      status: string;
      content: string;
      reasoning: string;
      nodeId: string;
      chat: { nodes: Record<string, { content: string; reasoning?: string }> };
    };

    expect(donePoll.status).toBe('done');
    expect(donePoll.content).toBe(fullNarrative);
    expect(donePoll.reasoning).toBe('正在组织工具提交内容');
    expect(donePoll.chat.nodes[donePoll.nodeId]?.content).toBe(fullNarrative);
    expect(getStagedDirectorTurn(dataDir, prep.turnToken)?.status).toBe('done');

    // Built-in connections are strictly locked against deletion
    expect(() => service.store.deleteConnection('conn-agy-host')).toThrow(/不可删除/);
    expect(service.store.listConnections().some((c) => c.id === 'conn-agy-host')).toBe(true);
  });
});
