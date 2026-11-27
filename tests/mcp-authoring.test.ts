import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterAll, describe, expect, it } from 'vitest';
import { createPlaceholderPng, extractCharacterFromPng, isPngBuffer } from '../src/core/cards/pngCodec.ts';
import { registerAuthoringTools } from '../src/server/mcpAuthoringTools.ts';
import { TavernService } from '../src/server/tavernService.ts';

function parseToolJson<T>(res: { content: Array<{ type: string; text?: string }>; isError?: boolean }): T {
  expect(res.isError).not.toBe(true);
  const text = res.content.find((c) => c.type === 'text')?.text ?? '';
  return JSON.parse(text) as T;
}

describe('MCP Authoring Tools Suite (8 tools via InMemoryTransport)', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'agy-tavern-mcp-authoring-'));
  const dataDir = join(tempRoot, 'data');
  const fixtureDir = join(tempRoot, 'fixtures');

  let client: Client;
  let server: McpServer;
  let service: TavernService;

  afterAll(async () => {
    await client?.close().catch(() => {});
    await server?.close().catch(() => {});
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it('connects Client <-> McpServer and exercises all 8 authoring tools end-to-end', async () => {
    const fsPromises = await import('node:fs/promises');
    await fsPromises.mkdir(fixtureDir, { recursive: true });

    service = new TavernService(dataDir);
    server = new McpServer({ name: 'agy-tavern-test', version: '1.0.0' });
    registerAuthoringTools(server, service);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test-client', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    // 0. Verify all 8 tools are registered
    const listedTools = await client.listTools();
    const toolNames = listedTools.tools.map((t) => t.name);
    expect(toolNames).toEqual(
      expect.arrayContaining([
        'tavern_list_cards',
        'tavern_get_card',
        'tavern_upsert_card',
        'tavern_upsert_lorebook',
        'tavern_upsert_regex',
        'tavern_set_card_assets',
        'tavern_inspect_chat',
        'tavern_import_export',
      ]),
    );

    // 1. tavern_list_cards (starter seed)
    const listRes1 = parseToolJson<{
      cards: Array<{
        id: string;
        name: string;
        tags: string[];
        greetingsCount: number;
        regexScriptsCount: number;
        hasEmbeddedLorebook: boolean;
        hasInitVariables: boolean;
      }>;
      lorebooks: Array<{ id: string; name: string; entriesCount: number }>;
      presets: Array<{ id: string; name: string; blocksCount: number }>;
    }>((await client.callTool({ name: 'tavern_list_cards', arguments: {} })) as never);
    expect(listRes1.cards.length).toBeGreaterThanOrEqual(1);
    expect(listRes1.lorebooks.length).toBeGreaterThanOrEqual(1);
    expect(listRes1.presets.length).toBeGreaterThanOrEqual(1);

    // 2. tavern_upsert_card (create with MVU initVariables, embedded characterBook, regexScripts, depthPrompt, avatarFilePath)
    const avatarSrc = join(fixtureDir, 'aria_avatar.png');
    writeFileSync(avatarSrc, createPlaceholderPng(64, 64, [200, 110, 80]));

    const upsertCreate = parseToolJson<{
      status: string;
      id: string;
      name: string;
      avatarFile: string;
      hasEmbeddedLorebook: boolean;
      regexScriptsCount: number;
      hasInitVariables: boolean;
    }>(
      (await client.callTool({
        name: 'tavern_upsert_card',
        arguments: {
          id: 'card-aria-test',
          name: 'Aria',
          description: 'Astral cartographer in the clockwork spire.',
          personality: 'Curious and sharp-witted.',
          scenario: 'Night watch at the observatory.',
          firstMes: 'The brass astrolabe hums as you step inside.',
          alternateGreetings: ['Alt greeting 1'],
          tags: ['sci-fi', 'mystery'],
          specVersion: 'v3',
          depthPrompt: { prompt: '[Stay in character]', depth: 2, role: 'system' },
          initVariables: {
            stat_data: {
              hp: 100,
              trust: 25,
              inventory: ['astrolabe'],
            },
          },
          regexScripts: [
            {
              id: 'rx-strip-update',
              scriptName: 'Hide UpdateVariable',
              findRegex: '<UpdateVariable>[\\s\\S]*?<\\/UpdateVariable>',
              replaceString: '',
              placement: ['ai_output'],
              markdownOnly: true,
            },
          ],
          characterBook: {
            name: 'Spire Notes',
            entries: [
              {
                keys: ['astrolabe'],
                secondaryKeys: ['brass'],
                selectiveLogic: 'AND_ALL',
                title: 'Brass Astrolabe',
                content: 'Maps astral currents.',
                position: 'after_char',
                order: 50,
              },
            ],
          },
          avatarFilePath: avatarSrc,
        },
      })) as never,
    );

    expect(upsertCreate.status).toBe('created');
    expect(upsertCreate.id).toBe('card-aria-test');
    expect(upsertCreate.hasEmbeddedLorebook).toBe(true);
    expect(upsertCreate.regexScriptsCount).toBe(1);
    expect(upsertCreate.hasInitVariables).toBe(true);

    // Verify avatar PNG inside store contains embedded V2/V3 metadata
    const storedPng = service.store.readAsset(upsertCreate.avatarFile);
    expect(storedPng).not.toBeNull();
    const decodedPng = extractCharacterFromPng(storedPng!);
    expect(decodedPng.format).toBe('ccv3');
    expect((decodedPng.rawJson.data as Record<string, unknown>).name).toBe('Aria');

    // Incremental update: change only personality, verify unpassed fields remain intact
    const upsertPatch = parseToolJson<{ status: string; id: string }>(
      (await client.callTool({
        name: 'tavern_upsert_card',
        arguments: {
          id: 'card-aria-test',
          personality: 'Curious, sharp-witted, and fiercely loyal.',
        },
      })) as never,
    );
    expect(upsertPatch.status).toBe('updated');

    // 3. tavern_get_card (by cardId and by name)
    const gotById = parseToolJson<{
      id: string;
      name: string;
      description: string;
      personality: string;
      characterBook?: { name: string; entries: Array<{ secondaryKeys: string[]; selectiveLogic: string }> };
      regexScripts: Array<{ id: string }>;
      extensions?: Record<string, unknown>;
    }>((await client.callTool({ name: 'tavern_get_card', arguments: { cardId: 'card-aria-test' } })) as never);

    expect(gotById.description).toBe('Astral cartographer in the clockwork spire.');
    expect(gotById.personality).toBe('Curious, sharp-witted, and fiercely loyal.');
    expect(gotById.characterBook?.entries[0]?.secondaryKeys).toEqual(['brass']);
    expect(gotById.characterBook?.entries[0]?.selectiveLogic).toBe('AND_ALL');
    expect(gotById.regexScripts[0]?.id).toBe('rx-strip-update');
    expect(gotById.extensions?.mvu_init).toEqual({
      stat_data: { hp: 100, trust: 25, inventory: ['astrolabe'] },
    });

    const gotByName = parseToolJson<{ id: string }>(
      (await client.callTool({ name: 'tavern_get_card', arguments: { name: 'aria' } })) as never,
    );
    expect(gotByName.id).toBe('card-aria-test');

    // 4. tavern_upsert_lorebook (full advanced attributes + EJS content)
    const loreRes = parseToolJson<{ status: string; id: string; entriesCount: number }>(
      (await client.callTool({
        name: 'tavern_upsert_lorebook',
        arguments: {
          id: 'lore-astral-adv',
          name: 'Astral Lore Advanced',
          entries: [
            {
              title: 'Trust Reaction',
              keys: ['trust', 'secret'],
              secondaryKeys: ['spire'],
              selectiveLogic: 'NOT_ANY',
              constant: false,
              position: 'at_depth',
              depth: 2,
              role: 'system',
              order: 88,
              probability: 90,
              sticky: 3,
              cooldown: 1,
              excludeRecursion: true,
              preventRecursion: true,
              content: "<% if (getvar('trust', { defaults: 0 }) >= 20) { %>Aria shares the cipher.<% } %>",
            },
          ],
        },
      })) as never,
    );
    expect(loreRes.status).toBe('created');
    expect(loreRes.entriesCount).toBe(1);
    const savedBook = service.store.getLorebook('lore-astral-adv')!;
    expect(savedBook.entries[0]).toMatchObject({
      title: 'Trust Reaction',
      secondaryKeys: ['spire'],
      selectiveLogic: 'NOT_ANY',
      position: 'at_depth',
      depth: 2,
      role: 'system',
      order: 88,
      probability: 90,
      sticky: 3,
      cooldown: 1,
      excludeRecursion: true,
      preventRecursion: true,
    });
    expect(savedBook.entries[0].content).toContain("getvar('trust'");

    // 5. tavern_upsert_regex (card, preset, global: add -> update -> delete)
    const rxAddCard = parseToolJson<{ status: string; script: { id: string } }>(
      (await client.callTool({
        name: 'tavern_upsert_regex',
        arguments: {
          scope: 'card',
          targetId: 'card-aria-test',
          id: 'rx-card-panel',
          scriptName: 'Status Card',
          findRegex: '<status>([\\s\\S]*?)</status>',
          replaceString: '<tavern-card>$1</tavern-card>',
          placement: ['ai_output'],
          markdownOnly: true,
        },
      })) as never,
    );
    expect(rxAddCard.status).toBe('created');
    expect(service.store.getCard('card-aria-test')?.regexScripts.length).toBe(2);

    const rxUpdateCard = parseToolJson<{ status: string; script: { disabled: boolean; replaceString: string } }>(
      (await client.callTool({
        name: 'tavern_upsert_regex',
        arguments: {
          scope: 'card',
          targetId: 'card-aria-test',
          id: 'rx-card-panel',
          disabled: true,
        },
      })) as never,
    );
    expect(rxUpdateCard.status).toBe('updated');
    expect(rxUpdateCard.script.disabled).toBe(true);
    expect(rxUpdateCard.script.replaceString).toBe('<tavern-card>$1</tavern-card>');

    const presetId = service.store.listPresets()[0].id;
    const rxPresetAdd = parseToolJson<{ status: string }>(
      (await client.callTool({
        name: 'tavern_upsert_regex',
        arguments: {
          scope: 'preset',
          targetId: presetId,
          id: 'rx-preset-1',
          scriptName: 'Preset Helper',
          findRegex: 'foo',
          replaceString: 'bar',
        },
      })) as never,
    );
    expect(rxPresetAdd.status).toBe('created');
    expect(service.store.getPreset(presetId)?.regexScripts?.some((r) => r.id === 'rx-preset-1')).toBe(true);

    const rxGlobalAdd = parseToolJson<{ status: string }>(
      (await client.callTool({
        name: 'tavern_upsert_regex',
        arguments: {
          scope: 'global',
          id: 'rx-global-1',
          scriptName: 'Global Helper',
          findRegex: 'baz',
          replaceString: 'qux',
        },
      })) as never,
    );
    expect(rxGlobalAdd.status).toBe('created');

    const rxGlobalDel = parseToolJson<{ status: string; deletedId: string }>(
      (await client.callTool({
        name: 'tavern_upsert_regex',
        arguments: {
          scope: 'global',
          action: 'delete',
          id: 'rx-global-1',
        },
      })) as never,
    );
    expect(rxGlobalDel.status).toBe('deleted');
    expect(service.store.listGlobalRegexScripts().some((r) => r.id === 'rx-global-1')).toBe(false);

    // 6. tavern_set_card_assets
    const newAvatar = join(fixtureDir, 'aria_v2.png');
    const bgPath = join(fixtureDir, 'observatory_bg.png');
    const happyPath = join(fixtureDir, 'aria_happy.png');
    const sadPath = join(fixtureDir, 'aria_sad.png');
    writeFileSync(newAvatar, createPlaceholderPng(48, 48, [40, 180, 220]));
    writeFileSync(bgPath, createPlaceholderPng(64, 64, [20, 30, 60]));
    writeFileSync(happyPath, createPlaceholderPng(32, 32, [240, 200, 90]));
    writeFileSync(sadPath, createPlaceholderPng(32, 32, [70, 90, 160]));

    const assetsRes = parseToolJson<{
      cardId: string;
      avatarFile: string;
      agy_visuals: { backgroundFile: string; sprites: Record<string, string> };
    }>(
      (await client.callTool({
        name: 'tavern_set_card_assets',
        arguments: {
          cardId: 'card-aria-test',
          avatarPath: newAvatar,
          backgroundPath: bgPath,
          spritePaths: { happy: happyPath, sad: sadPath },
        },
      })) as never,
    );
    expect(assetsRes.agy_visuals.backgroundFile).toBeTruthy();
    expect(assetsRes.agy_visuals.sprites.happy).toBeTruthy();
    expect(assetsRes.agy_visuals.sprites.sad).toBeTruthy();
    expect(service.store.readAsset(assetsRes.agy_visuals.backgroundFile)).not.toBeNull();
    expect(service.store.readAsset(assetsRes.agy_visuals.sprites.happy)).not.toBeNull();

    const rewrittenPng = service.store.readAsset(assetsRes.avatarFile)!;
    const rewrittenDecoded = extractCharacterFromPng(rewrittenPng);
    expect(rewrittenDecoded.format).toBe('ccv3');
    const rewrittenExt = (rewrittenDecoded.rawJson.data as Record<string, unknown>).extensions as Record<
      string,
      unknown
    >;
    expect(rewrittenExt.agy_visuals).toEqual(assetsRes.agy_visuals);

    // 7. tavern_inspect_chat (inspect + patchVariables)
    const ariaChat = service.ensureChatForCard('card-aria-test');
    const inspectBefore = parseToolJson<{
      chatId: string;
      branchStats: { totalNodes: number; activeBranchLength: number; rootCount: number };
      turns: Array<{ nodeId: string; role: string; preview: string }>;
    }>(
      (await client.callTool({
        name: 'tavern_inspect_chat',
        arguments: { chatId: ariaChat.id },
      })) as never,
    );
    expect(inspectBefore.chatId).toBe(ariaChat.id);
    expect(inspectBefore.branchStats.rootCount).toBe(2); // firstMes + 1 alternateGreeting
    expect(inspectBefore.turns.length).toBe(1);

    const inspectPatched = parseToolJson<{
      patched: boolean;
      variablesSnapshot: Record<string, string>;
      structuredState: { stat_data?: { hp?: number; trust?: number } };
    }>(
      (await client.callTool({
        name: 'tavern_inspect_chat',
        arguments: {
          chatId: ariaChat.id,
          patchVariables: {
            mood: 'inspired',
            stat_data: { hp: 92, trust: 40 },
          },
        },
      })) as never,
    );
    expect(inspectPatched.patched).toBe(true);
    expect(inspectPatched.variablesSnapshot.mood).toBe('inspired');
    expect(inspectPatched.structuredState.stat_data?.hp).toBe(92);
    expect(inspectPatched.structuredState.stat_data?.trust).toBe(40);

    // 8. tavern_import_export (export V3 PNG + import PNG/JSON lorebook/JSON preset)
    const exportPath = join(fixtureDir, 'exported_aria.png');
    const exportRes = parseToolJson<{ mode: string; outputPath: string; bytesWritten: number }>(
      (await client.callTool({
        name: 'tavern_import_export',
        arguments: {
          mode: 'export',
          cardId: 'card-aria-test',
          outputPath: exportPath,
        },
      })) as never,
    );
    expect(exportRes.mode).toBe('export');
    expect(existsSync(exportPath)).toBe(true);
    const exportedBytes = new Uint8Array(readFileSync(exportPath));
    expect(isPngBuffer(exportedBytes)).toBe(true);
    expect(extractCharacterFromPng(exportedBytes).format).toBe('ccv3');

    const importPngRes = parseToolJson<{ mode: string; kind: string; id: string; name: string }>(
      (await client.callTool({
        name: 'tavern_import_export',
        arguments: {
          mode: 'import',
          filePath: exportPath,
        },
      })) as never,
    );
    expect(importPngRes.kind).toBe('card');
    expect(importPngRes.name).toBe('Aria');
    expect(importPngRes.id).not.toBe('card-aria-test');

    const loreJsonPath = join(fixtureDir, 'imported_lore.json');
    writeFileSync(
      loreJsonPath,
      JSON.stringify({
        name: 'Imported World',
        entries: {
          '0': { uid: 0, key: ['portal'], comment: 'Portal', content: 'Ancient gate.' },
        },
      }),
    );
    const importLoreRes = parseToolJson<{ kind: string; name: string; entriesCount: number }>(
      (await client.callTool({
        name: 'tavern_import_export',
        arguments: { mode: 'import', filePath: loreJsonPath },
      })) as never,
    );
    expect(importLoreRes.kind).toBe('lorebook');
    expect(importLoreRes.name).toBe('Imported World');
    expect(importLoreRes.entriesCount).toBe(1);

    const presetJsonPath = join(fixtureDir, 'imported_preset.json');
    writeFileSync(
      presetJsonPath,
      JSON.stringify({
        name: 'Imported Test Preset',
        prompts: [{ identifier: 'main', name: 'Main', role: 'system', content: 'Test main.' }],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }],
      }),
    );
    const importPresetRes = parseToolJson<{ kind: string; name: string; blocksCount: number }>(
      (await client.callTool({
        name: 'tavern_import_export',
        arguments: { mode: 'import', filePath: presetJsonPath },
      })) as never,
    );
    expect(importPresetRes.kind).toBe('preset');
    expect(importPresetRes.name).toBe('Imported Test Preset');
    expect(importPresetRes.blocksCount).toBe(1);

    // Confirm tavern_list_cards reflects newly created & imported items
    const listRes2 = parseToolJson<{
      cards: Array<{ id: string }>;
      lorebooks: Array<{ id: string }>;
      presets: Array<{ id: string }>;
    }>((await client.callTool({ name: 'tavern_list_cards', arguments: {} })) as never);
    expect(listRes2.cards.some((c) => c.id === 'card-aria-test')).toBe(true);
    expect(listRes2.cards.some((c) => c.id === importPngRes.id)).toBe(true);
    expect(listRes2.lorebooks.some((b) => b.id === 'lore-astral-adv')).toBe(true);

    // 9. tavern_list_templates + templateId creation + built-in Workshop card + card.createFromDraft
    const tplRes = parseToolJson<{
      templates: Array<{ id: string; name: string }>;
      workshopCardId: string;
      workshopCardName: string;
    }>((await client.callTool({ name: 'tavern_list_templates', arguments: {} })) as never);
    expect(tplRes.templates.map((t) => t.id)).toEqual(
      expect.arrayContaining(['narrative-v3', 'mvu-rpg-hud', 'world-sim-ensemble']),
    );
    expect(tplRes.workshopCardId).toBe('card-cardmaker-workshop');

    // Verify Workshop card seeded cleanly with 4 greetings and draft mvu_init
    const workshopCard = service.store.getCard('card-cardmaker-workshop');
    expect(workshopCard).not.toBeNull();
    expect(1 + (workshopCard?.alternateGreetings.length ?? 0)).toBe(4);
    expect(workshopCard?.characterBook?.entries.length).toBeGreaterThanOrEqual(4);
    expect((workshopCard?.extensions?.mvu_init as { stat_data?: { draft?: unknown } })?.stat_data?.draft).toBeDefined();

    // Verify all 4 greeting branches parse & strip <UpdateVariable> cleanly on chat creation
    const workshopChats = service.store.listChats('card-cardmaker-workshop');
    expect(workshopChats.length).toBeGreaterThanOrEqual(1);
    const workshopChat = workshopChats[0];
    expect(workshopChat.rootIds.length).toBe(4);
    for (const rootId of workshopChat.rootIds) {
      const node = workshopChat.nodes[rootId];
      expect(node.content).not.toContain('<UpdateVariable>');
      expect(node.content).not.toContain('_.set(');
    }
    const greeting2Draft = (
      workshopChat.nodes[workshopChat.rootIds[1]]?.structuredVariables as {
        stat_data?: { draft?: { templateId?: string; hudEnabled?: boolean } };
      }
    )?.stat_data?.draft;
    expect(greeting2Draft?.templateId).toBe('narrative-v3');
    expect(greeting2Draft?.hudEnabled).toBe(false);
    const greeting3Draft = (
      workshopChat.nodes[workshopChat.rootIds[2]]?.structuredVariables as {
        stat_data?: { draft?: { templateId?: string } };
      }
    )?.stat_data?.draft;
    expect(greeting3Draft?.templateId).toBe('world-sim-ensemble');

    // Create card from mvu-rpg-hud template via MCP
    const tplCreateRes = parseToolJson<{
      status: string;
      id: string;
      name: string;
      hasEmbeddedLorebook: boolean;
      regexScriptsCount: number;
      hasInitVariables: boolean;
    }>(
      (await client.callTool({
        name: 'tavern_upsert_card',
        arguments: {
          templateId: 'mvu-rpg-hud',
          name: 'Lyra',
          description: 'Clockwork alchemist in the bronze bazaar.',
        },
      })) as never,
    );
    expect(tplCreateRes.status).toBe('created');
    expect(tplCreateRes.hasEmbeddedLorebook).toBe(true);
    expect(tplCreateRes.regexScriptsCount).toBeGreaterThanOrEqual(2);
    expect(tplCreateRes.hasInitVariables).toBe(true);
    const lyraCard = service.store.getCard(tplCreateRes.id)!;
    expect(lyraCard.firstMes).toContain('<status-hud />');
    expect(lyraCard.description).toBe('Clockwork alchemist in the bronze bazaar.');

    // Forge card directly via card.createFromDraft RPC (Workshop HUD button path)
    const forgedRes = (await service.dispatchAction('card.createFromDraft', {
      draft: {
        templateId: 'mvu-rpg-hud',
        name: '塞蕾娅',
        description: '银翼骑士团副团长',
        firstMes: '剑锋映出晨光。',
      },
      switchToCard: false,
    })) as { card: { id: string; name: string; firstMes: string; specVersion: string; avatarFile?: string }; switched: boolean };
    expect(forgedRes.switched).toBe(false);
    expect(forgedRes.card.name).toBe('塞蕾娅');
    expect(forgedRes.card.specVersion).toBe('v3');
    expect(forgedRes.card.firstMes).toContain('<status-hud />');
    const forgedPng = service.store.readAsset(forgedRes.card.avatarFile || `${forgedRes.card.id}.png`);
    expect(forgedPng).not.toBeNull();
    expect(isPngBuffer(forgedPng!)).toBe(true);
  });
});
