import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  exportCardToV2AndV3,
  normalizeCharacterCard,
  normalizeLorebook,
  normalizeRegexScripts,
} from '../core/cards/cardNormalizer.ts';
import {
  CARD_TEMPLATE_IDS,
  instantiateCardFromTemplate,
  listCardTemplates,
} from '../core/cards/cardTemplates.ts';
import { CARDMAKER_WORKSHOP_ID } from '../core/cards/cardMakerWorkshop.ts';
import {
  createPlaceholderPng,
  embedCharacterIntoPng,
  isPngBuffer,
} from '../core/cards/pngCodec.ts';
import { editMessageInPlace, getActiveBranch, getActiveLeafNode } from '../core/chat/chatTree.ts';
import { importSillyTavernPreset } from '../core/prompt/promptAssembler.ts';
import type { CharacterCard, PromptPreset, RegexPlacement, RegexScript } from '../core/types.ts';
import type { TavernService } from './tavernService.ts';

const LORE_POSITIONS = ['before_char', 'after_char', 'before_an', 'after_an', 'at_depth'] as const;
const SELECTIVE_LOGICS = ['AND_ANY', 'AND_ALL', 'NOT_ANY', 'NOT_ALL'] as const;
const MESSAGE_ROLES = ['system', 'user', 'assistant'] as const;
const REGEX_PLACEMENTS = ['user_input', 'ai_output', 'world_info'] as const;

const loreEntryInputSchema = z.object({
  id: z.string().optional(),
  uid: z.number().optional(),
  keys: z.array(z.string()),
  secondaryKeys: z.array(z.string()).optional(),
  selective: z.boolean().optional(),
  selectiveLogic: z.enum(SELECTIVE_LOGICS).optional(),
  content: z.string(),
  title: z.string().optional(),
  enabled: z.boolean().optional(),
  constant: z.boolean().optional(),
  caseSensitive: z.boolean().optional(),
  matchWholeWords: z.boolean().optional(),
  position: z.enum(LORE_POSITIONS).optional(),
  depth: z.number().optional(),
  role: z.enum(MESSAGE_ROLES).optional(),
  order: z.number().optional(),
  probability: z.number().optional(),
  useProbability: z.boolean().optional(),
  excludeRecursion: z.boolean().optional(),
  preventRecursion: z.boolean().optional(),
  delayUntilRecursion: z.number().optional(),
  sticky: z.number().optional(),
  cooldown: z.number().optional(),
  delay: z.number().optional(),
  group: z.string().optional(),
  groupWeight: z.number().optional(),
});

const regexScriptInputSchema = z.object({
  id: z.string().optional(),
  scriptName: z.string().optional(),
  findRegex: z.string(),
  replaceString: z.string().default(''),
  trimStrings: z.array(z.string()).optional(),
  placement: z.array(z.enum(REGEX_PLACEMENTS)).optional(),
  disabled: z.boolean().optional(),
  markdownOnly: z.boolean().optional(),
  promptOnly: z.boolean().optional(),
  runOnEdit: z.boolean().optional(),
  substituteRegex: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
  minDepth: z.number().nullable().optional(),
  maxDepth: z.number().nullable().optional(),
});

const regexScriptPatchSchema = regexScriptInputSchema.extend({
  findRegex: z.string().optional(),
  replaceString: z.string().optional(),
});

type LoreEntryInput = z.infer<typeof loreEntryInputSchema>;

function jsonResponse(payload: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function errorResponse(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true as const,
    content: [
      {
        type: 'text' as const,
        text: message,
      },
    ],
  };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function mapLoreEntryToRaw(e: LoreEntryInput, idx: number): Record<string, unknown> {
  return {
    id: e.id,
    uid: e.uid ?? idx,
    keys: e.keys,
    secondary_keys: e.secondaryKeys ?? [],
    selective: e.selective,
    selectiveLogic: e.selectiveLogic,
    comment: e.title ?? e.keys[0] ?? `Entry ${idx + 1}`,
    content: e.content,
    enabled: e.enabled ?? true,
    constant: e.constant ?? false,
    caseSensitive: e.caseSensitive,
    matchWholeWords: e.matchWholeWords,
    position: e.position ?? 'before_char',
    depth: e.depth ?? 4,
    role: e.role ?? 'system',
    order: e.order ?? 100,
    probability: e.probability ?? 100,
    useProbability: e.useProbability ?? true,
    excludeRecursion: e.excludeRecursion ?? false,
    preventRecursion: e.preventRecursion ?? false,
    delayUntilRecursion: e.delayUntilRecursion ?? 0,
    sticky: e.sticky ?? 0,
    cooldown: e.cooldown ?? 0,
    delay: e.delay ?? 0,
    group: e.group ?? '',
    groupWeight: e.groupWeight ?? 100,
  };
}

function readLocalFileBytes(filePath: string, label: string): Uint8Array {
  if (!existsSync(filePath)) {
    throw new Error(`${label} not found: ${filePath}`);
  }
  return new Uint8Array(readFileSync(filePath));
}

function syncCardPngAsset(
  service: TavernService,
  card: CharacterCard,
  overridePngBytes?: Uint8Array,
): string {
  let avatarFile = card.avatarFile || `${card.id}.png`;
  if (overridePngBytes) {
    if (!isPngBuffer(overridePngBytes)) {
      throw new Error('Avatar file must be a valid PNG image to embed V2/V3 metadata');
    }
    if (!avatarFile.toLowerCase().endsWith('.png')) {
      avatarFile = `${card.id}.png`;
    }
  }
  const existing = overridePngBytes ?? service.store.readAsset(avatarFile);
  const basePng =
    existing && isPngBuffer(existing)
      ? existing
      : createPlaceholderPng(256, 256, [90, 118, 224]);
  const { v2, v3 } = exportCardToV2AndV3(card);
  const embedded = embedCharacterIntoPng(basePng, v2, v3);
  return service.store.saveAsset(avatarFile, embedded);
}

function findCardByIdOrName(
  service: TavernService,
  cardId?: string,
  name?: string,
): CharacterCard {
  if (cardId) {
    const found = service.store.getCard(cardId);
    if (!found) throw new Error(`Character card "${cardId}" not found`);
    return found;
  }
  const all = service.store.listCards();
  if (name) {
    const exact = all.find((c) => c.name === name);
    if (exact) return exact;
    const lower = name.trim().toLowerCase();
    const ci = all.find((c) => c.name.trim().toLowerCase() === lower);
    if (ci) return ci;
    const partial = all.find((c) => c.name.toLowerCase().includes(lower));
    if (partial) return partial;
    throw new Error(`Character card named "${name}" not found`);
  }
  const activeId = service.store.getSettings().activeCardId;
  const active = activeId ? service.store.getCard(activeId) : all[0];
  if (!active) throw new Error('No character cards found');
  return active;
}

function parsePathSegments(rawPath: string): Array<string | number> {
  const segments: Array<string | number> = [];
  const regex = /([^.[\]]+)|\[(\d+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(rawPath)) !== null) {
    if (match[1] !== undefined) segments.push(match[1]);
    else if (match[2] !== undefined) segments.push(Number(match[2]));
  }
  return segments;
}

function setNestedPath(root: Record<string, unknown>, rawPath: string, value: unknown): void {
  const segments = parsePathSegments(rawPath);
  if (segments.length === 0) return;
  let cur: Record<string, unknown> | unknown[] = root;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    const nextSeg = segments[i + 1];
    if (Array.isArray(cur) && typeof seg === 'number') {
      if (cur[seg] === undefined || typeof cur[seg] !== 'object' || cur[seg] === null) {
        cur[seg] = typeof nextSeg === 'number' ? [] : {};
      }
      cur = cur[seg] as Record<string, unknown> | unknown[];
    } else if (!Array.isArray(cur)) {
      const key = String(seg);
      if (cur[key] === undefined || typeof cur[key] !== 'object' || cur[key] === null) {
        cur[key] = typeof nextSeg === 'number' ? [] : {};
      }
      cur = cur[key] as Record<string, unknown> | unknown[];
    }
  }
  const last = segments[segments.length - 1];
  if (Array.isArray(cur) && typeof last === 'number') {
    cur[last] = value;
  } else if (!Array.isArray(cur)) {
    cur[String(last)] = value;
  }
}

function extractStructuredFromSnapshot(snapshot: Record<string, string>): Record<string, unknown> {
  const raw = snapshot.__mvu_stat_data__;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (isPlainObject(parsed)) return parsed;
    } catch {
      // fall through to empty object
    }
  }
  return {};
}

function applyVariablePatches(
  currentSnapshot: Record<string, string>,
  patches: Record<string, unknown>,
): { nextSnapshot: Record<string, string>; nextStructured: Record<string, unknown> } {
  const nextSnapshot = { ...currentSnapshot };
  let nextStructured = extractStructuredFromSnapshot(currentSnapshot);
  let structuredTouched = false;

  for (const [key, val] of Object.entries(patches)) {
    if (val === undefined) continue;

    if (key === '__mvu_stat_data__') {
      if (typeof val === 'string') {
        nextSnapshot.__mvu_stat_data__ = val;
        try {
          const parsed = JSON.parse(val) as unknown;
          if (isPlainObject(parsed)) nextStructured = parsed;
        } catch {
          // keep raw string snapshot
        }
      } else if (isPlainObject(val)) {
        nextStructured = { ...nextStructured, ...val };
        structuredTouched = true;
      }
      continue;
    }

    if (key === 'stat_data' && isPlainObject(val)) {
      const existingStat = isPlainObject(nextStructured.stat_data) ? nextStructured.stat_data : {};
      nextStructured = { ...nextStructured, stat_data: { ...existingStat, ...val } };
      structuredTouched = true;
      continue;
    }

    if (key.includes('.') || key.includes('[')) {
      const targetPath =
        isPlainObject(nextStructured.stat_data) && !key.startsWith('stat_data.')
          ? `stat_data.${key}`
          : key;
      setNestedPath(nextStructured, targetPath, val);
      structuredTouched = true;
      nextSnapshot[key] = typeof val === 'string' ? val : JSON.stringify(val);
      continue;
    }

    if (isPlainObject(val) || Array.isArray(val)) {
      if (isPlainObject(nextStructured.stat_data)) {
        nextStructured.stat_data = { ...nextStructured.stat_data, [key]: val };
      } else {
        nextStructured[key] = val;
      }
      structuredTouched = true;
      nextSnapshot[key] = JSON.stringify(val);
      continue;
    }

    nextSnapshot[key] = val === null ? 'null' : String(val);
    if (isPlainObject(nextStructured.stat_data) && key in nextStructured.stat_data) {
      nextStructured.stat_data = { ...nextStructured.stat_data, [key]: val };
      structuredTouched = true;
    } else if (key in nextStructured) {
      nextStructured[key] = val;
      structuredTouched = true;
    }
  }

  if (structuredTouched) {
    nextSnapshot.__mvu_stat_data__ = JSON.stringify(nextStructured);
  }

  return { nextSnapshot, nextStructured };
}

function detectJsonImportKind(raw: Record<string, unknown>): 'card' | 'lorebook' | 'preset' {
  if (Array.isArray(raw.prompts) || Array.isArray(raw.prompt_order) || Array.isArray(raw.blocks)) {
    return 'preset';
  }
  const hasEntries =
    raw.entries !== undefined &&
    (Array.isArray(raw.entries) || isPlainObject(raw.entries));
  const looksLikeCard =
    raw.spec === 'chara_card_v2' ||
    raw.spec === 'chara_card_v3' ||
    isPlainObject(raw.data) ||
    typeof raw.first_mes === 'string' ||
    typeof raw.firstMes === 'string' ||
    typeof raw.description === 'string';
  if (hasEntries && !looksLikeCard) {
    return 'lorebook';
  }
  if (looksLikeCard) {
    return 'card';
  }
  if (hasEntries) {
    return 'lorebook';
  }
  throw new Error('Unable to auto-detect JSON import type; specify kind explicitly');
}

export function registerAuthoringTools(server: McpServer, service: TavernService): void {
  // 1. tavern_list_cards (backward compatible + presets/regex/mvu_init overview)
  server.registerTool(
    'tavern_list_cards',
    {
      title: 'List AgyTavern Cards, Lorebooks & Presets',
      description:
        'List all character cards, lorebooks, and presets in AgyTavern with tags, greeting counts, regex counts, embedded lorebook, and MVU init variable indicators.',
      inputSchema: {
        tag: z.string().optional().describe('Optional tag filter for character cards'),
      },
    },
    async (input) => {
      try {
        const tagFilter = input?.tag?.trim().toLowerCase();
        const cards = service.store
          .listCards()
          .filter((c) => !tagFilter || c.tags.some((t) => t.toLowerCase() === tagFilter))
          .map((c) => ({
            id: c.id,
            name: c.name,
            tags: c.tags,
            alternateGreetingsCount: c.alternateGreetings.length,
            greetingsCount: 1 + c.alternateGreetings.length,
            regexScriptsCount: c.regexScripts.length,
            hasEmbeddedLorebook: Boolean(c.characterBook),
            hasInitVariables: Boolean(c.extensions && c.extensions.mvu_init !== undefined),
            boundLorebookIds: c.boundLorebookIds,
            avatarFile: c.avatarFile,
            specVersion: c.specVersion,
            updatedAt: c.updatedAt,
          }));
        const lorebooks = service.store.listLorebooks().map((b) => ({
          id: b.id,
          name: b.name,
          entriesCount: b.entries.length,
          updatedAt: b.updatedAt,
        }));
        const presets = service.store.listPresets().map((p) => ({
          id: p.id,
          name: p.name,
          blocksCount: p.blocks.length,
          regexScriptsCount: p.regexScripts?.length ?? 0,
          updatedAt: p.updatedAt,
        }));
        return jsonResponse({ cards, lorebooks, presets });
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  // 2. tavern_get_card
  server.registerTool(
    'tavern_get_card',
    {
      title: 'Get AgyTavern Character Card Details',
      description:
        'Read full SillyTavern character card details by cardId or name, including all text fields, embedded characterBook, regexScripts, and extensions.',
      inputSchema: {
        cardId: z.string().optional().describe('Character card ID'),
        name: z.string().optional().describe('Character card name (case-insensitive match)'),
      },
    },
    async (input) => {
      try {
        const card = findCardByIdOrName(service, input?.cardId, input?.name);
        return jsonResponse(card);
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  // 3. tavern_upsert_card (backward compatible + incremental update + templateId + regex/book/MVU/PNG)
  server.registerTool(
    'tavern_upsert_card',
    {
      title: 'Create or Incrementally Update AgyTavern Character Card',
      description:
        'Create or incrementally update a V2/V3 character card (unpassed fields are preserved on update), supporting templateId (narrative-v3 | mvu-rpg-hud | world-sim-ensemble) when creating, regexScripts, embedded characterBook, boundLorebookIds, depthPrompt, initVariables (stored in extensions.mvu_init), and avatarFilePath (embedded into V2/V3 PNG).',
      inputSchema: {
        id: z.string().optional(),
        templateId: z
          .enum(CARD_TEMPLATE_IDS)
          .optional()
          .describe(
            'Optional starter template scaffold when creating a new card: narrative-v3 | mvu-rpg-hud | world-sim-ensemble',
          ),
        name: z.string().optional(),
        description: z.string().optional(),
        personality: z.string().optional(),
        scenario: z.string().optional(),
        firstMes: z.string().optional(),
        alternateGreetings: z.array(z.string()).optional(),
        mesExample: z.string().optional(),
        creatorNotes: z.string().optional(),
        systemPrompt: z.string().optional(),
        postHistoryInstructions: z.string().optional(),
        tags: z.array(z.string()).optional(),
        creator: z.string().optional(),
        characterVersion: z.string().optional(),
        specVersion: z.enum(['v2', 'v3']).optional(),
        boundLorebookIds: z.array(z.string()).optional(),
        boundPersonaId: z.string().optional(),
        depthPrompt: z
          .object({
            prompt: z.string().optional(),
            depth: z.number().optional(),
            role: z.enum(MESSAGE_ROLES).optional(),
          })
          .optional(),
        regexScripts: z.array(regexScriptInputSchema).optional(),
        characterBook: z
          .object({
            name: z.string().optional(),
            description: z.string().optional(),
            scanDepth: z.number().optional(),
            budgetCap: z.number().optional(),
            maxRecursionSteps: z.number().optional(),
            entries: z.array(loreEntryInputSchema),
          })
          .optional(),
        initVariables: z
          .record(z.unknown())
          .optional()
          .describe('Initial MVU stat_data object stored in extensions.mvu_init'),
        extensions: z.record(z.unknown()).optional(),
        avatarFilePath: z
          .string()
          .optional()
          .describe('Local PNG image file path to embed V2/V3 metadata and store as avatar'),
      },
    },
    async (input) => {
      try {
        const existing = input.id ? service.store.getCard(input.id) : null;
        if (!existing && !input.name) {
          throw new Error('Field "name" is required when creating a new character card');
        }

        const overridePng = input.avatarFilePath
          ? readLocalFileBytes(input.avatarFilePath, 'Avatar PNG file')
          : undefined;
        if (overridePng && !isPngBuffer(overridePng)) {
          throw new Error(`Avatar file is not a valid PNG: ${input.avatarFilePath}`);
        }

        let card: CharacterCard;
        if (existing) {
          const nextName = input.name ?? existing.name;
          const nextExtensions: Record<string, unknown> = {
            ...(existing.extensions || {}),
            ...(input.extensions || {}),
          };
          if (input.initVariables !== undefined) {
            nextExtensions.mvu_init = input.initVariables;
          }

          const nextCharacterBook =
            input.characterBook !== undefined
              ? normalizeLorebook(
                  {
                    name: input.characterBook.name ?? `${nextName} Lorebook`,
                    description: input.characterBook.description,
                    scanDepth: input.characterBook.scanDepth,
                    budgetCap: input.characterBook.budgetCap,
                    maxRecursionSteps: input.characterBook.maxRecursionSteps,
                    entries: input.characterBook.entries.map(mapLoreEntryToRaw),
                  },
                  input.characterBook.name ?? `${nextName} Lorebook`,
                  `charbook-${existing.id}`,
                )
              : existing.characterBook;

          const nextRegexScripts =
            input.regexScripts !== undefined
              ? normalizeRegexScripts(input.regexScripts)
              : existing.regexScripts;

          card = {
            ...existing,
            name: nextName,
            description: input.description ?? existing.description,
            personality: input.personality ?? existing.personality,
            scenario: input.scenario ?? existing.scenario,
            firstMes: input.firstMes ?? existing.firstMes,
            alternateGreetings: input.alternateGreetings ?? existing.alternateGreetings,
            mesExample: input.mesExample ?? existing.mesExample,
            creatorNotes: input.creatorNotes ?? existing.creatorNotes,
            systemPrompt: input.systemPrompt ?? existing.systemPrompt,
            postHistoryInstructions:
              input.postHistoryInstructions ?? existing.postHistoryInstructions,
            tags: input.tags ?? existing.tags,
            creator: input.creator ?? existing.creator,
            characterVersion: input.characterVersion ?? existing.characterVersion,
            specVersion: input.specVersion ?? existing.specVersion,
            boundLorebookIds: input.boundLorebookIds ?? existing.boundLorebookIds,
            boundPersonaId: input.boundPersonaId ?? existing.boundPersonaId,
            depthPrompt: input.depthPrompt
              ? {
                  prompt: input.depthPrompt.prompt ?? existing.depthPrompt.prompt,
                  depth: input.depthPrompt.depth ?? existing.depthPrompt.depth,
                  role: input.depthPrompt.role ?? existing.depthPrompt.role,
                }
              : existing.depthPrompt,
            regexScripts: nextRegexScripts,
            characterBook: nextCharacterBook,
            extensions: nextExtensions,
          };
        } else if (input.templateId) {
          const tplCard = instantiateCardFromTemplate(input.templateId, {
            id: input.id,
            name: input.name!,
          });
          const nextExtensions: Record<string, unknown> = {
            ...(tplCard.extensions || {}),
            ...(input.extensions || {}),
          };
          if (input.initVariables !== undefined) {
            nextExtensions.mvu_init = input.initVariables;
          }
          const nextDepthPrompt = input.depthPrompt
            ? {
                prompt: input.depthPrompt.prompt ?? tplCard.depthPrompt.prompt,
                depth: input.depthPrompt.depth ?? tplCard.depthPrompt.depth,
                role: input.depthPrompt.role ?? tplCard.depthPrompt.role,
              }
            : tplCard.depthPrompt;
          nextExtensions.depth_prompt = nextDepthPrompt;

          const nextCharacterBook =
            input.characterBook !== undefined
              ? normalizeLorebook(
                  {
                    name: input.characterBook.name ?? `${input.name} Lorebook`,
                    description: input.characterBook.description,
                    scanDepth: input.characterBook.scanDepth,
                    budgetCap: input.characterBook.budgetCap,
                    maxRecursionSteps: input.characterBook.maxRecursionSteps,
                    entries: input.characterBook.entries.map(mapLoreEntryToRaw),
                  },
                  input.characterBook.name ?? `${input.name} Lorebook`,
                  `charbook-${tplCard.id}`,
                )
              : tplCard.characterBook;

          const nextRegexScripts =
            input.regexScripts !== undefined
              ? normalizeRegexScripts(input.regexScripts)
              : tplCard.regexScripts;

          card = {
            ...tplCard,
            name: input.name!,
            description: input.description ?? tplCard.description,
            personality: input.personality ?? tplCard.personality,
            scenario: input.scenario ?? tplCard.scenario,
            firstMes: input.firstMes ?? tplCard.firstMes,
            alternateGreetings: input.alternateGreetings ?? tplCard.alternateGreetings,
            mesExample: input.mesExample ?? tplCard.mesExample,
            creatorNotes: input.creatorNotes ?? tplCard.creatorNotes,
            systemPrompt: input.systemPrompt ?? tplCard.systemPrompt,
            postHistoryInstructions:
              input.postHistoryInstructions ?? tplCard.postHistoryInstructions,
            tags: input.tags ?? tplCard.tags,
            creator: input.creator ?? tplCard.creator,
            characterVersion: input.characterVersion ?? tplCard.characterVersion,
            specVersion: input.specVersion ?? tplCard.specVersion,
            boundLorebookIds: input.boundLorebookIds ?? tplCard.boundLorebookIds,
            boundPersonaId: input.boundPersonaId ?? tplCard.boundPersonaId,
            depthPrompt: nextDepthPrompt,
            characterBook: nextCharacterBook,
            regexScripts: nextRegexScripts,
            initVariables: input.initVariables ?? tplCard.initVariables,
            extensions: nextExtensions,
          };
        } else {
          const extensions: Record<string, unknown> = { ...(input.extensions || {}) };
          if (input.initVariables !== undefined) {
            extensions.mvu_init = input.initVariables;
          }
          if (input.depthPrompt) {
            extensions.depth_prompt = {
              prompt: input.depthPrompt.prompt ?? '',
              depth: input.depthPrompt.depth ?? 4,
              role: input.depthPrompt.role ?? 'system',
            };
          }
          const characterBookRaw = input.characterBook
            ? {
                name: input.characterBook.name ?? `${input.name} Lorebook`,
                description: input.characterBook.description,
                scanDepth: input.characterBook.scanDepth,
                budgetCap: input.characterBook.budgetCap,
                maxRecursionSteps: input.characterBook.maxRecursionSteps,
                entries: input.characterBook.entries.map(mapLoreEntryToRaw),
              }
            : undefined;

          card = normalizeCharacterCard(
            {
              id: input.id,
              spec: input.specVersion === 'v3' ? 'chara_card_v3' : 'chara_card_v2',
              name: input.name,
              description: input.description ?? '',
              personality: input.personality ?? '',
              scenario: input.scenario ?? '',
              first_mes: input.firstMes ?? '你好！',
              alternate_greetings: input.alternateGreetings ?? [],
              mes_example: input.mesExample ?? '',
              creator_notes: input.creatorNotes ?? '',
              system_prompt: input.systemPrompt ?? '',
              post_history_instructions: input.postHistoryInstructions ?? '',
              tags: input.tags ?? [],
              creator: input.creator ?? '',
              character_version: input.characterVersion ?? '1.0',
              boundLorebookIds: input.boundLorebookIds ?? [],
              boundPersonaId: input.boundPersonaId,
              character_book: characterBookRaw,
              regexScripts: input.regexScripts,
              extensions,
            },
            { id: input.id },
          );
          if (input.specVersion) {
            card.specVersion = input.specVersion;
          }
        }

        const saved = service.saveCard(card);
        const avatarFile = syncCardPngAsset(service, saved, overridePng);
        const finalCard =
          avatarFile !== saved.avatarFile
            ? service.saveCard({ ...saved, avatarFile })
            : saved;

        service.ensureChatForCard(finalCard.id);
        return jsonResponse({
          status: existing ? 'updated' : 'created',
          id: finalCard.id,
          name: finalCard.name,
          avatarFile: finalCard.avatarFile,
          specVersion: finalCard.specVersion,
          hasEmbeddedLorebook: Boolean(finalCard.characterBook),
          regexScriptsCount: finalCard.regexScripts.length,
          hasInitVariables: Boolean(finalCard.extensions?.mvu_init !== undefined),
        });
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  // 4. tavern_upsert_lorebook (backward compatible + full advanced fields & EJS)
  server.registerTool(
    'tavern_upsert_lorebook',
    {
      title: 'Create or Update AgyTavern Lorebook',
      description:
        'Create or update a SillyTavern World Info / Lorebook with full advanced properties (secondaryKeys, selectiveLogic, constant, position, depth, role, order, probability, sticky, cooldown, excludeRecursion, preventRecursion) and EJS template content.',
      inputSchema: {
        id: z.string().optional(),
        name: z.string().optional(),
        description: z.string().optional(),
        scanDepth: z.number().optional(),
        budgetCap: z.number().optional(),
        maxRecursionSteps: z.number().optional(),
        caseSensitive: z.boolean().optional(),
        matchWholeWords: z.boolean().optional(),
        entries: z.array(loreEntryInputSchema).optional(),
      },
    },
    async (input) => {
      try {
        const existing = input.id ? service.store.getLorebook(input.id) : null;
        if (!existing && !input.name) {
          throw new Error('Field "name" is required when creating a new lorebook');
        }
        if (!existing && !input.entries) {
          throw new Error('Field "entries" is required when creating a new lorebook');
        }

        const bookName = input.name ?? existing!.name;
        const book =
          existing && input.entries === undefined
            ? {
                ...existing,
                name: bookName,
                description: input.description ?? existing.description,
                scanDepth: input.scanDepth ?? existing.scanDepth,
                budgetCap: input.budgetCap ?? existing.budgetCap,
                maxRecursionSteps: input.maxRecursionSteps ?? existing.maxRecursionSteps,
                caseSensitive: input.caseSensitive ?? existing.caseSensitive,
                matchWholeWords: input.matchWholeWords ?? existing.matchWholeWords,
              }
            : normalizeLorebook(
                {
                  id: input.id ?? existing?.id,
                  name: bookName,
                  description: input.description ?? existing?.description,
                  scanDepth: input.scanDepth ?? existing?.scanDepth,
                  budgetCap: input.budgetCap ?? existing?.budgetCap,
                  maxRecursionSteps: input.maxRecursionSteps ?? existing?.maxRecursionSteps,
                  caseSensitive: input.caseSensitive ?? existing?.caseSensitive,
                  matchWholeWords: input.matchWholeWords ?? existing?.matchWholeWords,
                  entries: (input.entries ?? []).map(mapLoreEntryToRaw),
                },
                bookName,
                input.id ?? existing?.id,
              );

        const saved = service.store.saveLorebook(book);
        return jsonResponse({
          status: existing ? 'updated' : 'created',
          id: saved.id,
          name: saved.name,
          entriesCount: saved.entries.length,
        });
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  // 5. tavern_upsert_regex
  server.registerTool(
    'tavern_upsert_regex',
    {
      title: 'Create, Update, or Delete Regex Script',
      description:
        'Add, update by id, or delete a regex script in scope "card", "preset", or "global".',
      inputSchema: {
        scope: z.enum(['card', 'preset', 'global']),
        targetId: z
          .string()
          .optional()
          .describe('Card ID (scope=card) or Preset ID (scope=preset); defaults to active item'),
        action: z.enum(['upsert', 'delete']).default('upsert'),
        id: z.string().optional().describe('Regex script ID (for update or delete)'),
        script: regexScriptPatchSchema.optional(),
        scriptName: z.string().optional(),
        findRegex: z.string().optional(),
        replaceString: z.string().optional(),
        trimStrings: z.array(z.string()).optional(),
        placement: z.array(z.enum(REGEX_PLACEMENTS)).optional(),
        disabled: z.boolean().optional(),
        markdownOnly: z.boolean().optional(),
        promptOnly: z.boolean().optional(),
        runOnEdit: z.boolean().optional(),
        substituteRegex: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
        minDepth: z.number().nullable().optional(),
        maxDepth: z.number().nullable().optional(),
      },
    },
    async (input) => {
      try {
        const settings = service.store.getSettings();
        let resolvedTargetId = input.targetId;
        let currentScripts: RegexScript[];

        if (input.scope === 'global') {
          currentScripts = [...service.store.listGlobalRegexScripts()];
          resolvedTargetId = 'global';
        } else if (input.scope === 'card') {
          resolvedTargetId = resolvedTargetId || settings.activeCardId;
          const card = service.store.getCard(resolvedTargetId);
          if (!card) throw new Error(`Character card "${resolvedTargetId}" not found`);
          currentScripts = [...card.regexScripts];
        } else {
          resolvedTargetId = resolvedTargetId || settings.activePresetId;
          const preset = service.store.getPreset(resolvedTargetId);
          if (!preset) throw new Error(`Preset "${resolvedTargetId}" not found`);
          currentScripts = [...(preset.regexScripts || [])];
        }

        const mergedInput = {
          ...(input.script || {}),
          ...(input.id !== undefined ? { id: input.id } : {}),
          ...(input.scriptName !== undefined ? { scriptName: input.scriptName } : {}),
          ...(input.findRegex !== undefined ? { findRegex: input.findRegex } : {}),
          ...(input.replaceString !== undefined ? { replaceString: input.replaceString } : {}),
          ...(input.trimStrings !== undefined ? { trimStrings: input.trimStrings } : {}),
          ...(input.placement !== undefined ? { placement: input.placement } : {}),
          ...(input.disabled !== undefined ? { disabled: input.disabled } : {}),
          ...(input.markdownOnly !== undefined ? { markdownOnly: input.markdownOnly } : {}),
          ...(input.promptOnly !== undefined ? { promptOnly: input.promptOnly } : {}),
          ...(input.runOnEdit !== undefined ? { runOnEdit: input.runOnEdit } : {}),
          ...(input.substituteRegex !== undefined
            ? { substituteRegex: input.substituteRegex }
            : {}),
          ...(input.minDepth !== undefined ? { minDepth: input.minDepth } : {}),
          ...(input.maxDepth !== undefined ? { maxDepth: input.maxDepth } : {}),
        };

        const saveScopeScripts = (nextScripts: RegexScript[]) => {
          if (input.scope === 'global') {
            service.store.saveGlobalRegexScripts(nextScripts);
          } else if (input.scope === 'card') {
            const card = service.store.getCard(resolvedTargetId!)!;
            const saved = service.saveCard({ ...card, regexScripts: nextScripts });
            syncCardPngAsset(service, saved);
          } else {
            const preset = service.store.getPreset(resolvedTargetId!)!;
            service.store.savePreset({ ...preset, regexScripts: nextScripts });
          }
        };

        if (input.action === 'delete') {
          const deleteId = mergedInput.id;
          if (!deleteId) throw new Error('Field "id" is required when action is "delete"');
          const before = currentScripts.length;
          const nextScripts = currentScripts.filter((s) => s.id !== deleteId);
          if (nextScripts.length === before) {
            throw new Error(`Regex script "${deleteId}" not found in ${input.scope} scope`);
          }
          saveScopeScripts(nextScripts);
          return jsonResponse({
            status: 'deleted',
            scope: input.scope,
            targetId: resolvedTargetId,
            deletedId: deleteId,
            totalScripts: nextScripts.length,
          });
        }

        const existingIdx = mergedInput.id
          ? currentScripts.findIndex((s) => s.id === mergedInput.id)
          : -1;

        let savedScript: RegexScript;
        if (existingIdx >= 0) {
          const prev = currentScripts[existingIdx];
          savedScript = {
            ...prev,
            scriptName: mergedInput.scriptName ?? prev.scriptName,
            findRegex: mergedInput.findRegex ?? prev.findRegex,
            replaceString: mergedInput.replaceString ?? prev.replaceString,
            trimStrings: mergedInput.trimStrings ?? prev.trimStrings,
            placement: (mergedInput.placement ?? prev.placement) as RegexPlacement[],
            disabled: mergedInput.disabled ?? prev.disabled,
            markdownOnly: mergedInput.markdownOnly ?? prev.markdownOnly,
            promptOnly: mergedInput.promptOnly ?? prev.promptOnly,
            runOnEdit: mergedInput.runOnEdit ?? prev.runOnEdit,
            substituteRegex: mergedInput.substituteRegex ?? prev.substituteRegex,
            minDepth: mergedInput.minDepth !== undefined ? mergedInput.minDepth : prev.minDepth,
            maxDepth: mergedInput.maxDepth !== undefined ? mergedInput.maxDepth : prev.maxDepth,
          };
          currentScripts[existingIdx] = savedScript;
        } else {
          if (mergedInput.findRegex === undefined) {
            throw new Error('Field "findRegex" is required when creating a new regex script');
          }
          [savedScript] = normalizeRegexScripts([
            {
              ...mergedInput,
              replaceString: mergedInput.replaceString ?? '',
            },
          ]);
          currentScripts.push(savedScript);
        }

        saveScopeScripts(currentScripts);
        return jsonResponse({
          status: existingIdx >= 0 ? 'updated' : 'created',
          scope: input.scope,
          targetId: resolvedTargetId,
          script: savedScript,
          totalScripts: currentScripts.length,
        });
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  // 6. tavern_set_card_assets
  server.registerTool(
    'tavern_set_card_assets',
    {
      title: 'Set AgyTavern Card Visual Assets',
      description:
        'Copy local avatarPath, backgroundPath, and spritePaths into store assets/, update card avatarFile & extensions.agy_visuals, and rewrite V3 PNG.',
      inputSchema: {
        cardId: z.string(),
        avatarPath: z.string().optional(),
        backgroundPath: z.string().optional(),
        spritePaths: z.record(z.string()).optional(),
      },
    },
    async (input) => {
      try {
        const card = service.store.getCard(input.cardId);
        if (!card) throw new Error(`Character card "${input.cardId}" not found`);

        const nextExtensions: Record<string, unknown> = { ...(card.extensions || {}) };
        const prevVisuals = isPlainObject(nextExtensions.agy_visuals)
          ? nextExtensions.agy_visuals
          : {};
        const prevSprites = isPlainObject(prevVisuals.sprites)
          ? ({ ...prevVisuals.sprites } as Record<string, string>)
          : {};
        let backgroundFile =
          typeof prevVisuals.backgroundFile === 'string' ? prevVisuals.backgroundFile : undefined;

        if (input.backgroundPath) {
          const bgBytes = readLocalFileBytes(input.backgroundPath, 'Background image');
          const bgExt = extname(input.backgroundPath).toLowerCase() || '.png';
          backgroundFile = service.store.saveAsset(`${card.id}-bg${bgExt}`, bgBytes);
        }

        if (input.spritePaths) {
          for (const [emotion, filePath] of Object.entries(input.spritePaths)) {
            const spBytes = readLocalFileBytes(filePath, `Sprite image (${emotion})`);
            const spExt = extname(filePath).toLowerCase() || '.png';
            const safeEmotion = emotion.replace(/[^A-Za-z0-9._-]/g, '_');
            prevSprites[emotion] = service.store.saveAsset(
              `${card.id}-sprite-${safeEmotion}${spExt}`,
              spBytes,
            );
          }
        }

        nextExtensions.agy_visuals = {
          ...(backgroundFile ? { backgroundFile } : {}),
          sprites: prevSprites,
        };

        const overrideAvatar = input.avatarPath
          ? readLocalFileBytes(input.avatarPath, 'Avatar image')
          : undefined;
        if (overrideAvatar && !isPngBuffer(overrideAvatar)) {
          throw new Error(`Avatar file must be a valid PNG image: ${input.avatarPath}`);
        }

        const updatedCard = service.saveCard({
          ...card,
          avatarFile:
            overrideAvatar && (!card.avatarFile || !card.avatarFile.toLowerCase().endsWith('.png'))
              ? `${card.id}.png`
              : card.avatarFile || `${card.id}.png`,
          extensions: nextExtensions,
        });

        const savedAvatarFile = syncCardPngAsset(service, updatedCard, overrideAvatar);
        const finalCard =
          savedAvatarFile !== updatedCard.avatarFile
            ? service.saveCard({ ...updatedCard, avatarFile: savedAvatarFile })
            : updatedCard;

        return jsonResponse({
          cardId: finalCard.id,
          avatarFile: finalCard.avatarFile,
          agy_visuals: finalCard.extensions?.agy_visuals,
        });
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  // 7. tavern_inspect_chat
  server.registerTool(
    'tavern_inspect_chat',
    {
      title: 'Inspect & Patch AgyTavern Chat State',
      description:
        'Inspect a chat session (by chatId or active chat) for turn summaries, branch stats, leaf variablesSnapshot & structured MVU state, and optionally hot-patch leaf variables.',
      inputSchema: {
        chatId: z.string().optional(),
        cardId: z.string().optional(),
        patchVariables: z.record(z.unknown()).optional(),
      },
    },
    async (input) => {
      try {
        const settings = service.store.getSettings();
        let chat = input?.chatId ? service.store.getChat(input.chatId) : null;
        if (input?.chatId && !chat) {
          throw new Error(`Chat "${input.chatId}" not found`);
        }
        if (!chat) {
          const targetCardId = input?.cardId || settings.activeCardId;
          if (targetCardId && service.store.getCard(targetCardId)) {
            chat = service.ensureChatForCard(targetCardId);
          } else {
            chat = service.store.listChats()[0] || null;
          }
        }
        if (!chat) throw new Error('No chat session found');

        let patched = false;
        if (input?.patchVariables && Object.keys(input.patchVariables).length > 0) {
          const leaf = getActiveLeafNode(chat);
          if (!leaf) throw new Error(`Chat "${chat.id}" has no active leaf node to patch`);
          const { nextSnapshot } = applyVariablePatches(
            leaf.variablesSnapshot || {},
            input.patchVariables,
          );
          chat = service.store.saveChat(
            editMessageInPlace(chat, leaf.id, leaf.content, nextSnapshot),
          );
          patched = true;
        }

        const branch = getActiveBranch(chat);
        const leaf = branch.length > 0 ? branch[branch.length - 1].node : null;
        const allNodes = Object.values(chat.nodes);
        const branchPoints = allNodes
          .filter((n) => n.childrenIds.length > 1)
          .map((n) => ({ nodeId: n.id, choicesCount: n.childrenIds.length }));
        const variablesSnapshot = leaf?.variablesSnapshot ?? {};
        const structuredState = extractStructuredFromSnapshot(variablesSnapshot);
        const card = service.store.getCard(chat.characterId);

        return jsonResponse({
          chatId: chat.id,
          title: chat.title,
          characterId: chat.characterId,
          personaId: chat.personaId,
          activeRootId: chat.activeRootId,
          leafNodeId: leaf?.id ?? null,
          patched,
          branchStats: {
            totalNodes: allNodes.length,
            rootCount: chat.rootIds.length,
            activeBranchLength: branch.length,
            branchPointCount: branchPoints.length + (chat.rootIds.length > 1 ? 1 : 0),
            branchPoints,
          },
          turns: branch.map((t, index) => ({
            index,
            nodeId: t.node.id,
            role: t.node.role,
            name: t.node.name,
            swipeIndex: t.swipeIndex,
            swipeTotal: t.swipeTotal,
            preview: t.node.content.slice(0, 120),
            contentLength: t.node.content.length,
            updatedAt: t.node.updatedAt,
          })),
          variablesSnapshot,
          structuredState,
          cardInitVariables: card?.extensions?.mvu_init ?? null,
        });
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  // 8. tavern_import_export
  server.registerTool(
    'tavern_import_export',
    {
      title: 'Import or Export SillyTavern Files',
      description:
        'Import a local .png/.json file (card, lorebook, or preset) into AgyTavern, or export a character card by cardId as a standard V3 .png to a local outputPath.',
      inputSchema: {
        mode: z.enum(['import', 'export']),
        filePath: z.string().optional().describe('Local .png or .json path for import mode'),
        kind: z.enum(['auto', 'card', 'lorebook', 'preset']).default('auto'),
        name: z.string().optional().describe('Optional override name when importing lorebook/preset'),
        cardId: z.string().optional().describe('Character card ID for export mode'),
        outputPath: z
          .string()
          .optional()
          .describe('Target local .png file path (or directory) for export mode'),
      },
    },
    async (input) => {
      try {
        if (input.mode === 'import') {
          if (!input.filePath) {
            throw new Error('Field "filePath" is required when mode is "import"');
          }
          const bytes = readLocalFileBytes(input.filePath, 'Import file');
          const fileName = basename(input.filePath);

          if (isPngBuffer(bytes)) {
            const card = service.importCardPayload({
              filename: fileName,
              contentBase64: Buffer.from(bytes).toString('base64'),
            });
            return jsonResponse({
              mode: 'import',
              kind: 'card',
              id: card.id,
              name: card.name,
              avatarFile: card.avatarFile,
            });
          }

          const raw = JSON.parse(Buffer.from(bytes).toString('utf-8')) as Record<string, unknown>;
          const resolvedKind = input.kind === 'auto' ? detectJsonImportKind(raw) : input.kind;

          if (resolvedKind === 'card') {
            const card = service.importCardPayload({ filename: fileName, json: raw });
            return jsonResponse({
              mode: 'import',
              kind: 'card',
              id: card.id,
              name: card.name,
              avatarFile: card.avatarFile,
            });
          }

          if (resolvedKind === 'lorebook') {
            const fallbackName =
              input.name || (typeof raw.name === 'string' && raw.name) || basename(fileName, '.json');
            const book = normalizeLorebook(raw, fallbackName);
            const saved = service.store.saveLorebook(book);
            return jsonResponse({
              mode: 'import',
              kind: 'lorebook',
              id: saved.id,
              name: saved.name,
              entriesCount: saved.entries.length,
            });
          }

          const fallbackName =
            input.name || (typeof raw.name === 'string' && raw.name) || basename(fileName, '.json');
          const preset: PromptPreset = Array.isArray(raw.blocks)
            ? ({
                ...(raw as unknown as PromptPreset),
                name: fallbackName,
                updatedAt: Date.now(),
              } as PromptPreset)
            : importSillyTavernPreset(raw, fallbackName);
          const saved = service.store.savePreset(preset);
          return jsonResponse({
            mode: 'import',
            kind: 'preset',
            id: saved.id,
            name: saved.name,
            blocksCount: saved.blocks.length,
          });
        }

        // mode === 'export'
        const targetCardId = input.cardId || service.store.getSettings().activeCardId;
        if (!targetCardId) {
          throw new Error('Field "cardId" is required when no active card is selected');
        }
        const { filename, bytes } = service.exportCardPng(targetCardId);
        let destPath: string;
        if (input.outputPath) {
          const isExistingDir =
            existsSync(input.outputPath) && statSync(input.outputPath).isDirectory();
          destPath = isExistingDir ? join(input.outputPath, filename) : input.outputPath;
        } else {
          destPath = join(service.store.dataDir, 'exports', filename);
        }
        mkdirSync(dirname(destPath), { recursive: true });
        writeFileSync(destPath, bytes);
        return jsonResponse({
          mode: 'export',
          kind: 'card',
          cardId: targetCardId,
          filename,
          outputPath: destPath,
          bytesWritten: bytes.byteLength,
        });
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  // 9. tavern_list_templates
  server.registerTool(
    'tavern_list_templates',
    {
      title: 'List Built-in AgyTavern Card Templates',
      description:
        'List the 3 built-in open-source V3 card templates (narrative-v3, mvu-rpg-hud, world-sim-ensemble) usable via tavern_upsert_card templateId, plus the interactive in-tavern Card-Maker Workshop card ID.',
      inputSchema: {},
    },
    async () => {
      try {
        return jsonResponse({
          templates: listCardTemplates(),
          workshopCardId: CARDMAKER_WORKSHOP_ID,
          workshopCardName: '织梦制卡工坊 · 司契',
        });
      } catch (err) {
        return errorResponse(err);
      }
    },
  );
}
