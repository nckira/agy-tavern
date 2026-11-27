import { describe, expect, it } from 'vitest';
import {
  MVU_FLAT_SNAPSHOT_KEY,
  applyMvuUpdatesFromText,
  deepClone,
  extractStructuredState,
  getByPath,
  insertByPath,
  serializeStructuredToFlat,
  setByPath,
  unsetByPath,
  type MvuState,
} from '../src/core/mvu/mvuEngine.ts';
import { evaluateEjsTemplate } from '../src/core/prompt/ejsEngine.ts';
import type { Lorebook } from '../src/core/types.ts';

describe('MVU Engine (mvuEngine.ts)', () => {
  it('supports deepClone, getByPath, setByPath, insertByPath, unsetByPath with stat_data & bracket indices', () => {
    const state: MvuState = {
      stat_data: {
        主角: { 生命值: 100, 魔力: 40 },
        好感度: 50,
        背包: [
          { 名称: '铁剑', 数量: 1 },
          { 名称: '治疗药水', 数量: 3 },
        ],
      },
      meta: 'root-meta',
    };

    const cloned = deepClone(state);
    expect(cloned).toEqual(state);
    expect(cloned).not.toBe(state);

    // Priority stat_data lookup + fallback to root
    expect(getByPath(state, '主角.生命值')).toBe(100);
    expect(getByPath(state, 'stat_data.主角.生命值')).toBe(100);
    expect(getByPath(state, '背包[1].数量')).toBe(3);
    expect(getByPath(state, 'meta')).toBe('root-meta');

    // Mutation via helpers
    setByPath(state, '背包[0].数量', 2);
    setByPath(state, '新区域.天气', '晴朗');
    expect(getByPath(state, 'stat_data.背包[0].数量')).toBe(2);
    expect(getByPath(state, 'stat_data.新区域.天气')).toBe('晴朗');

    // insertByPath: array push, 3-arg object set, 2-arg object merge
    insertByPath(state, '背包', { 名称: '魔法卷轴', 数量: 1 });
    expect((getByPath(state, '背包') as unknown[]).length).toBe(3);

    insertByPath(state, '主角', '称号', '星界旅人');
    expect(getByPath(state, '主角.称号')).toBe('星界旅人');

    insertByPath(state, '主角', { 敏捷: 18, 幸运: 12 });
    expect(getByPath(state, '主角.敏捷')).toBe(18);
    expect(getByPath(state, '主角.幸运')).toBe(12);

    // unsetByPath
    expect(unsetByPath(state, '主角.幸运')).toBe(true);
    expect(getByPath(state, '主角.幸运')).toBeUndefined();
    expect(unsetByPath(state, '背包', 1)).toBe(true);
    expect((getByPath(state, '背包') as Array<{ 名称: string }>).map((x) => x.名称)).toEqual([
      '铁剑',
      '魔法卷轴',
    ]);
  });

  it('works with arbitrary nested JSON objects without stat_data root', () => {
    const state: MvuState = {
      player: { hp: 80, tags: ['正常'] },
    };
    setByPath(state, 'player.inventory[0].id', 'key_01');
    expect(getByPath(state, 'player.inventory[0].id')).toBe('key_01');
    insertByPath(state, 'player.tags', '疲劳');
    expect(getByPath(state, 'player.tags')).toEqual(['正常', '疲劳']);
    unsetByPath(state, 'player.tags', '正常');
    expect(getByPath(state, 'player.tags')).toEqual(['疲劳']);
  });

  it('round-trips between flat Record<string, string> and structured MvuState', () => {
    const initial: MvuState = {
      stat_data: {
        主角: { 生命值: 95, 状态: ['清醒'] },
        好感度: 60,
      },
    };
    const flat = serializeStructuredToFlat(initial, { customFlat: 'kept' });
    expect(flat.customFlat).toBe('kept');
    expect(flat[MVU_FLAT_SNAPSHOT_KEY]).toBeTruthy();
    expect(flat['好感度']).toBe('60');
    expect(flat['主角.生命值']).toBe('95');

    const extracted = extractStructuredState(flat);
    expect(extracted).toEqual(initial);

    // Extracting directly from flat-only keys without snapshot
    const flatOnly = {
      'stat_data.hp': '120',
      'stat_data.flags': '["alive","armed"]',
      'stat_data.vip': 'true',
      title: 'Knight',
    };
    expect(extractStructuredState(flatOnly)).toEqual({
      stat_data: {
        hp: 120,
        flags: ['alive', 'armed'],
        vip: true,
      },
      title: 'Knight',
    });
  });

  it('parses <UpdateVariable> with _.set, _.insert, _.assign, _.add, _.unset/delete/remove, quotes, multiline JSON & comments', () => {
    const initialState: MvuState = {
      stat_data: {
        主角: { 生命值: 100, 魔力: 50, 金币: 200 },
        好感度: 50,
        背包: [{ 名称: '匕首', 数量: 1 }],
        属性栏: { 力量: 10 },
        状态: ['正常', '轻伤'],
      },
    };

    const llmOutput = `她微微一笑，收下了你的礼物。

<UpdateVariable>
<Analyze>
好感度上升，消耗金币购买道具。
</Analyze>
_.set('好感度', 55); // 上升5点
_.set("主角.备注", \`今天心情\\n不错\`); // 反引号与转义
_.add('主角.金币', -50); // 花费50金币
_.add("主角.生命值", -15)
_.assign('主角', {
  状态文本: '略显疲惫', // 行尾注释
  已休息: false,
  护甲: null,
});
_.insert('背包', { 名称: "星辰碎片", 数量: 2 }); // 数组 push
_.insert('属性栏', '敏捷', 15); // 3参对象设键值
_.insert('属性栏', { 智力: 14, 魅力: 12 }); // 2参对象合并
_.set('背包[0].数量', 3); // 方括号数组下标
_.unset('属性栏.力量');
_.delete('主角', '魔力');
_.remove('状态', '轻伤');
</UpdateVariable>

“谢谢你。”`;

    const res = applyMvuUpdatesFromText(llmOutput, initialState);

    // Original state must remain immutable
    expect((initialState.stat_data as Record<string, unknown>).好感度).toBe(50);

    const sd = res.nextState.stat_data as Record<string, any>;
    expect(sd.好感度).toBe(55);
    expect(sd.主角.备注).toBe('今天心情\n不错');
    expect(sd.主角.金币).toBe(150);
    expect(sd.主角.生命值).toBe(85);
    expect(sd.主角.状态文本).toBe('略显疲惫');
    expect(sd.主角.已休息).toBe(false);
    expect(sd.主角.护甲).toBeNull();
    expect(sd.主角.魔力).toBeUndefined();
    expect(sd.背包).toEqual([
      { 名称: '匕首', 数量: 3 },
      { 名称: '星辰碎片', 数量: 2 },
    ]);
    expect(sd.属性栏).toEqual({ 敏捷: 15, 智力: 14, 魅力: 12 });
    expect(sd.状态).toEqual(['正常']);
    expect(res.patches.length).toBe(12);
    expect(res.cleanedText).toBe('她微微一笑，收下了你的礼物。\n\n“谢谢你。”');
  });

  it('parses RFC6902 <JSONPatch> blocks alongside <UpdateVariable>', () => {
    const state: MvuState = {
      stat_data: {
        quest: { stage: 1, notes: ['start'] },
        obsolete: 'drop-me',
      },
    };

    const raw = `故事继续推进。
<JSONPatch>
\`\`\`json
[
  { "op": "replace", "path": "/quest/stage", "value": 2 },
  { "op": "add", "path": "/quest/notes/-", "value": "clue_found" },
  { "op": "add", "path": "/quest/notes/0", "value": "prologue" },
  { "op": "remove", "path": "/obsolete" }
]
\`\`\`
</JSONPatch>`;

    const res = applyMvuUpdatesFromText(raw, state);
    const sd = res.nextState.stat_data as Record<string, any>;
    expect(sd.quest.stage).toBe(2);
    expect(sd.quest.notes).toEqual(['prologue', 'start', 'clue_found']);
    expect(sd.obsolete).toBeUndefined();
    expect(res.patches.map((p) => p.op)).toEqual(['replace', 'add', 'add', 'remove']);
    expect(res.cleanedText).toBe('故事继续推进。');
  });
});

describe('EJS Template Engine (ejsEngine.ts)', () => {
  const sampleLorebooks: Lorebook[] = [
    {
      id: 'lb-1',
      name: '星轨设定集',
      scanDepth: 4,
      budgetCap: 1000,
      maxRecursionSteps: 3,
      caseSensitive: false,
      matchWholeWords: false,
      updatedAt: 1,
      entries: [
        {
          id: 'entry-star',
          uid: 101,
          title: '黑曜石星历',
          keys: ['星历'],
          secondaryKeys: [],
          selective: false,
          selectiveLogic: 'AND_ANY',
          content: '记录三百年前的日蚀预言。',
          enabled: true,
          constant: false,
          position: 'before_char',
          depth: 4,
          role: 'system',
          order: 100,
          probability: 100,
          useProbability: false,
          excludeRecursion: false,
          preventRecursion: false,
          delayUntilRecursion: 0,
          sticky: 0,
          cooldown: 0,
          delay: 0,
          group: '',
          groupWeight: 100,
        },
      ],
    },
  ];

  it('fast-paths plain text without <% tags', () => {
    const res = evaluateEjsTemplate('普通文本 {{char}}', { charName: '艾琳' });
    expect(res.text).toBe('普通文本 {{char}}');
    expect(res.errors).toEqual([]);
  });

  it('handles control flow, loops, HTML escaping, raw output, comments and whitespace trimming', () => {
    const tpl = [
      '<%# 这是注释，不应输出 %>',
      '角色:<%= char %>|用户:<%- user %>',
      '<% if (stat_data.hp > 50) { -%>',
      '状态良好',
      '<% } else { -%>',
      '状态危急',
      '<% } -%>',
      '背包:<% for (const item of stat_data.items) { _%> [<%= item %>] <%_ } %>',
      '转义:<%= "<script>alert(1)</script>" %>|原始:<%- "<b>粗体</b>" %>',
    ].join('\n');

    const res = evaluateEjsTemplate(tpl, {
      charName: '艾琳 & 莉莉',
      userName: '<b>旅人</b>',
      structuredVariables: {
        stat_data: {
          hp: 80,
          items: ['星盘', '钥匙'],
        },
      },
    });

    expect(res.errors).toEqual([]);
    expect(res.text).toContain('角色:艾琳 &amp; 莉莉|用户:<b>旅人</b>');
    expect(res.text).toContain('状态良好\n');
    expect(res.text).not.toContain('状态危急');
    expect(res.text).toContain('背包:[星盘][钥匙]');
    expect(res.text).toContain('转义:&lt;script&gt;alert(1)&lt;/script&gt;|原始:<b>粗体</b>');
    expect(res.text).not.toContain('这是注释');
  });

  it('supports variable APIs (getvar, setvar, addvar, incvar, decvar, delvar, global vars) and MVU stat_data priority', () => {
    const tpl = [
      '<% setvar("好感度", 50) -%>',
      '<% addvar("好感度", 15) -%>',
      '<%= incvar("回合") %>|<%= incvar("回合") %>|<%= decvar("回合") %>',
      '<% setvar("临时", "temp") -%>',
      '<% delvar("临时") -%>',
      '<% setglobalvar("world_era", "第三纪元") -%>',
      '生命:<%= getvar("主角.生命值") %>|默认:<%= getvar("不存在", { defaults: "未知" }) %>|好感:<%= variables["好感度"] %>|纪元:<%= getglobalvar("world_era") %>|删:<%= getvar("临时", { defaults: "无" }) %>',
    ].join('\n');

    const res = evaluateEjsTemplate(tpl, {
      structuredVariables: {
        stat_data: {
          主角: { 生命值: 95 },
        },
      },
      chatVariables: {
        jsonArr: '[1,2,3]',
        flag: 'true',
      },
    });

    expect(res.errors).toEqual([]);
    expect(res.text).toContain('1|2|1');
    expect(res.text).toContain('生命:95|默认:未知|好感:65|纪元:第三纪元|删:无');
    expect(getByPath(res.structuredVariables, '好感度')).toBe(65);
    expect(res.globalVariables.world_era).toBe('第三纪元');
    expect(getByPath(res.structuredVariables, '临时')).toBeUndefined();

    // Also verifies JSON/boolean parsing fallback from chatVariables
    const res2 = evaluateEjsTemplate('<%= getvar("jsonArr").length %>-<%= typeof getvar("flag") %>', {
      chatVariables: { jsonArr: '[1,2,3]', flag: 'true' },
    });
    expect(res2.text).toBe('3-boolean');
  });

  it('supports getwi lorebook lookup and lightweight _ utilities', () => {
    const tpl = [
      'WI1:<%= getwi("星轨设定集", "黑曜石星历") %>',
      'WI2:<%= getwi("黑曜石星历") %>',
      'SUM:<%= _.sum([1, 2, 3, 4]) %>',
      'CLAMP:<%= _.clamp(150, 0, 100) %>',
      'PICK:<%- JSON.stringify(_.pick({ a: 1, b: 2, c: 3 }, ["a", "c"])) %>',
      'OMIT:<%- JSON.stringify(_.omit({ a: 1, b: 2 }, "b")) %>',
      'MERGE:<%- JSON.stringify(_.merge({ a: { x: 1 } }, { a: { y: 2 } })) %>',
      'EMPTY:<%= _.isEmpty({}) %>/<%= _.isEmpty([1]) %>',
      'HAS:<%= _.has(stat_data, "主角.装备[0]") %>',
      'GET:<%= _.get(stat_data, "主角.装备[0]", "无") %>',
    ].join('\n');

    const res = evaluateEjsTemplate(tpl, {
      lorebooks: sampleLorebooks,
      structuredVariables: {
        stat_data: { 主角: { 装备: ['星盘'] } },
      },
    });

    expect(res.errors).toEqual([]);
    expect(res.text).toContain('WI1:记录三百年前的日蚀预言。');
    expect(res.text).toContain('WI2:记录三百年前的日蚀预言。');
    expect(res.text).toContain('SUM:10');
    expect(res.text).toContain('CLAMP:100');
    expect(res.text).toContain('PICK:{"a":1,"c":3}');
    expect(res.text).toContain('OMIT:{"a":1}');
    expect(res.text).toContain('MERGE:{"a":{"x":1,"y":2}}');
    expect(res.text).toContain('EMPTY:true/false');
    expect(res.text).toContain('HAS:true');
    expect(res.text).toContain('GET:星盘');
  });

  it('captures syntax and runtime errors gracefully without crashing', () => {
    const badSyntax = '前文 <% if (true { %> 后文';
    const syntaxRes = evaluateEjsTemplate(badSyntax, {});
    expect(syntaxRes.errors.length).toBeGreaterThan(0);
    expect(syntaxRes.text).toBe(badSyntax);

    const badRuntime = '前文 <%= nonExistentObj.deepProp %> 后文';
    const runtimeRes = evaluateEjsTemplate(badRuntime, {});
    expect(runtimeRes.errors.length).toBeGreaterThan(0);
    expect(runtimeRes.text).toBe(badRuntime);
  });
});
