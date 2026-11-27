import { describe, expect, it, vi } from 'vitest';
import { executeStScript } from '../src/core/slash/stScriptRunner.ts';
import { buildSandboxedSrcDoc, rewriteHostDomAccess } from '../src/core/regex/cardDomRewrite.ts';

describe('STscript Runner (executeStScript)', () => {
  it('supports pipelines, quoted pipes, {{pipe}} substitution, and named parameters', async () => {
    const echoes: string[] = [];
    const res = await executeStScript(
      '/pass "alpha | beta" | /setvar key=phrase "{{pipe}}" | /getvar phrase | /echo 结果:{{pipe}}',
      {
        onEcho: (text) => {
          echoes.push(text);
        },
      },
    );

    expect(res.variables.phrase).toBe('alpha | beta');
    expect(echoes).toEqual(['结果:alpha | beta']);
    expect(res.echoes).toEqual(['结果:alpha | beta']);
    expect(res.output).toBe('结果:alpha | beta');
  });

  it('executes /setvar, /getvar, /addvar, /incvar, /decvar, /delvar, and global variables', async () => {
    const res = await executeStScript(
      [
        '/setvar key=hp 80',
        '/addvar key=hp 15',
        '/incvar hp',
        '/decvar hp',
        '/decvar hp',
        '/setvar key=temp "to-delete"',
        '/delvar temp',
        '/setglobalvar key=world_rank S',
        '/getglobalvar world_rank',
      ].join(' | '),
      {
        variables: { existing: 'yes' },
        globalVariables: { prev: '1' },
      },
    );

    expect(res.variables.hp).toBe('94');
    expect(res.variables.existing).toBe('yes');
    expect(res.variables.temp).toBeUndefined();
    expect(res.globalVariables.world_rank).toBe('S');
    expect(res.globalVariables.prev).toBe('1');
    expect(res.output).toBe('S');
  });

  it('handles /send standalone and merges trailing /trigger or /gen', async () => {
    const onSend = vi.fn().mockResolvedValue('sent');
    const onTrigger = vi.fn();
    const onGen = vi.fn().mockResolvedValue('generated');

    await executeStScript('/send "你好，世界"', { onSend, onTrigger, onGen });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenLastCalledWith('你好，世界', { trigger: false });
    expect(onTrigger).not.toHaveBeenCalled();

    onSend.mockClear();
    await executeStScript('/send "推开门" | /trigger', { onSend, onTrigger, onGen });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenLastCalledWith('推开门', { trigger: true });
    expect(onTrigger).not.toHaveBeenCalled();

    onSend.mockClear();
    await executeStScript('/send "继续调查" | /gen', { onSend, onTrigger, onGen });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenLastCalledWith('继续调查', { trigger: true });
    expect(onGen).not.toHaveBeenCalled();

    await executeStScript('/trigger | /gen "补充描写"', { onTrigger, onGen });
    expect(onTrigger).toHaveBeenCalledTimes(1);
    expect(onGen).toHaveBeenCalledWith('补充描写');
  });

  it('handles /sendas, /sys, and deterministic /roll piped into /echo', async () => {
    const onSendAs = vi.fn();
    const onSys = vi.fn();

    const res = await executeStScript(
      "/roll 2d6+3 | /sendas name='艾琳 星轨' 检定点数={{pipe}} | /sys 判定完成 | /echo {{pipe}}",
      {
        rng: () => 0.5, // d6 -> 4 each => 4+4+3 = 11
        onSendAs,
        onSys,
      },
    );

    expect(onSendAs).toHaveBeenCalledWith('艾琳 星轨', '检定点数=11');
    expect(onSys).toHaveBeenCalledWith('判定完成');
    expect(res.output).toBe('判定完成');
  });
});

describe('cardDomRewrite (rewriteHostDomAccess)', () => {
  it('rewrites parent/top TavernHelper, Mvu, _, eventOn, and triggerSlash including optional chaining', () => {
    const raw = `<script>
      const th = window.parent?.TavernHelper || window.top.TavernHelper;
      const mvu = window.top?.Mvu || window.parent.Mvu;
      const val = window.parent?._.get(mvu.getMvuData(), 'stat_data.hp', 100);
      const val2 = window.top._.clamp(val, 0, 100);
      window.parent?.eventOn?.('mag_variable_update_ended', () => {});
      window.top.eventOn('app_ready', () => {});
      window.parent?.triggerSlash('/echo hi');
      window.top.triggerSlash('/roll 1d20');
      const keep = window.parent.__customInternal;
      window.parent.postMessage({ type: 'resizeIframe', height: 240 }, '*');
    </script>`;

    const rewritten = rewriteHostDomAccess(raw);
    expect(rewritten).toContain('window.TavernHelper || window.TavernHelper');
    expect(rewritten).toContain('window.Mvu || window.Mvu');
    expect(rewritten).toContain('window._.get(');
    expect(rewritten).toContain('window._.clamp(');
    expect(rewritten).toContain("window.eventOn?.('mag_variable_update_ended'");
    expect(rewritten).toContain("window.eventOn('app_ready'");
    expect(rewritten).toContain("window.triggerSlash('/echo hi')");
    expect(rewritten).toContain("window.triggerSlash('/roll 1d20')");
    expect(rewritten).toContain('window.parent.__customInternal');
    expect(rewritten).toContain("window.parent.postMessage({ type: 'resizeIframe'");

    const body = /<script>([\s\S]*?)<\/script>/.exec(rewritten)![1];
    expect(() => new Function(body)).not.toThrow();
  });
});

describe('SandboxedCardFrame bootScript & TavernHelper/Mvu/Lodash runtime', () => {
  it('emits relaxed CDN CSP and runs TavernHelper, Mvu, _, macros, events, and runSlash protocol', async () => {
    const srcDoc = buildSandboxedSrcDoc({
      html: '<div>Card</div>',
      frameId: 'frm-1',
      variables: { mood: 'calm' },
      structuredVariables: { stat_data: { hp: 85, bag: ['key'] } },
      globalVariables: { rank: 'A' },
      messages: [
        { message_id: 0, name: '艾琳', role: 'assistant', message: '你好。' },
        { message_id: 1, name: '旅人', role: 'user', message: '继续前进。' },
      ],
      composerText: 'draft',
      theme: 'dark',
    });

    expect(srcDoc).toContain("script-src 'unsafe-inline' 'unsafe-eval' https:");

    const match = /<script>([\s\S]*?)<\/script>/.exec(srcDoc);
    expect(match).not.toBeNull();
    const bootCode = match![1];

    const posted: Array<Record<string, unknown>> = [];
    const listeners: Record<string, Array<(ev: unknown) => void>> = {};
    const makeEl = () => ({
      id: '',
      type: '',
      value: '',
      addEventListener: () => {},
      classList: { contains: () => false },
    });

    const mockWindow: Record<string, unknown> = {
      HTMLTextAreaElement: function HTMLTextAreaElement() {},
      Event: function Event() {},
      parent: {
        postMessage: (payload: Record<string, unknown>) => {
          posted.push(payload);
        },
      },
      addEventListener: (name: string, fn: (ev: unknown) => void) => {
        if (!listeners[name]) listeners[name] = [];
        listeners[name].push(fn);
      },
    };
    mockWindow.window = mockWindow;

    const mockDocument = {
      createElement: () => makeEl(),
      body: makeEl(),
    };

    const runBoot = new Function(
      'window',
      'Window',
      'document',
      'Document',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      bootCode,
    );

    runBoot(
      mockWindow,
      { prototype: {} },
      mockDocument,
      { prototype: {} },
      () => 1,
      () => {},
    );

    const _ = mockWindow._ as Record<string, (...args: unknown[]) => unknown>;
    const th = mockWindow.TavernHelper as Record<string, (...args: unknown[]) => unknown>;
    const mvu = mockWindow.Mvu as {
      events: Record<string, string>;
      getMvuData: (opt?: unknown) => Record<string, unknown>;
      replaceMvuData: (data: unknown, opt?: unknown) => Record<string, unknown>;
    };

    expect(th.getTavernHelperVersion()).toBe('4.8.19');
    expect(th.getTavernVersion()).toBe('1.18.0');
    expect(mockWindow.getVariables).toBe(th.getVariables);
    expect(mockWindow.eventOn).toBe(th.eventOn);
    expect(mockWindow.triggerSlash).toBe(th.triggerSlash);
    expect(mvu.events.VARIABLE_UPDATE_ENDED).toBe('mag_variable_update_ended');
    expect(mvu.events.VARIABLE_UPDATE_STARTED).toBe('mag_variable_update_started');

    // Deep clone & stat_data
    const vars = th.getVariables() as Record<string, unknown>;
    expect(_.get(vars, 'stat_data.hp')).toBe(85);
    expect(_.get(vars, 'stat_data.bag[0]')).toBe('key');
    expect(_.clamp(150, 0, 100)).toBe(100);
    expect(_.isEqual({ a: [1, 2] }, { a: [1, 2] })).toBe(true);

    // insertVariables keeps existing keys and inserts missing ones
    th.insertVariables({ stat_data: { hp: 999, mp: 40 } });
    expect(_.get(th.getVariables(), 'stat_data.hp')).toBe(85);
    expect(_.get(th.getVariables(), 'stat_data.mp')).toBe(40);

    // updateVariablesWith + deleteVariable emit mutateVars
    th.updateVariablesWith((draft: Record<string, unknown>) => {
      _.set(draft, 'stat_data.hp', 70);
      return draft;
    });
    expect(_.get(mvu.getMvuData(), 'stat_data.hp')).toBe(70);
    th.deleteVariable('stat_data.mp');
    expect(_.has(th.getVariables(), 'stat_data.mp')).toBe(false);
    expect(posted.some((p) => p.type === 'mutateVars' && p.scope === 'chat')).toBe(true);

    // Macros & Chat messages
    expect(th.substitudeMacros('{{char}}对{{user}}说:{{lastMessage}}')).toBe(
      '艾琳对旅人说:继续前进。',
    );
    expect((th.getChatMessages(-1) as Array<{ message: string }>)[0].message).toBe('继续前进。');

    // Event bus & Mvu.replaceMvuData
    const eventsSeen: string[] = [];
    th.eventOn(mvu.events.VARIABLE_UPDATE_ENDED, () => eventsSeen.push('ended'));
    mvu.replaceMvuData({ stat_data: { hp: 100 } });
    expect(eventsSeen).toEqual(['ended']);
    expect(th.getButtonEvent('attack')).toBe('button_attack');

    // triggerSlash Promise pairing
    const slashPromise = th.triggerSlashWithResult('/roll 1d6') as Promise<string>;
    const slashMsg = posted.find((p) => p.type === 'runSlash');
    expect(slashMsg).toBeDefined();
    for (const fn of listeners.message || []) {
      fn({
        data: {
          source: 'agy-tavern-host',
          type: 'slashResult',
          requestId: slashMsg!.requestId,
          ok: true,
          result: '5',
        },
      });
    }
    await expect(slashPromise).resolves.toBe('5');

    // waitGlobalInitialized
    const waitFn = mockWindow.waitGlobalInitialized as (name: string) => Promise<unknown>;
    await expect(waitFn('Mvu')).resolves.toBe(mvu);
    await expect(waitFn('Missing')).resolves.toBe(th);
  });

  it('filters __mvu_stat_data__ and stat_data flat mirror keys in buildChatScopeCache and cleans on deleteVariable', () => {
    const srcDoc = buildSandboxedSrcDoc({
      html: '<div>MirrorTest</div>',
      frameId: 'frm-2',
      variables: {
        mood: 'calm',
        __mvu_stat_data__: JSON.stringify({ stat_data: { 艾琳: { 好感度: 55 } } }),
        stat_data: JSON.stringify({ 艾琳: { 好感度: 55 } }),
        艾琳: JSON.stringify({ 好感度: 55 }),
        '艾琳.好感度': '55',
        'stat_data.艾琳': JSON.stringify({ 好感度: 55 }),
        'stat_data.艾琳.好感度': '55',
      },
      structuredVariables: {
        stat_data: { 艾琳: { 好感度: 55 } },
      },
    });

    const bootCode = /<script>([\s\S]*?)<\/script>/.exec(srcDoc)![1];
    const posted: Array<Record<string, unknown>> = [];
    const makeEl = () => ({
      id: '',
      type: '',
      value: '',
      addEventListener: () => {},
      classList: { contains: () => false },
    });
    const mockWindow: Record<string, unknown> = {
      HTMLTextAreaElement: function HTMLTextAreaElement() {},
      Event: function Event() {},
      parent: { postMessage: (p: Record<string, unknown>) => posted.push(p) },
      addEventListener: () => {},
    };
    mockWindow.window = mockWindow;

    new Function(
      'window',
      'Window',
      'document',
      'Document',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      bootCode,
    )(
      mockWindow,
      { prototype: {} },
      { createElement: () => makeEl(), body: makeEl() },
      { prototype: {} },
      () => 1,
      () => {},
    );

    const th = mockWindow.TavernHelper as Record<string, (...args: unknown[]) => unknown>;
    const initialVars = th.getVariables() as Record<string, unknown>;
    expect(initialVars.__mvu_stat_data__).toBeUndefined();
    expect(initialVars['艾琳']).toBeUndefined();
    expect(initialVars['艾琳.好感度']).toBeUndefined();
    expect(initialVars['stat_data.艾琳']).toBeUndefined();
    expect(initialVars['stat_data.艾琳.好感度']).toBeUndefined();
    expect(initialVars.mood).toBe('calm');
    expect((initialVars.stat_data as Record<string, Record<string, unknown>>).艾琳.好感度).toBe(55);
    expect(th.substitudeMacros('{{getvar::艾琳.好感度}}')).toBe('55');

    const delRes = th.deleteVariable('艾琳.好感度') as {
      variables: Record<string, unknown>;
      delete_occurred: boolean;
    };
    expect(delRes.delete_occurred).toBe(true);
    expect(delRes.variables.__mvu_stat_data__).toBeUndefined();
    expect(delRes.variables['艾琳.好感度']).toBeUndefined();
    expect(
      (delRes.variables.stat_data as Record<string, Record<string, unknown>>).艾琳.好感度,
    ).toBeUndefined();

    const mutateCall = posted.find((p) => p.type === 'mutateVars');
    expect(mutateCall).toBeDefined();
    const emittedVars = mutateCall!.variables as Record<string, unknown>;
    expect(emittedVars.__mvu_stat_data__).toBeUndefined();
    expect(emittedVars['艾琳.好感度']).toBeUndefined();
  });
});
