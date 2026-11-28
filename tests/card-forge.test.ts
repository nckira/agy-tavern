import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CARD_TEMPLATE_IDS,
  compileWorkshopDraftToCard,
  instantiateCardFromTemplate,
} from '../src/core/cards/cardTemplates.ts';
import { buildCardMakerWorkshopBundle } from '../src/core/cards/cardMakerWorkshop.ts';
import { listWorkshopMasters } from '../src/core/cards/workshopMasters.ts';
import {
  analyzeCardVariables,
  applyGreetingPatchesToCard,
  auditStPortability,
  buildMockSnapshotsForCard,
  buildUiForgeHtml,
  buildUiForgeRegexPair,
  decompileCardToWorkshopDraft,
  diagnoseLegacyCard,
  dryRunCardLorebook,
  reforgeLegacyCard,
  UI_FORGE_THEME_IDS,
} from '../src/core/cards/cardForgeEngine.ts';
import { createChatFromCard } from '../src/core/chat/chatTree.ts';
import { normalizeCharacterCard } from '../src/core/cards/cardNormalizer.ts';
import { TavernService } from '../src/server/tavernService.ts';

describe('Card Forge Studio & 4-Seat Workshop Suite', () => {
  it('provides all 4 workshop masters (Reina, Lilith, Noelle, Siqi) and routes EJS persona dynamically', () => {
    const masters = listWorkshopMasters();
    expect(masters.map((m) => m.id)).toEqual(['reina', 'lilith', 'noelle', 'siqi']);
    for (const m of masters) {
      expect(m.avatarDataUrl.startsWith('data:image/jpeg;base64,')).toBe(true);
      const b64 = m.avatarDataUrl.split(',')[1] || '';
      expect(b64.length % 4).toBe(0);
      const bytes = Buffer.from(b64, 'base64');
      expect(bytes[0]).toBe(0xff);
      expect(bytes[1]).toBe(0xd8);
      expect(bytes[bytes.length - 2]).toBe(0xff);
      expect(bytes[bytes.length - 1]).toBe(0xd9);
    }

    const { card } = buildCardMakerWorkshopBundle();
    expect(card.alternateGreetings).toHaveLength(3);

    // Default masterId = reina
    const dryReina = dryRunCardLorebook(card, {
      stat_data: { draft: { masterId: 'reina', name: '测试角色' } },
    });
    const routerReina = dryReina.entries.find((e) => e.title.includes('主理人人格动态路由'));
    expect(routerReina?.compiledText).toContain('织星 · 零奈');

    // Switch masterId = lilith
    const dryLilith = dryRunCardLorebook(card, {
      stat_data: { draft: { masterId: 'lilith', name: '测试角色' } },
    });
    const routerLilith = dryLilith.entries.find((e) => e.title.includes('主理人人格动态路由'));
    expect(routerLilith?.compiledText).toContain('绯夜 · 莉莉丝');
  });

  it('supports all 4 branch templates including pure MVU core without HUD clutter', () => {
    expect(CARD_TEMPLATE_IDS).toEqual([
      'narrative-v3',
      'mvu-core',
      'mvu-rpg-hud',
      'world-sim-ensemble',
    ]);

    const mvuCore = instantiateCardFromTemplate('mvu-core', { name: '沈夜' });
    expect(mvuCore.initVariables).toBeDefined();
    expect(mvuCore.regexScripts.some((r) => r.markdownOnly)).toBe(false);
    expect(mvuCore.regexScripts.some((r) => r.promptOnly && r.findRegex.includes('UpdateVariable'))).toBe(
      true,
    );
    expect(auditStPortability(mvuCore).every((c) => c.ok)).toBe(true);
  });

  it('applies per-greeting initial MVU patches cleanly across alternate worldlines', () => {
    const base = instantiateCardFromTemplate('mvu-rpg-hud', { name: '凛音' });
    base.alternateGreetings = ['【分支一：暴雨断桥决裂】凛音冷冷按住刀柄。'];

    const patched = applyGreetingPatchesToCard(
      base,
      {
        '1': {
          角色: { 好感度: -25, 关系阶段: '宿敌对峙' },
          世界: { 地点: '暴雨断桥' },
        },
      },
      true,
    );

    const chat = createChatFromCard(patched, 'p1', '旅人');
    expect(chat.rootIds).toHaveLength(2);

    const root0 = chat.nodes[chat.rootIds[0]];
    const root1 = chat.nodes[chat.rootIds[1]];

    const sd0 = root0.structuredVariables?.stat_data as Record<string, Record<string, unknown>>;
    const sd1 = root1.structuredVariables?.stat_data as Record<string, Record<string, unknown>>;

    expect(sd0.角色.好感度).toBe(30);
    expect(sd1.角色.好感度).toBe(-25);
    expect(sd1.角色.信任度).toBe(25); // Unpatched sibling preserved!
    expect(sd1.世界.地点).toBe('暴雨断桥');
    expect(root1.content).not.toContain('<UpdateVariable>');
  });

  it('generates dual-host ST-portable UI Forge themes, 4 mock snapshots, and catches broken MVU refs', () => {
    const card = instantiateCardFromTemplate('mvu-rpg-hud', { name: '星野' });
    for (const themeId of UI_FORGE_THEME_IDS) {
      const html = buildUiForgeHtml({ themeId, title: '测试面板' });
      expect(html).toContain('window.TavernBridge');
      expect(html).toContain('window.TavernHelper.triggerSlash');
      card.regexScripts = buildUiForgeRegexPair({ tagName: 'status-hud', html });
      expect(auditStPortability(card).every((c) => c.ok)).toBe(true);
    }

    const mocks = buildMockSnapshotsForCard(card);
    expect(mocks.map((m) => m.id)).toEqual(['default', 'high', 'crisis', 'stress']);

    // Inject broken reference into lorebook entry
    card.characterBook!.entries[0].content += "\n<% const bad = stat_data.角色.拼错的不存在字段; %>";
    const radar = analyzeCardVariables(card);
    expect(radar.brokenReferences.some((b) => b.path === 'stat_data.角色.拼错的不存在字段')).toBe(
      true,
    );
  });

  it('diagnoses legacy V2 cards, performs non-destructive EJS+MVU+UI surgery, and passes 3-turn smoke test', async () => {
    const legacy = normalizeCharacterCard({
      name: '远古角色卡',
      description: '一段很纯粹的老卡人物设定。',
      first_mes: '她看着你。\n你决定走上前开口打招呼。',
    });
    legacy.specVersion = 'v2';
    legacy.depthPrompt = { prompt: '', depth: 4, role: 'system' };

    const diags = diagnoseLegacyCard(legacy);
    expect(diags.some((d) => d.id === 'spec-v2')).toBe(true);
    expect(diags.some((d) => d.id === 'greeting-godmod')).toBe(true);
    expect(diags.some((d) => d.id === 'missing-depth-guard')).toBe(true);

    const { upgradedCard, appliedActions } = reforgeLegacyCard(legacy, {
      addAntiOocGuardrails: true,
      upgradeMode: 'add-ejs-mvu-ui',
      uiThemeId: 'glass-phone',
    });
    expect(appliedActions.length).toBeGreaterThanOrEqual(4);
    expect(upgradedCard.specVersion).toBe('v3');
    expect(upgradedCard.description).toBe('一段很纯粹的老卡人物设定。');
    expect(upgradedCard.regexScripts.some((r) => r.markdownOnly)).toBe(true);

    // Run 3-turn smoke runner through TavernService
    const tmpDir = mkdtempSync(join(tmpdir(), 'agytavern-forge-test-'));
    try {
      const svc = new TavernService(tmpDir);
      const forged = compileWorkshopDraftToCard({
        masterId: 'noelle',
        templateId: 'mvu-rpg-hud',
        uiThemeId: 'parchment-trpg',
        name: '诺艾尔试炼卡',
      });
      const smoke = (await svc.dispatchAction('forge.smokeTest', {
        card: forged,
        liveLlm: false,
      })) as {
        rounds: Array<{ mvuPatchesApplied: number; hudRendered: boolean; historyStrippedCleanly: boolean }>;
      };
      expect(smoke.rounds).toHaveLength(3);
      expect(smoke.rounds[0].hudRendered).toBe(true);
      expect(smoke.rounds[1].historyStrippedCleanly).toBe(true);
      expect(smoke.rounds[2].historyStrippedCleanly).toBe(true);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('decompiles existing cards back into workshop draft without leaking default 角色.好感度', () => {
    const customForged = compileWorkshopDraftToCard({
      masterId: 'reina',
      templateId: 'mvu-rpg-hud',
      uiThemeId: 'parchment-trpg',
      name: '小豆',
      description: '赤柴向导少女',
      mvuInit: {
        dangoFund: 2,
        dangoGoal: 30,
        tailWag: 25,
        lostCount: 0,
      },
      loreEntries: [{ title: '铃铛亭', keys: ['铃铛亭'], content: '边境小镇酒馆' }],
    });

    // Must NOT inject hardcoded 角色.好感度 broken references!
    const radar = analyzeCardVariables(customForged);
    expect(radar.brokenReferences).toHaveLength(0);

    // Reverse decompile back into workshop draft for further deepening
    const draftBack = decompileCardToWorkshopDraft(customForged, 'lilith');
    expect(draftBack.createdCardId).toBe(customForged.id);
    expect(draftBack.name).toBe('小豆');
    expect(draftBack.masterId).toBe('lilith');
    expect((draftBack.loreEntries as unknown[]).length).toBe(1);
  });
});
