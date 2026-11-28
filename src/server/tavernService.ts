import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createPlaceholderPng,
  embedCharacterIntoPng,
  extractCharacterFromPng,
  isPngBuffer,
} from '../core/cards/pngCodec.ts';
import {
  exportCardToV2AndV3,
  exportLorebookToSTJson,
  normalizeCharacterCard,
  normalizeLorebook,
  normalizeRegexScripts,
} from '../core/cards/cardNormalizer.ts';
import { compileWorkshopDraftToCard } from '../core/cards/cardMakerWorkshop.ts';
import { getWorkshopMaster } from '../core/cards/workshopMasters.ts';
import {
  buildUiForgeHtml,
  dryRunCardLorebook,
  type UiForgeThemeId,
} from '../core/cards/cardForgeEngine.ts';
import { normalizePersona, resolveEffectivePersona } from '../core/cards/personaStore.ts';
import {
  activateNodePath,
  appendMessage,
  createChatFromCard,
  deleteNodeSubtree,
  editMessageInPlace,
  exportSillyTavernJsonl,
  forkBranchFromEdit,
  getActiveBranch,
  getActiveLeafNode,
  importSillyTavernJsonl,
  switchSwipe,
} from '../core/chat/chatTree.ts';
import {
  CatGodToolStreamUnpacker,
  buildCatGodIncrementalReminder,
  compileCatGodTextFallback,
  compileCatGodToolRequest,
  getDefaultCatGodOracleState,
  isCatGodPreset,
} from '../core/prompt/catgodCompiler.ts';
import { expandMacros } from '../core/prompt/macroEngine.ts';
import { evaluateEjsTemplate } from '../core/prompt/ejsEngine.ts';
import {
  MVU_FLAT_SNAPSHOT_KEY,
  applyMvuUpdatesFromText,
  deepClone,
  deepMergeMvuObjects,
  extractInitVarFromLorebooks,
  extractStructuredState,
  hasByPath,
  isPlainObject,
  parseFlatValue,
  serializeStructuredToFlat,
  setByPath,
  unsetByPath,
  type MvuApplyResult,
  type MvuState,
} from '../core/mvu/mvuEngine.ts';
import {
  compressHistoryWithMemory,
  extractMemorySummary,
  normalizeMemoryPluginConfig,
} from '../core/memory/memoryEngine.ts';
import {
  assemblePrompt,
  createDefaultPreset,
  importSillyTavernPreset,
} from '../core/prompt/promptAssembler.ts';
import { applyRegexPipeline } from '../core/regex/regexEngine.ts';
import { executeStScript } from '../core/slash/stScriptRunner.ts';
import type {
  AppSettings,
  CharacterCard,
  ChatSession,
  ConnectionProfile,
  LLMDriverKind,
  Lorebook,
  LorebookEntry,
  PromptPreset,
  PromptPreviewResult,
  RegexScript,
  RuntimeCapabilities,
  UserPersona,
} from '../core/types.ts';
import {
  checkAgyPythonSdk,
  detectLatestInteractiveAgyConversation,
  formatAgyHostBridgeIncrementalPrompt,
  formatAgyHostBridgePrompt,
  readAgyTurnSnapshot,
  streamWithDriver,
  testConnectionProfile,
} from './llm/drivers.ts';
import {
  formatDirectorSystemChunks,
  markDirectorTurnDone,
  stageDirectorTurn,
  type AgyBridgeMode,
} from './hooks/directorState.ts';
import { TavernDataStore } from './storage/dataStore.ts';

export interface BootstrapPayload {
  cards: CharacterCard[];
  personas: UserPersona[];
  lorebooks: Lorebook[];
  presets: PromptPreset[];
  globalRegexScripts: RegexScript[];
  connections: ConnectionProfile[];
  chats: ChatSession[];
  settings: AppSettings;
  capabilities: RuntimeCapabilities;
}

interface PendingBridgePrep {
  chatId: string;
  connectionId: string;
  bridgeMode: AgyBridgeMode;
  triggeredLoreIds: string[];
  isIncremental: boolean;
  parentIdForReply: string | null;
  preview: PromptPreviewResult;
  createdAt: number;
}

interface RpcGenerationJob {
  jobId: string;
  chatId: string;
  status: 'running' | 'done' | 'error';
  content: string;
  reasoning: string;
  controller: AbortController;
  chat?: ChatSession;
  nodeId?: string;
  settings?: AppSettings;
  error?: string;
  createdAt: number;
}

function formatMvuOutputText(rawText: string, mvuResult: MvuApplyResult): string {
  if (!/<(?:UpdateVariable|JSONPatch)\b/i.test(rawText)) {
    return rawText;
  }
  if (mvuResult.patches.length === 0) {
    return mvuResult.cleanedText || rawText;
  }
  const lines = mvuResult.patches.slice(0, 12).map((p) => {
    const target = p.key !== undefined ? `${p.path}[${p.key}]` : p.path;
    const valStr = p.value !== undefined ? ` → ${JSON.stringify(p.value)}` : '';
    return `- \`${p.op}\` \`${target || '(root)'}\`${valStr}`;
  });
  if (mvuResult.patches.length > 12) {
    lines.push(`- …共 ${mvuResult.patches.length} 项变量变更`);
  }
  const summaryBlock = `<details class="mvu-patch-log"><summary>📊 状态变量更新 (${mvuResult.patches.length} 项)</summary>\n\n${lines.join('\n')}\n\n</details>`;
  return mvuResult.cleanedText ? `${mvuResult.cleanedText}\n\n${summaryBlock}` : summaryBlock;
}

function syncFlatVarsDiffIntoStructured(
  prevFlat: Record<string, string>,
  incomingFlat: Record<string, string>,
  prevStructured?: MvuState,
): { nextFlat: Record<string, string>; nextStructured: MvuState } {
  const nextStruct = deepClone(extractStructuredState(prevFlat, prevStructured));
  for (const [k, v] of Object.entries(incomingFlat)) {
    if (k === MVU_FLAT_SNAPSHOT_KEY || k === 'stat_data') continue;
    if (prevFlat[k] !== v) {
      setByPath(nextStruct, k, parseFlatValue(v));
    }
  }
  for (const k of Object.keys(prevFlat)) {
    if (k === MVU_FLAT_SNAPSHOT_KEY || k === 'stat_data') continue;
    if (!(k in incomingFlat)) {
      unsetByPath(nextStruct, k);
    }
  }
  const cleanBase: Record<string, string> = {};
  for (const [k, v] of Object.entries(incomingFlat)) {
    if (k === MVU_FLAT_SNAPSHOT_KEY || k === 'stat_data') continue;
    cleanBase[k] = v;
  }
  if (Object.keys(nextStruct).length === 0) {
    return { nextFlat: cleanBase, nextStructured: {} };
  }
  const nextFlat = serializeStructuredToFlat(nextStruct, cleanBase);
  return { nextFlat, nextStructured: nextStruct };
}

function sanitizeStructuredIncoming(
  raw: MvuState,
  prevStructured?: MvuState,
): MvuState {
  const cleaned = deepClone(raw);
  delete cleaned[MVU_FLAT_SNAPSHOT_KEY];
  if (typeof cleaned.stat_data === 'string') {
    delete cleaned.stat_data;
  }
  const prevMirrors =
    prevStructured && isPlainObject(prevStructured.stat_data)
      ? serializeStructuredToFlat(prevStructured, {})
      : {};
  if (isPlainObject(cleaned.stat_data)) {
    delete cleaned.stat_data[MVU_FLAT_SNAPSHOT_KEY];
    for (const k of Object.keys(cleaned)) {
      if (k === 'stat_data') continue;
      if (
        k.startsWith('stat_data.') ||
        ((k.includes('.') || k.includes('[')) &&
          (hasByPath(cleaned.stat_data, k) || k in prevMirrors))
      ) {
        delete cleaned[k];
      }
    }
  }
  return cleaned;
}

export class TavernService {
  public readonly store: TavernDataStore;
  private apiBase = '';
  private pendingBridgePreps = new Map<string, PendingBridgePrep>();
  private finalizedBridgeTurns = new Map<
    string,
    { chat: ChatSession; nodeId: string; settings: AppSettings }
  >();
  private rpcJobs = new Map<string, RpcGenerationJob>();

  constructor(dataDir?: string) {
    this.store = new TavernDataStore(dataDir);
  }

  private pruneRuntimeCaches(): void {
    const cutoff = Date.now() - 60 * 60_000;
    for (const [k, v] of this.pendingBridgePreps) {
      if (v.createdAt < cutoff) this.pendingBridgePreps.delete(k);
    }
    for (const [k, v] of this.rpcJobs) {
      if (v.status !== 'running' && v.createdAt < cutoff) this.rpcJobs.delete(k);
    }
  }

  public prepareRecaptureContext(
    chatId: string,
    overrideTurnToken?: string,
    overrideConvId?: string,
  ): {
    built: ReturnType<TavernService['buildPromptForChat']>;
    leaf: NonNullable<ReturnType<typeof getActiveLeafNode>>;
    turnToken?: string;
    bridgeMode?: AgyBridgeMode;
    preferredConversationId: string;
    fallbackUserMessage: string;
    triggeredLoreIds: string[];
    isIncremental: boolean;
  } {
    const chat = this.store.getChat(chatId);
    if (!chat) throw new Error(`Chat ${chatId} not found`);
    const leaf = getActiveLeafNode(chat);
    if (!leaf || leaf.role !== 'user') {
      throw new Error('当前对话末尾没有待回复的用户消息，无需重新捕捉。');
    }

    const built = this.buildPromptForChat({ chatId, dryRun: true });
    const pending = chat.agyBridgeState?.pendingTurn;
    const matchesPending = pending && (!pending.userNodeId || pending.userNodeId === leaf.id);
    const turnToken = overrideTurnToken || (matchesPending ? pending.turnToken : undefined);
    const bridgeMode = matchesPending ? pending.bridgeMode : undefined;
    const preferredConversationId =
      overrideConvId ||
      (matchesPending ? pending.preferredConversationId : '') ||
      chat.agyBridgeState?.hostConversationId ||
      '';
    const triggeredLoreIds = matchesPending
      ? pending.triggeredLoreIds
      : built.preview.triggeredLore.map((t) => `${t.lorebookId}:${t.entryId}`);
    const isIncremental = Boolean(matchesPending ? pending.isIncremental : false);

    return {
      built,
      leaf,
      turnToken,
      bridgeMode,
      preferredConversationId,
      fallbackUserMessage: leaf.content,
      triggeredLoreIds,
      isIncremental,
    };
  }

  public prepareExternalStreamRequest(params: {
    built: ReturnType<TavernService['buildPromptForChat']>;
    profile: ConnectionProfile;
    settings: AppSettings;
  }) {
    const oracleState = params.settings.catgodOracle || getDefaultCatGodOracleState();
    const catgodActive = isCatGodPreset(params.built.preset);
    const supportsToolCalling =
      params.profile.driver === 'openai-compatible' ||
      params.profile.driver === 'gemini-api' ||
      params.profile.driver === 'anthropic';

    let streamMessages = params.built.preview.messages;
    let richMessages: ReturnType<typeof compileCatGodToolRequest>['messages'] | undefined;
    let tools: ReturnType<typeof compileCatGodToolRequest>['tools'] | undefined;
    let toolChoice: ReturnType<typeof compileCatGodToolRequest>['toolChoice'] | undefined;
    let toolUnpacker: CatGodToolStreamUnpacker | undefined;

    if (
      catgodActive &&
      params.built.preset.spreset?.toolCalling !== false &&
      supportsToolCalling
    ) {
      const compiled = compileCatGodToolRequest({
        preview: params.built.preview,
        preset: params.built.preset,
        history: [],
        oracleState,
        modelId: params.profile.model,
      });
      richMessages = compiled.messages;
      tools = compiled.tools;
      toolChoice = compiled.toolChoice;
      toolUnpacker = new CatGodToolStreamUnpacker({
        isChatMode: oracleState.mode === 'chat',
      });
    } else if (catgodActive) {
      streamMessages = compileCatGodTextFallback(
        params.built.preview.messages,
        params.built.preset,
        oracleState,
      );
    }

    return {
      messages: streamMessages,
      richMessages,
      tools,
      toolChoice,
      toolUnpacker,
    };
  }

  public setApiBase(apiBase: string): void {
    this.apiBase = apiBase;
  }

  public async getBootstrap(options?: { isAuxPane?: boolean }): Promise<BootstrapPayload> {
    const cards = this.store.listCards();
    const personas = this.store.listPersonas();
    const lorebooks = this.store.listLorebooks();
    const presets = this.store.listPresets();
    const globalRegexScripts = this.store.listGlobalRegexScripts();
    const connections = this.store.listConnections();
    let settings = this.store.getSettings();
    let settingsChanged = false;

    // Clean migration: keep Irene's character lorebook bound to Irene only rather than global across all cards.
    const ireneCard = cards.find((c) => c.id === 'card-irene-astral');
    if (
      ireneCard?.boundLorebookIds.includes('lore-irene-archivum') &&
      settings.globalLorebookIds.includes('lore-irene-archivum')
    ) {
      settings = {
        ...settings,
        globalLorebookIds: settings.globalLorebookIds.filter((id) => id !== 'lore-irene-archivum'),
      };
      settingsChanged = true;
    }

    let activeCardId = settings.activeCardId;
    if (!cards.some((c) => c.id === activeCardId) && cards[0]) {
      activeCardId = cards[0].id;
    }

    if (options?.isAuxPane) {
      const latestConv = detectLatestInteractiveAgyConversation(this.store.dataDir);
      if (latestConv) {
        const allChats = this.store.listChats();
        const boundChat = allChats.find(
          (c) => c.agyBridgeState?.hostConversationId === latestConv.conversationId,
        );
        if (boundChat && cards.some((c) => c.id === boundChat.characterId)) {
          activeCardId = boundChat.characterId;
          if (settings.activeChatIdByCard[activeCardId] !== boundChat.id) {
            settings = {
              ...settings,
              activeCardId,
              activeChatIdByCard: {
                ...settings.activeChatIdByCard,
                [activeCardId]: boundChat.id,
              },
            };
            settingsChanged = true;
          }
        } else if (!latestConv.hasTavernTurns && activeCardId) {
          // Brand-new AGY host conversation with no prior Tavern turns: start cleanly on a fresh save
          // instead of auto-loading an older conversation's progressed save.
          const cardChats = allChats.filter((c) => c.characterId === activeCardId);
          const curChatId = settings.activeChatIdByCard[activeCardId];
          const curChat = cardChats.find((c) => c.id === curChatId) || cardChats[0];
          const curProgressed =
            curChat &&
            (Object.values(curChat.nodes).some((n) => n.parentId !== null) ||
              Boolean(curChat.agyBridgeState?.hostConversationId));
          if (curProgressed) {
            const untouchedChat = cardChats.find(
              (c) =>
                !Object.values(c.nodes).some((n) => n.parentId !== null) &&
                !c.agyBridgeState?.hostConversationId,
            );
            if (untouchedChat) {
              settings = {
                ...settings,
                activeChatIdByCard: {
                  ...settings.activeChatIdByCard,
                  [activeCardId]: untouchedChat.id,
                },
              };
              settingsChanged = true;
            } else {
              this.createNewChat(activeCardId);
              settings = this.store.getSettings();
            }
          }
        }
      }
    }

    const chats = this.store.listChats(activeCardId || undefined);
    let updatedSettings = settings;
    if (activeCardId !== settings.activeCardId || settingsChanged) {
      updatedSettings = this.store.saveSettings({ ...settings, activeCardId });
    }

    const sdkStatus = await checkAgyPythonSdk();
    return {
      cards,
      personas,
      lorebooks,
      presets,
      globalRegexScripts,
      connections,
      chats,
      settings: updatedSettings,
      capabilities: {
        loopbackApiBase: this.apiBase,
        agyPythonSdkAvailable: sdkStatus.available,
        agyPythonSdkReason: sdkStatus.reason,
        surfaceMode: this.apiBase ? 'mcp-app' : 'standalone',
        dataDir: this.store.dataDir,
      },
    };
  }

  // --- Cards ---
  public importCardPayload(input: {
    filename?: string;
    contentBase64?: string;
    json?: Record<string, unknown>;
  }): CharacterCard {
    let rawJson: Record<string, unknown>;
    let pngBytes: Uint8Array | null = null;

    if (input.contentBase64) {
      const bytes = new Uint8Array(Buffer.from(input.contentBase64, 'base64'));
      if (isPngBuffer(bytes)) {
        pngBytes = bytes;
        rawJson = extractCharacterFromPng(bytes).rawJson;
      } else {
        rawJson = JSON.parse(Buffer.from(bytes).toString('utf-8')) as Record<string, unknown>;
      }
    } else if (input.json) {
      rawJson = input.json;
    } else {
      throw new Error('Missing card JSON or PNG base64 content');
    }

    const id = `card-${randomUUID().slice(0, 12)}`;
    const avatarFile = `${id}.png`;
    const card = normalizeCharacterCard(rawJson, { id, avatarFile });

    // Persist avatar PNG (either uploaded PNG or generated placeholder with embedded metadata)
    if (pngBytes) {
      this.store.saveAsset(avatarFile, pngBytes);
    } else {
      const { v2, v3 } = exportCardToV2AndV3(card);
      const placeholder = createPlaceholderPng(256, 256, [90, 118, 224]);
      this.store.saveAsset(avatarFile, embedCharacterIntoPng(placeholder, v2, v3));
    }

    const savedCard = this.store.saveCard(card);
    this.ensureChatForCard(savedCard.id);
    const settings = this.store.getSettings();
    this.store.saveSettings({ ...settings, activeCardId: savedCard.id });
    return savedCard;
  }

  public saveCard(cardInput: CharacterCard): CharacterCard {
    const existing = this.store.getCard(cardInput.id);
    const card: CharacterCard = {
      ...cardInput,
      avatarFile: cardInput.avatarFile || existing?.avatarFile || `${cardInput.id}.png`,
      updatedAt: Date.now(),
    };
    if (!this.store.readAsset(card.avatarFile!)) {
      const { v2, v3 } = exportCardToV2AndV3(card);
      const placeholder = createPlaceholderPng(256, 256, [90, 118, 224]);
      this.store.saveAsset(card.avatarFile!, embedCharacterIntoPng(placeholder, v2, v3));
    }
    return this.store.saveCard(card);
  }

  public createCardFromDraft(
    draft: Record<string, unknown>,
    switchToCard = false,
  ): { card: CharacterCard; chatId: string; switched: boolean } {
    const existingTarget =
      typeof draft.createdCardId === 'string' && draft.createdCardId.trim()
        ? this.store.getCard(draft.createdCardId.trim())
        : null;
    const compiled = compileWorkshopDraftToCard(draft, existingTarget);
    const saved = this.saveCard(compiled);
    const existingAsset = saved.avatarFile ? this.store.readAsset(saved.avatarFile) : null;
    const basePng =
      existingAsset && isPngBuffer(existingAsset)
        ? existingAsset
        : createPlaceholderPng(256, 256, [124, 92, 230]);
    const { v2, v3 } = exportCardToV2AndV3(saved);
    this.store.saveAsset(
      saved.avatarFile || `${saved.id}.png`,
      embedCharacterIntoPng(basePng, v2, v3),
    );

    const existingChats = this.store.listChats(saved.id);
    const settings = this.store.getSettings();
    const persona = resolveEffectivePersona(
      this.store.listPersonas(),
      settings.activePersonaId,
      saved,
    );

    let chat: ChatSession;
    const firstChat = existingChats[0];
    const isUntouchedStarter =
      firstChat &&
      Object.values(firstChat.nodes).every((n) => n.parentId === null) &&
      !firstChat.agyBridgeState?.hostConversationId;

    if (isUntouchedStarter) {
      const rebuilt = this.seedChatInitialMvu(
        createChatFromCard(saved, persona.id, persona.name, settings.globalVariables),
        saved,
        persona,
        settings,
      );
      chat = this.store.saveChat({
        ...rebuilt,
        id: firstChat.id,
        createdAt: firstChat.createdAt,
      });
    } else if (existingChats.length > 0) {
      chat = this.ensureChatForCard(saved.id);
    } else {
      chat = this.createNewChat(saved.id);
    }

    if (switchToCard) {
      const latestSettings = this.store.getSettings();
      this.store.saveSettings({
        ...latestSettings,
        activeCardId: saved.id,
        activeChatIdByCard: {
          ...latestSettings.activeChatIdByCard,
          [saved.id]: chat.id,
        },
      });
    }

    return {
      card: saved,
      chatId: chat.id,
      switched: Boolean(switchToCard),
    };
  }

  public exportCardPng(cardId: string): { filename: string; bytes: Uint8Array } {
    const card = this.store.getCard(cardId);
    if (!card) throw new Error(`Card ${cardId} not found`);
    const existingAvatar = card.avatarFile ? this.store.readAsset(card.avatarFile) : null;
    const basePng =
      existingAvatar && isPngBuffer(existingAvatar)
        ? existingAvatar
        : createPlaceholderPng(256, 256, [104, 88, 232]);
    const { v2, v3 } = exportCardToV2AndV3(card);
    const embedded = embedCharacterIntoPng(basePng, v2, v3);
    const safeTitle = (card.name || 'character').replace(/[\\/:*?"<>|]/g, '_');
    return { filename: `${safeTitle}.png`, bytes: embedded };
  }

  // --- Chats & Branches ---
  public ensureChatForCard(cardId: string): ChatSession {
    const card = this.store.getCard(cardId);
    if (!card) throw new Error(`Card ${cardId} not found`);
    const settings = this.store.getSettings();
    const preferredId = settings.activeChatIdByCard[cardId];
    if (preferredId) {
      const found = this.store.getChat(preferredId);
      if (found) return found;
    }
    const existing = this.store.listChats(cardId);
    if (existing.length > 0) {
      this.store.saveSettings({
        ...settings,
        activeChatIdByCard: { ...settings.activeChatIdByCard, [cardId]: existing[0].id },
      });
      return existing[0];
    }
    return this.createNewChat(cardId);
  }

  public createNewChat(cardId: string): ChatSession {
    const card = this.store.getCard(cardId);
    if (!card) throw new Error(`Card ${cardId} not found`);
    const settings = this.store.getSettings();
    const persona = resolveEffectivePersona(
      this.store.listPersonas(),
      settings.activePersonaId,
      card,
    );
    const chat = this.seedChatInitialMvu(
      createChatFromCard(card, persona.id, persona.name, settings.globalVariables),
      card,
      persona,
      settings,
    );
    const saved = this.store.saveChat(chat);
    this.store.saveSettings({
      ...settings,
      activeCardId: cardId,
      activeChatIdByCard: { ...settings.activeChatIdByCard, [cardId]: saved.id },
    });
    return saved;
  }

  public getEffectiveScripts(
    card: CharacterCard,
    preset?: PromptPreset | null,
  ): RegexScript[] {
    return [
      ...this.store.listGlobalRegexScripts(),
      ...(preset?.regexScripts || []),
      ...card.regexScripts,
    ];
  }

  public resolveCardInitialMvu(
    card: CharacterCard,
    persona: UserPersona,
    settings: AppSettings,
  ): Record<string, unknown> | undefined {
    const lorebooks = this.getEffectiveLorebooks(card, settings);
    const loreInit = extractInitVarFromLorebooks(lorebooks, persona.name, card.name);
    const cardInit = isPlainObject(card.initVariables) ? card.initVariables : null;
    if (!loreInit && !cardInit) return undefined;
    const merged: Record<string, unknown> = {};
    if (loreInit) deepMergeMvuObjects(merged, loreInit);
    if (cardInit) deepMergeMvuObjects(merged, cardInit);
    return Object.keys(merged).length > 0 ? merged : undefined;
  }

  private seedChatInitialMvu(
    chat: ChatSession,
    card: CharacterCard,
    persona: UserPersona,
    settings: AppSettings,
  ): ChatSession {
    const initStruct = this.resolveCardInitialMvu(card, persona, settings);
    if (!initStruct) return chat;
    const nextNodes: ChatSession['nodes'] = {};
    for (const [id, node] of Object.entries(chat.nodes)) {
      const existingStruct = extractStructuredState(
        node.variablesSnapshot,
        node.structuredVariables,
      );
      if (Object.keys(existingStruct).length === 0) {
        const nextFlat = serializeStructuredToFlat(initStruct, node.variablesSnapshot);
        nextNodes[id] = {
          ...node,
          variablesSnapshot: nextFlat,
          structuredVariables: deepClone(initStruct),
        };
      } else {
        nextNodes[id] = node;
      }
    }
    return { ...chat, nodes: nextNodes };
  }

  public getEffectiveLorebooks(card: CharacterCard, settings: AppSettings): Lorebook[] {
    const all = this.store.listLorebooks();
    const wantedIds = new Set([...settings.globalLorebookIds, ...card.boundLorebookIds]);
    const list: Lorebook[] = [];
    if (card.characterBook) list.push(card.characterBook);
    for (const b of all) {
      if (wantedIds.has(b.id)) list.push(b);
    }
    return list;
  }

  public buildPromptForChat(params: {
    chatId: string;
    pendingUserMessage?: string;
    regenerateNodeId?: string;
    dryRun?: boolean;
  }): {
    preview: PromptPreviewResult;
    card: CharacterCard;
    persona: UserPersona;
    preset: PromptPreset;
    chat: ChatSession;
    scripts: RegexScript[];
    parentIdForReply: string | null;
    userMessageNodeId?: string;
  } {
    let chat = this.store.getChat(params.chatId);
    if (!chat) throw new Error(`Chat ${params.chatId} not found`);

    const card = this.store.getCard(chat.characterId);
    if (!card) throw new Error(`Character card ${chat.characterId} not found`);

    const settings = this.store.getSettings();
    const persona = resolveEffectivePersona(
      this.store.listPersonas(),
      chat.personaId || settings.activePersonaId,
      card,
    );
    const preset =
      this.store.getPreset(settings.activePresetId) ||
      this.store.listPresets()[0] ||
      createDefaultPreset();
    const scripts = this.getEffectiveScripts(card, preset);
    const lorebooks = this.getEffectiveLorebooks(card, settings);

    let parentIdForReply: string | null = null;
    let userMessageNodeId: string | undefined;

    if (params.pendingUserMessage !== undefined) {
      const leaf = getActiveLeafNode(chat);
      const baseVars = leaf ? leaf.variablesSnapshot : {};
      const baseStructured = extractStructuredState(baseVars, leaf?.structuredVariables);
      const expanded = expandMacros(params.pendingUserMessage, {
        charName: card.name,
        userName: persona.name,
        personaDescription: persona.description,
        charDescription: card.description,
        charPersonality: card.personality,
        scenario: card.scenario,
        chatVariables: baseVars,
        globalVariables: settings.globalVariables,
      });
      const processedUser = applyRegexPipeline(expanded.text, {
        phase: 'user_input',
        scripts,
        macroCtx: {
          charName: card.name,
          userName: persona.name,
          chatVariables: expanded.chatVariables,
          globalVariables: expanded.globalVariables,
        },
      });
      const mvuUserRes = applyMvuUpdatesFromText(processedUser, baseStructured);
      const hasUserMvuTag = /<(?:UpdateVariable|JSONPatch)\b/i.test(processedUser);
      const finalUserText = hasUserMvuTag
        ? formatMvuOutputText(processedUser, mvuUserRes)
        : processedUser;
      const nextUserStructured =
        mvuUserRes.patches.length > 0 ? mvuUserRes.nextState : baseStructured;
      const nextUserFlat =
        mvuUserRes.patches.length > 0
          ? serializeStructuredToFlat(nextUserStructured, expanded.chatVariables)
          : expanded.chatVariables;

      const res = appendMessage(chat, leaf ? leaf.id : null, {
        role: 'user',
        name: persona.name,
        content: finalUserText,
        variablesSnapshot: nextUserFlat,
        structuredVariables:
          Object.keys(nextUserStructured).length > 0 ? nextUserStructured : undefined,
      });
      chat = params.dryRun ? res.session : this.store.saveChat(res.session);
      parentIdForReply = res.node.id;
      userMessageNodeId = res.node.id;
    }

    let branch = getActiveBranch(chat);

    if (params.regenerateNodeId) {
      const target = chat.nodes[params.regenerateNodeId];
      if (!target) throw new Error(`Target node ${params.regenerateNodeId} not found`);
      parentIdForReply = target.parentId;
      const idx = branch.findIndex((t) => t.node.id === params.regenerateNodeId);
      if (idx >= 0) {
        branch = branch.slice(0, idx);
      }
    } else if (!parentIdForReply) {
      const leaf = branch[branch.length - 1]?.node;
      parentIdForReply = leaf ? leaf.id : null;
    }

    const latestNode = branch[branch.length - 1]?.node;
    let chatVars = latestNode ? { ...latestNode.variablesSnapshot } : {};
    let chatStructured = extractStructuredState(chatVars, latestNode?.structuredVariables);
    if (Object.keys(chatStructured).length === 0) {
      const fallbackInit = this.resolveCardInitialMvu(card, persona, settings);
      if (fallbackInit) {
        chatStructured = deepClone(fallbackInit);
        chatVars = serializeStructuredToFlat(chatStructured, chatVars);
      }
    }
    const loreTimedState = latestNode?.loreTimedState;

    const memoryCfg = normalizeMemoryPluginConfig(settings.memoryPlugin);
    const branchNodes = branch.map((t) => t.node);
    const compressed = compressHistoryWithMemory(branchNodes, memoryCfg, {
      charName: card.name,
      userName: persona.name,
    });
    const extraDepthInjections =
      memoryCfg.enabled && memoryCfg.autoInjectPrompt && memoryCfg.summaryPrompt.trim()
        ? [
            {
              depth: 0,
              role: 'system' as const,
              order: 999,
              content: memoryCfg.summaryPrompt,
              source: 'Memory Summary Prompt @D0',
            },
          ]
        : undefined;

    const preview = assemblePrompt({
      card,
      persona,
      preset,
      lorebooks,
      history: compressed.history,
      regexScripts: scripts,
      chatVariables: chatVars,
      globalVariables: settings.globalVariables,
      structuredVariables: chatStructured,
      loreTimedState,
      authorNoteOverride: chat.authorNoteOverride,
      extraDepthInjections,
    });

    return {
      preview,
      card,
      persona,
      preset,
      chat,
      scripts,
      parentIdForReply,
      userMessageNodeId,
    };
  }

  public finalizeAssistantReply(params: {
    chatId: string;
    parentId: string | null;
    rawContent: string;
    reasoning: string;
    preview: PromptPreviewResult;
    card: CharacterCard;
    persona: UserPersona;
    scripts: RegexScript[];
    connection: ConnectionProfile;
    agyBridgeUpdate?: {
      hostConversationId: string;
      syncedLoreIds: string[];
      mergeWithPreviousLore?: boolean;
    };
  }): { chat: ChatSession; nodeId: string; settings: AppSettings } {
    const chat = this.store.getChat(params.chatId);
    if (!chat) throw new Error(`Chat ${params.chatId} not found`);
    let settings = this.store.getSettings();

    const memoryExtracted = extractMemorySummary(params.rawContent);
    const rawForProcessing =
      memoryExtracted.matchedTag === 'memory_summary'
        ? memoryExtracted.strippedText
        : params.rawContent;

    const expanded = expandMacros(rawForProcessing, {
      charName: params.card.name,
      userName: params.persona.name,
      personaDescription: params.persona.description,
      charDescription: params.card.description,
      charPersonality: params.card.personality,
      scenario: params.card.scenario,
      chatVariables: params.preview.mutatedVariables,
      globalVariables: params.preview.mutatedGlobalVariables,
    });

    const baseStructured = extractStructuredState(
      expanded.chatVariables,
      params.preview.mutatedStructuredVariables,
    );
    const mvuRes = applyMvuUpdatesFromText(expanded.text, baseStructured);
    const hasMvuTag = /<(?:UpdateVariable|JSONPatch)\b/i.test(expanded.text);
    const textAfterMvu = hasMvuTag ? formatMvuOutputText(expanded.text, mvuRes) : expanded.text;
    const nextStructured = mvuRes.patches.length > 0 ? mvuRes.nextState : baseStructured;
    const nextChatVars =
      mvuRes.patches.length > 0
        ? serializeStructuredToFlat(nextStructured, expanded.chatVariables)
        : expanded.chatVariables;

    const finalContent = applyRegexPipeline(textAfterMvu, {
      phase: 'ai_output',
      scripts: params.scripts,
      macroCtx: {
        charName: params.card.name,
        userName: params.persona.name,
        chatVariables: nextChatVars,
        globalVariables: expanded.globalVariables,
      },
    });

    let settingsChanged = false;
    let nextSettings = { ...settings };

    if (
      JSON.stringify(expanded.globalVariables) !== JSON.stringify(settings.globalVariables)
    ) {
      nextSettings = {
        ...nextSettings,
        globalVariables: expanded.globalVariables,
      };
      settingsChanged = true;
    }

    const oracle = nextSettings.catgodOracle || getDefaultCatGodOracleState();
    let updatedOracle = oracle;
    let oracleChanged = false;
    if (oracle.noteAutoClear && oracle.noteText.trim()) {
      updatedOracle = { ...updatedOracle, noteText: '' };
      oracleChanged = true;
    }
    if (oracle.mode === 'chat' && oracle.autoReturn) {
      updatedOracle = { ...updatedOracle, mode: 'theater' };
      oracleChanged = true;
    }
    if (oracleChanged) {
      nextSettings = { ...nextSettings, catgodOracle: updatedOracle };
      settingsChanged = true;
    }

    if (settingsChanged) {
      nextSettings = this.store.saveSettings(nextSettings);
    }

    const appended = appendMessage(chat, params.parentId, {
      role: 'assistant',
      name: params.card.name,
      content: finalContent,
      reasoning: params.reasoning || undefined,
      variablesSnapshot: nextChatVars,
      structuredVariables: Object.keys(nextStructured).length > 0 ? nextStructured : undefined,
      loreTimedState: params.preview.updatedLoreTimedState,
      modelInfo: {
        profileName: params.connection.name,
        model: params.connection.model,
      },
    });
    if (memoryExtracted.summary) {
      appended.node.memorySummary = memoryExtracted.summary;
    }
    let nextSession = appended.session;
    if (params.agyBridgeUpdate?.hostConversationId) {
      const prevLore =
        params.agyBridgeUpdate.mergeWithPreviousLore && chat.agyBridgeState?.syncedLoreIds
          ? chat.agyBridgeState.syncedLoreIds
          : [];
      const mergedLore = [
        ...new Set([...prevLore, ...params.agyBridgeUpdate.syncedLoreIds]),
      ];
      nextSession = {
        ...nextSession,
        agyBridgeState: {
          hostConversationId: params.agyBridgeUpdate.hostConversationId,
          syncedLeafNodeId: appended.node.id,
          syncedLoreIds: mergedLore,
        },
      };
    } else if (nextSession.agyBridgeState?.pendingTurn) {
      nextSession = {
        ...nextSession,
        agyBridgeState: {
          ...nextSession.agyBridgeState,
          pendingTurn: undefined,
        },
      };
    }
    const saved = this.store.saveChat(nextSession);
    return { chat: saved, nodeId: appended.node.id, settings: nextSettings };
  }

  // --- Uniform RPC Dispatch (used by both HTTP fallback & MCP app-only tool) ---
  public async dispatchAction(action: string, payload: Record<string, unknown>): Promise<unknown> {
    switch (action) {
      case 'bootstrap':
        return this.getBootstrap({
          isAuxPane: Boolean(payload.isAuxPane),
        });

      case 'settings.update': {
        const current = this.store.getSettings();
        return this.store.saveSettings({ ...current, ...(payload as Partial<AppSettings>) });
      }

      case 'card.save': {
        const saved = this.saveCard(payload as unknown as CharacterCard);
        // Re-embed latest V2/V3 metadata into PNG asset so export is always fresh
        const existingPng = saved.avatarFile ? this.store.readAsset(saved.avatarFile) : null;
        if (existingPng && isPngBuffer(existingPng)) {
          const { v2, v3 } = exportCardToV2AndV3(saved);
          this.store.saveAsset(saved.avatarFile!, embedCharacterIntoPng(existingPng, v2, v3));
        }
        if (payload.__rebuildStarterChat) {
          const existingChats = this.store.listChats(saved.id);
          const settings = this.store.getSettings();
          const persona = resolveEffectivePersona(
            this.store.listPersonas(),
            settings.activePersonaId,
            saved,
          );
          if (existingChats.length === 0) {
            this.createNewChat(saved.id);
          } else {
            const firstChat = existingChats[0];
            const untouched =
              Object.values(firstChat.nodes).every((n) => n.parentId === null) &&
              !firstChat.agyBridgeState?.hostConversationId;
            if (untouched) {
              const rebuilt = this.seedChatInitialMvu(
                createChatFromCard(saved, persona.id, persona.name, settings.globalVariables),
                saved,
                persona,
                settings,
              );
              this.store.saveChat({
                ...rebuilt,
                id: firstChat.id,
                createdAt: firstChat.createdAt,
              });
            }
          }
        }
        if (payload.__switchToCard) {
          const chat = this.ensureChatForCard(saved.id);
          const curSettings = this.store.getSettings();
          this.store.saveSettings({
            ...curSettings,
            activeCardId: saved.id,
            activeChatIdByCard: {
              ...curSettings.activeChatIdByCard,
              [saved.id]: chat.id,
            },
          });
        }
        return saved;
      }

      case 'card.createFromDraft': {
        const draft = isPlainObject(payload.draft)
          ? (payload.draft as Record<string, unknown>)
          : {};
        return this.createCardFromDraft(draft, Boolean(payload.switchToCard));
      }

      case 'card.import':
        return this.importCardPayload(payload as { filename?: string; contentBase64?: string; json?: Record<string, unknown> });

      case 'card.delete': {
        const id = String(payload.id || '');
        this.store.deleteCard(id);
        return { ok: true };
      }

      case 'persona.upsert': {
        const list = this.store.listPersonas();
        const next = normalizePersona(payload as Partial<UserPersona> & { name: string });
        const idx = list.findIndex((p) => p.id === next.id);
        if (idx >= 0) list[idx] = next;
        else list.push(next);
        return this.store.savePersonas(list);
      }

      case 'persona.delete': {
        const id = String(payload.id || '');
        const list = this.store.listPersonas().filter((p) => p.id !== id);
        return this.store.savePersonas(list);
      }

      case 'lorebook.save': {
        const book = payload as unknown as Lorebook;
        return this.store.saveLorebook(book);
      }

      case 'lorebook.import': {
        const raw = payload.json as Record<string, unknown>;
        const name = typeof payload.name === 'string' ? payload.name : undefined;
        const book = normalizeLorebook(raw, name);
        return this.store.saveLorebook(book);
      }

      case 'lorebook.export': {
        const id = String(payload.id || '');
        const book = this.store.getLorebook(id);
        if (!book) throw new Error(`Lorebook ${id} not found`);
        return exportLorebookToSTJson(book);
      }

      case 'lorebook.delete': {
        this.store.deleteLorebook(String(payload.id || ''));
        return { ok: true };
      }

      case 'preset.save':
        return this.store.savePreset(payload as unknown as PromptPreset);

      case 'preset.import': {
        const raw = payload.json as Record<string, unknown>;
        const preset = importSillyTavernPreset(
          raw,
          typeof payload.name === 'string' ? payload.name : undefined,
        );
        return this.store.savePreset(preset);
      }

      case 'preset.delete': {
        this.store.deletePreset(String(payload.id || ''));
        return { ok: true };
      }

      case 'regex.saveGlobal': {
        const scripts = normalizeRegexScripts(payload.scripts);
        return this.store.saveGlobalRegexScripts(scripts);
      }

      case 'connection.upsert': {
        const profile = payload.profile as ConnectionProfile;
        const apiKey = typeof payload.apiKey === 'string' ? payload.apiKey : undefined;
        return this.store.upsertConnection(profile, apiKey);
      }

      case 'connection.delete':
        return this.store.deleteConnection(String(payload.id || ''));

      case 'connection.restoreDefaults':
        return this.store.restoreDefaultConnections();

      case 'connection.test': {
        const id = String(payload.id || '');
        const found = this.store.getConnectionWithSecret(id);
        if (!found) throw new Error(`Connection ${id} not found`);
        return testConnectionProfile(found.profile, found.apiKey);
      }

      case 'chat.new':
        return this.createNewChat(String(payload.cardId || ''));

      case 'chat.swipe': {
        const chat = this.store.getChat(String(payload.chatId || ''));
        if (!chat) throw new Error('Chat not found');
        const next = switchSwipe(
          chat,
          String(payload.nodeId || ''),
          (payload.target as 'prev' | 'next' | string) || 'next',
        );
        return this.store.saveChat(next);
      }

      case 'chat.activateNode': {
        const chat = this.store.getChat(String(payload.chatId || ''));
        if (!chat) throw new Error('Chat not found');
        return this.store.saveChat(activateNodePath(chat, String(payload.nodeId || '')));
      }

      case 'chat.editNode': {
        const chat = this.store.getChat(String(payload.chatId || ''));
        if (!chat) throw new Error('Chat not found');
        const nodeId = String(payload.nodeId || '');
        const content = String(payload.content ?? '');
        const mode = payload.mode === 'fork' ? 'fork' : 'inplace';
        const next =
          mode === 'fork'
            ? forkBranchFromEdit(chat, nodeId, content).session
            : editMessageInPlace(
                chat,
                nodeId,
                content,
                payload.variablesSnapshot as Record<string, string> | undefined,
              );
        return this.store.saveChat(next);
      }

      case 'chat.deleteNode': {
        const chat = this.store.getChat(String(payload.chatId || ''));
        if (!chat) throw new Error('Chat not found');
        return this.store.saveChat(deleteNodeSubtree(chat, String(payload.nodeId || '')));
      }

      case 'chat.updateVars': {
        const chat = this.store.getChat(String(payload.chatId || ''));
        if (!chat) throw new Error('Chat not found');
        const leaf = getActiveLeafNode(chat);
        if (!leaf) return chat;
        const incomingVars = (payload.variables as Record<string, string>) || {};
        const { nextFlat, nextStructured } = syncFlatVarsDiffIntoStructured(
          leaf.variablesSnapshot || {},
          incomingVars,
          leaf.structuredVariables,
        );
        return this.store.saveChat(
          editMessageInPlace(chat, leaf.id, leaf.content, nextFlat, nextStructured),
        );
      }

      case 'chat.setStructuredVars': {
        const chat = this.store.getChat(String(payload.chatId || ''));
        if (!chat) throw new Error('Chat not found');
        const targetNode =
          typeof payload.nodeId === 'string' && payload.nodeId
            ? chat.nodes[payload.nodeId]
            : getActiveLeafNode(chat);
        if (!targetNode) return chat;
        const prevStruct = extractStructuredState(
          targetNode.variablesSnapshot,
          targetNode.structuredVariables,
        );
        const incoming = isPlainObject(payload.structuredVariables)
          ? sanitizeStructuredIncoming(payload.structuredVariables as MvuState, prevStruct)
          : {};
        const nextStruct: MvuState = payload.merge
          ? {
              ...prevStruct,
              ...incoming,
            }
          : incoming;
        const baseFlat: Record<string, string> = { ...(targetNode.variablesSnapshot || {}) };
        if (!payload.merge) {
          const oldFlat = serializeStructuredToFlat(prevStruct, {});
          for (const k of Object.keys(oldFlat)) {
            delete baseFlat[k];
          }
          delete baseFlat[MVU_FLAT_SNAPSHOT_KEY];
          delete baseFlat.stat_data;
        }
        const nextFlat = serializeStructuredToFlat(nextStruct, baseFlat);
        return this.store.saveChat(
          editMessageInPlace(chat, targetNode.id, targetNode.content, nextFlat, nextStruct),
        );
      }

      case 'chat.appendMessage': {
        const chat = this.store.getChat(String(payload.chatId || ''));
        if (!chat) throw new Error('Chat not found');
        const leaf = getActiveLeafNode(chat);
        const role =
          payload.role === 'user' || payload.role === 'system' || payload.role === 'assistant'
            ? payload.role
            : 'user';
        const name =
          typeof payload.name === 'string' && payload.name
            ? payload.name
            : role === 'user'
              ? 'User'
              : 'System';
        const content = String(payload.content ?? '');
        const res = appendMessage(chat, leaf ? leaf.id : null, {
          role,
          name,
          content,
        });
        return this.store.saveChat(res.session);
      }

      case 'slash.run': {
        const script = String(payload.script || '');
        const chatId = typeof payload.chatId === 'string' ? payload.chatId : '';
        let chat = chatId ? this.store.getChat(chatId) : null;
        let settings = this.store.getSettings();
        let leaf = chat ? getActiveLeafNode(chat) : null;
        const chatVars: Record<string, string> = { ...(leaf?.variablesSnapshot || {}) };
        const globalVars: Record<string, string> = { ...(settings.globalVariables || {}) };
        let chatDirty = false;
        let globalDirty = false;

        const syncSlashLeaf = (targetLeaf: NonNullable<typeof leaf>, vars: Record<string, string>) => {
          const { nextFlat, nextStructured } = syncFlatVarsDiffIntoStructured(
            targetLeaf.variablesSnapshot || {},
            vars,
            targetLeaf.structuredVariables,
          );
          return { nextFlat, nextStructured };
        };

        const result = await executeStScript(script, {
          variables: chatVars,
          globalVariables: globalVars,
          getVar: (k) => chatVars[k],
          setVar: (k, v) => {
            chatVars[k] = v;
            chatDirty = true;
          },
          delVar: (k) => {
            delete chatVars[k];
            chatDirty = true;
          },
          getGlobalVar: (k) => globalVars[k],
          setGlobalVar: (k, v) => {
            globalVars[k] = v;
            globalDirty = true;
          },
          onSend: async (text) => {
            if (chat) {
              const synced = leaf ? syncSlashLeaf(leaf, chatVars) : null;
              if (leaf && chatDirty && synced) {
                chat = editMessageInPlace(
                  chat,
                  leaf.id,
                  leaf.content,
                  synced.nextFlat,
                  synced.nextStructured,
                );
              }
              const card = this.store.getCard(chat.characterId);
              const persona = resolveEffectivePersona(
                this.store.listPersonas(),
                chat.personaId || settings.activePersonaId,
                card || undefined,
              );
              const appended = appendMessage(chat, leaf ? leaf.id : null, {
                role: 'user',
                name: persona.name,
                content: text,
                variablesSnapshot: synced ? synced.nextFlat : { ...chatVars },
                structuredVariables: synced
                  ? synced.nextStructured
                  : extractStructuredState(chatVars),
              });
              chat = appended.session;
              leaf = appended.node;
              chatDirty = false;
            }
            return text;
          },
          onSendAs: async (name, text) => {
            if (chat) {
              const synced = leaf ? syncSlashLeaf(leaf, chatVars) : null;
              if (leaf && chatDirty && synced) {
                chat = editMessageInPlace(
                  chat,
                  leaf.id,
                  leaf.content,
                  synced.nextFlat,
                  synced.nextStructured,
                );
              }
              const appended = appendMessage(chat, leaf ? leaf.id : null, {
                role: 'assistant',
                name: name || 'Character',
                content: text,
                variablesSnapshot: synced ? synced.nextFlat : { ...chatVars },
                structuredVariables: synced
                  ? synced.nextStructured
                  : extractStructuredState(chatVars),
              });
              chat = appended.session;
              leaf = appended.node;
              chatDirty = false;
            }
            return text;
          },
          onSys: async (text) => {
            if (chat) {
              const synced = leaf ? syncSlashLeaf(leaf, chatVars) : null;
              if (leaf && chatDirty && synced) {
                chat = editMessageInPlace(
                  chat,
                  leaf.id,
                  leaf.content,
                  synced.nextFlat,
                  synced.nextStructured,
                );
              }
              const appended = appendMessage(chat, leaf ? leaf.id : null, {
                role: 'system',
                name: 'System',
                content: text,
                variablesSnapshot: synced ? synced.nextFlat : { ...chatVars },
                structuredVariables: synced
                  ? synced.nextStructured
                  : extractStructuredState(chatVars),
              });
              chat = appended.session;
              leaf = appended.node;
              chatDirty = false;
            }
            return text;
          },
        });

        if (chat) {
          if (chatDirty && leaf) {
            const { nextFlat, nextStructured } = syncSlashLeaf(leaf, result.variables);
            chat = editMessageInPlace(chat, leaf.id, leaf.content, nextFlat, nextStructured);
          }
          if (chatDirty || leaf?.id !== getActiveLeafNode(this.store.getChat(chat.id) || chat)?.id) {
            chat = this.store.saveChat(chat);
          }
        }
        if (globalDirty) {
          settings = this.store.saveSettings({
            ...settings,
            globalVariables: result.globalVariables,
          });
        }
        return {
          ...result,
          chat: chat || undefined,
          settings,
        };
      }

      case 'worldbook.mutate': {
        const lorebookId = String(payload.lorebookId || '');
        const cardId = typeof payload.cardId === 'string' ? payload.cardId : '';
        const actionType =
          payload.action === 'deleteEntry' || payload.action === 'toggleEntry'
            ? payload.action
            : 'upsertEntry';
        const entryId = typeof payload.entryId === 'string' ? payload.entryId : '';
        const entryPatch = isPlainObject(payload.entry)
          ? (payload.entry as Partial<LorebookEntry>)
          : undefined;

        let targetBook: Lorebook | null = null;
        let ownerCard: CharacterCard | null = null;
        if (lorebookId === '__charbook__' && cardId) {
          ownerCard = this.store.getCard(cardId);
          targetBook = ownerCard?.characterBook || null;
        } else {
          targetBook = this.store.getLorebook(lorebookId);
        }
        if (!targetBook) throw new Error(`Lorebook ${lorebookId} not found`);

        let nextEntries = [...targetBook.entries];
        if (actionType === 'deleteEntry') {
          nextEntries = nextEntries.filter((e) => e.id !== entryId);
        } else if (actionType === 'toggleEntry') {
          nextEntries = nextEntries.map((e) =>
            e.id === entryId
              ? { ...e, enabled: typeof payload.enabled === 'boolean' ? payload.enabled : !e.enabled }
              : e,
          );
        } else if (entryPatch) {
          const targetId = entryPatch.id || entryId;
          const idx = targetId ? nextEntries.findIndex((e) => e.id === targetId) : -1;
          if (idx >= 0) {
            nextEntries[idx] = { ...nextEntries[idx], ...entryPatch };
          } else {
            const created: LorebookEntry = {
              id: targetId || `entry-${randomUUID().slice(0, 8)}`,
              uid: entryPatch.uid ?? nextEntries.length,
              title: entryPatch.title || entryPatch.keys?.[0] || '新世界书条目',
              keys: entryPatch.keys || [],
              secondaryKeys: entryPatch.secondaryKeys || [],
              selective: entryPatch.selective ?? false,
              selectiveLogic: entryPatch.selectiveLogic || 'AND_ANY',
              content: entryPatch.content || '',
              enabled: entryPatch.enabled ?? true,
              constant: entryPatch.constant ?? false,
              position: entryPatch.position || 'before_char',
              depth: entryPatch.depth ?? 4,
              role: entryPatch.role || 'system',
              order: entryPatch.order ?? 100,
              probability: entryPatch.probability ?? 100,
              useProbability: entryPatch.useProbability ?? true,
              excludeRecursion: entryPatch.excludeRecursion ?? false,
              preventRecursion: entryPatch.preventRecursion ?? false,
              delayUntilRecursion: entryPatch.delayUntilRecursion ?? 0,
              sticky: entryPatch.sticky ?? 0,
              cooldown: entryPatch.cooldown ?? 0,
              delay: entryPatch.delay ?? 0,
              group: entryPatch.group || '',
              groupWeight: entryPatch.groupWeight ?? 100,
            };
            nextEntries.push(created);
          }
        }

        const nextBook: Lorebook = {
          ...targetBook,
          entries: nextEntries,
          updatedAt: Date.now(),
        };
        if (ownerCard) {
          const savedCard = this.saveCard({ ...ownerCard, characterBook: nextBook });
          return { book: savedCard.characterBook, card: savedCard };
        }
        return { book: this.store.saveLorebook(nextBook) };
      }

      case 'card.uploadStageAsset': {
        const rawBase64 = String(payload.contentBase64 || '');
        if (!rawBase64) throw new Error('Missing contentBase64 for stage asset');
        const dataUrlMatch = /^data:image\/([a-zA-Z0-9+.-]+);base64,([\s\S]+)$/i.exec(rawBase64);
        const rawMimeExt = dataUrlMatch?.[1]?.toLowerCase() || '';
        const b64Payload = dataUrlMatch ? dataUrlMatch[2] : rawBase64;
        const bytes = new Uint8Array(Buffer.from(b64Payload, 'base64'));
        if (bytes.byteLength === 0) throw new Error('Empty stage asset payload');

        const rawName = typeof payload.filename === 'string' ? payload.filename : '';
        const extMatch = /\.([a-zA-Z0-9]+)$/.exec(rawName);
        const ext =
          extMatch?.[1]?.toLowerCase() ||
          (rawMimeExt === 'jpeg'
            ? 'jpg'
            : rawMimeExt === 'svg+xml'
              ? 'svg'
              : rawMimeExt || 'png');

        const kind = payload.kind === 'sprite' ? 'sprite' : 'background';
        const emotion = typeof payload.emotion === 'string' && payload.emotion.trim() ? payload.emotion.trim() : 'default';
        const cardId = typeof payload.cardId === 'string' ? payload.cardId : '';
        const safePrefix = (cardId || 'stage').replace(/[^A-Za-z0-9._-]/g, '_');
        const safeEmotion = emotion.replace(/[^A-Za-z0-9._-]/g, '_');
        const targetFilename =
          kind === 'sprite'
            ? `${safePrefix}-sprite-${safeEmotion}.${ext}`
            : `${safePrefix}-bg.${ext}`;
        const savedFilename = this.store.saveAsset(targetFilename, bytes);

        let updatedCard: CharacterCard | null = null;
        if (cardId) {
          const card = this.store.getCard(cardId);
          if (card) {
            const prevVisuals = isPlainObject(card.extensions?.agy_visuals)
              ? (card.extensions!.agy_visuals as Record<string, unknown>)
              : {};
            const prevSprites = isPlainObject(prevVisuals.sprites)
              ? ({ ...(prevVisuals.sprites as Record<string, string>) })
              : {};
            const nextVisuals: Record<string, unknown> = {
              ...prevVisuals,
              sprites: prevSprites,
            };
            if (kind === 'sprite') {
              prevSprites[emotion] = savedFilename;
            } else {
              nextVisuals.backgroundFile = savedFilename;
            }
            updatedCard = this.saveCard({
              ...card,
              extensions: {
                ...(card.extensions || {}),
                agy_visuals: nextVisuals,
              },
            });
          }
        }
        return { filename: savedFilename, card: updatedCard };
      }

      case 'connection.listModels': {
        const connId = typeof payload.connectionId === 'string' ? payload.connectionId : '';
        const found = connId ? this.store.getConnectionWithSecret(connId) : null;
        const driver = (typeof payload.driver === 'string'
          ? payload.driver
          : found?.profile.driver || 'openai-compatible') as LLMDriverKind;
        const baseUrl = (
          typeof payload.baseUrl === 'string' && payload.baseUrl.trim()
            ? payload.baseUrl.trim()
            : found?.profile.baseUrl || ''
        ).replace(/\/+$/, '');
        const apiKey =
          typeof payload.apiKey === 'string' && payload.apiKey.trim()
            ? payload.apiKey.trim()
            : found?.apiKey || '';

        if (driver === 'agy-host-bridge' || driver === 'agy-python-sdk') {
          return { models: ['Antigravity Active Model'], source: 'builtin' };
        }
        if (!baseUrl) {
          throw new Error('缺少 Base URL，无法拉取模型列表');
        }

        if (driver === 'gemini-api') {
          if (!apiKey) throw new Error('Gemini API 需要先填写 API Key');
          const res = await fetch(`${baseUrl}/models?key=${encodeURIComponent(apiKey)}`, {
            signal: AbortSignal.timeout(12_000),
          });
          if (!res.ok) {
            const errTxt = await res.text().catch(() => '');
            throw new Error(`Gemini 模型列表拉取失败 (HTTP ${res.status}): ${errTxt.slice(0, 200)}`);
          }
          const data = (await res.json()) as { models?: Array<{ name?: string }> };
          const models = (data.models || [])
            .map((m) => (typeof m.name === 'string' ? m.name.replace(/^models\//, '') : ''))
            .filter(Boolean);
          return { models, source: 'remote' };
        }

        if (driver === 'anthropic') {
          if (!apiKey) throw new Error('Anthropic API 需要先填写 API Key');
          const modelsUrl = baseUrl.endsWith('/v1') ? `${baseUrl}/models` : `${baseUrl}/v1/models`;
          try {
            const res = await fetch(modelsUrl, {
              headers: {
                'x-api-key': apiKey,
                'anthropic-version': '2023-06-01',
                ...(found?.profile.customHeaders || {}),
              },
              signal: AbortSignal.timeout(12_000),
            });
            if (res.ok) {
              const data = (await res.json()) as { data?: Array<{ id?: string }> };
              const models = (data.data || [])
                .map((m) => (typeof m.id === 'string' ? m.id : ''))
                .filter(Boolean);
              if (models.length > 0) return { models, source: 'remote' };
            }
          } catch {
            // Fall through to well-known Anthropic models
          }
          return {
            models: [
              'claude-sonnet-4-20250514',
              'claude-3-7-sonnet-latest',
              'claude-3-5-sonnet-20241022',
              'claude-3-5-haiku-latest',
            ],
            source: 'fallback',
          };
        }

        // OpenAI-compatible
        const rootBase = baseUrl.endsWith('/chat/completions')
          ? baseUrl.slice(0, -'/chat/completions'.length)
          : baseUrl;
        const modelsUrl = `${rootBase}/models`;
        const headers: Record<string, string> = {
          ...(found?.profile.customHeaders || {}),
        };
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        const res = await fetch(modelsUrl, {
          headers,
          signal: AbortSignal.timeout(12_000),
        });
        if (!res.ok) {
          const errTxt = await res.text().catch(() => '');
          throw new Error(`模型列表拉取失败 (HTTP ${res.status}): ${errTxt.slice(0, 200)}`);
        }
        const json = (await res.json()) as {
          data?: Array<{ id?: string }>;
          models?: Array<{ id?: string; name?: string }>;
        };
        const rawList = Array.isArray(json.data)
          ? json.data.map((m) => m?.id)
          : Array.isArray(json.models)
            ? json.models.map((m) => m?.id || m?.name)
            : [];
        const models = rawList.filter((x): x is string => typeof x === 'string' && x.length > 0);
        return { models, source: 'remote' };
      }

      case 'chat.updateAuthorNote': {
        const chat = this.store.getChat(String(payload.chatId || ''));
        if (!chat) throw new Error('Chat not found');
        return this.store.saveChat({
          ...chat,
          authorNoteOverride: payload.authorNoteOverride as ChatSession['authorNoteOverride'],
        });
      }

      case 'chat.updateMemorySummary': {
        const chat = this.store.getChat(String(payload.chatId || ''));
        if (!chat) throw new Error('Chat not found');
        const nodeId = String(payload.nodeId || '');
        const node = chat.nodes[nodeId];
        if (!node) throw new Error('Node not found');
        const nextSummary =
          typeof payload.summary === 'string' && payload.summary.trim()
            ? payload.summary.trim()
            : undefined;
        return this.store.saveChat({
          ...chat,
          nodes: {
            ...chat.nodes,
            [nodeId]: {
              ...node,
              memorySummary: nextSummary,
              updatedAt: Date.now(),
            },
          },
        });
      }

      case 'chat.delete': {
        this.store.deleteChat(String(payload.chatId || ''));
        return { ok: true };
      }

      case 'chat.importJsonl': {
        const chat = importSillyTavernJsonl(
          String(payload.jsonl || ''),
          String(payload.cardId || ''),
          String(payload.personaId || 'persona-default'),
          typeof payload.title === 'string' ? payload.title : undefined,
        );
        return this.store.saveChat(chat);
      }

      case 'chat.exportJsonl': {
        const chat = this.store.getChat(String(payload.chatId || ''));
        if (!chat) throw new Error('Chat not found');
        const card = this.store.getCard(chat.characterId);
        const persona = resolveEffectivePersona(
          this.store.listPersonas(),
          chat.personaId,
          card || undefined,
        );
        return {
          filename: `${card?.name || 'chat'}.jsonl`,
          jsonl: exportSillyTavernJsonl(chat, card?.name || 'Character', persona.name),
        };
      }

      case 'prompt.preview': {
        const built = this.buildPromptForChat({
          chatId: String(payload.chatId || ''),
          pendingUserMessage:
            typeof payload.draftUserMessage === 'string' && payload.draftUserMessage.trim()
              ? payload.draftUserMessage
              : undefined,
          dryRun: true,
        });
        return built.preview;
      }

      case 'chat.resetAgySync': {
        const chat = this.store.getChat(String(payload.chatId || ''));
        if (!chat) throw new Error('Chat not found');
        return this.store.saveChat({
          ...chat,
          agyBridgeState: undefined,
        });
      }

      case 'agyBridge.prepare': {
        const chatId = String(payload.chatId || '');
        const userMessage =
          typeof payload.userMessage === 'string' ? payload.userMessage : undefined;
        const regenerateNodeId =
          typeof payload.regenerateNodeId === 'string' ? payload.regenerateNodeId : undefined;
        const settings = this.store.getSettings();
        const connId =
          typeof payload.connectionId === 'string'
            ? payload.connectionId
            : settings.activeConnectionId;
        const connProfile = this.store.getConnectionWithSecret(connId)?.profile;
        const bridgeMode: AgyBridgeMode =
          connProfile?.agyBridgeMode === 'director-hook'
            ? 'director-hook'
            : connProfile?.agyBridgeMode === 'new'
              ? 'new'
              : 'reuse';

        const chatBefore = this.store.getChat(chatId);
        if (!chatBefore) throw new Error(`Chat ${chatId} not found`);
        const prevLeafId = getActiveLeafNode(chatBefore)?.id;
        const prevState = chatBefore.agyBridgeState;

        const built = this.buildPromptForChat({
          chatId,
          pendingUserMessage: userMessage,
          regenerateNodeId,
        });

        const turnToken = randomBytes(6).toString('hex');
        const triggeredLoreIds = built.preview.triggeredLore.map(
          (t) => `${t.lorebookId}:${t.entryId}`,
        );

        const latestConv =
          bridgeMode === 'reuse'
            ? detectLatestInteractiveAgyConversation(this.store.dataDir)
            : null;
        const switchedHostConv = Boolean(
          latestConv &&
            prevState?.hostConversationId &&
            latestConv.conversationId !== prevState.hostConversationId,
        );

        const canIncremental =
          bridgeMode === 'reuse' &&
          !regenerateNodeId &&
          !switchedHostConv &&
          Boolean(prevState?.syncedLeafNodeId) &&
          prevState?.syncedLeafNodeId === prevLeafId &&
          typeof userMessage === 'string';

        const oracleState = settings.catgodOracle || getDefaultCatGodOracleState();
        const catgodActive = isCatGodPreset(built.preset);

        const deliveryMode: 'stream' | 'tool' =
          connProfile?.agyDirectorDelivery === 'tool' ? 'tool' : 'stream';
        let promptText = '';
        if (bridgeMode === 'director-hook') {
          const outboundMsgs = catgodActive
            ? compileCatGodTextFallback(built.preview.messages, built.preset, oracleState)
            : built.preview.messages;
          const systemChunks = formatDirectorSystemChunks(outboundMsgs, {
            finalPrefill: built.preview.finalPrefill,
          });
          stageDirectorTurn(this.store.dataDir, {
            turnToken,
            chatId: built.chat.id,
            charName: built.card.name,
            userName: built.persona.name,
            systemChunks,
            deliveryMode,
          });
          promptText = `[AT-DIRECTOR:${turnToken}] 推进本轮剧情（角色：${built.card.name}）`;
        } else if (canIncremental) {
          const prevLoreSet = new Set(prevState?.syncedLoreIds || []);
          const allBooks = this.getEffectiveLorebooks(built.card, settings);
          const newLoreContents: string[] = [];
          let incChatVars = { ...built.preview.mutatedVariables };
          let incGlobalVars = { ...built.preview.mutatedGlobalVariables };
          let incStructuredVars = extractStructuredState(
            incChatVars,
            built.preview.mutatedStructuredVariables,
          );

          for (const tr of built.preview.triggeredLore) {
            const uid = `${tr.lorebookId}:${tr.entryId}`;
            if (prevLoreSet.has(uid)) continue;
            const book = allBooks.find((b) => b.id === tr.lorebookId);
            const entry = book?.entries.find((e) => e.id === tr.entryId);
            if (entry) {
              const macroRes = expandMacros(entry.content, {
                charName: built.card.name,
                userName: built.persona.name,
                personaDescription: built.persona.description,
                charDescription: built.card.description,
                charPersonality: built.card.personality,
                scenario: built.card.scenario,
                chatVariables: incChatVars,
                globalVariables: incGlobalVars,
              });
              let expanded = macroRes.text;
              incChatVars = macroRes.chatVariables;
              incGlobalVars = macroRes.globalVariables;
              if (expanded.includes('<%')) {
                const ejsRes = evaluateEjsTemplate(expanded, {
                  charName: built.card.name,
                  userName: built.persona.name,
                  personaDescription: built.persona.description,
                  charDescription: built.card.description,
                  charPersonality: built.card.personality,
                  scenario: built.card.scenario,
                  chatVariables: incChatVars,
                  globalVariables: incGlobalVars,
                  structuredVariables: incStructuredVars,
                  lorebooks: allBooks,
                });
                expanded = ejsRes.text;
                incChatVars = ejsRes.chatVariables;
                incGlobalVars = ejsRes.globalVariables;
                incStructuredVars = ejsRes.structuredVariables;
              }
              if (expanded.trim()) {
                newLoreContents.push(`[${tr.entryTitle}]\n${expanded}`);
              }
            }
          }

          const depthReminders = built.preview.messages
            .filter(
              (m) =>
                m.source &&
                (m.source.startsWith("Author's Note @D") ||
                  m.source.startsWith('Card Depth Prompt @D') ||
                  m.source.startsWith('Persona @D')),
            )
            .map((m) => m.content);

          if (catgodActive) {
            depthReminders.push(buildCatGodIncrementalReminder(built.preset, oracleState));
          }

          const phiMsg = built.preview.messages.find(
            (m) => m.source === 'Post-History Instructions',
          );
          const effectiveUserText =
            (built.userMessageNodeId && built.chat.nodes[built.userMessageNodeId]?.content) ||
            userMessage ||
            '';

          promptText = formatAgyHostBridgeIncrementalPrompt({
            turnToken,
            charName: built.card.name,
            userName: built.persona.name,
            userMessage: effectiveUserText,
            newLoreContents,
            depthReminders,
            postHistoryInstructions: phiMsg?.content,
            variables: built.preview.mutatedVariables,
          });
        } else {
          const resyncNotice =
            bridgeMode === 'reuse' && Boolean(prevState?.syncedLeafNodeId);
          const outboundMsgs = catgodActive
            ? compileCatGodTextFallback(built.preview.messages, built.preset, oracleState)
            : built.preview.messages;
          promptText = formatAgyHostBridgePrompt(outboundMsgs, {
            turnToken,
            resyncNotice,
          });
        }

        this.pruneRuntimeCaches();
        const savedWithPending = this.store.saveChat({
          ...built.chat,
          agyBridgeState: {
            hostConversationId: prevState?.hostConversationId || '',
            syncedLeafNodeId: prevState?.syncedLeafNodeId || '',
            syncedLoreIds: prevState?.syncedLoreIds || [],
            pendingTurn: {
              turnToken,
              userNodeId: built.parentIdForReply || '',
              bridgeMode,
              preferredConversationId: prevState?.hostConversationId || undefined,
              triggeredLoreIds,
              isIncremental: canIncremental,
              createdAt: Date.now(),
            },
          },
        });

        this.pendingBridgePreps.set(turnToken, {
          chatId: savedWithPending.id,
          connectionId: connId,
          bridgeMode,
          triggeredLoreIds,
          isIncremental: canIncremental,
          parentIdForReply: built.parentIdForReply,
          preview: built.preview,
          createdAt: Date.now(),
        });

        return {
          promptText,
          turnToken,
          bridgeMode,
          deliveryMode,
          isIncremental: canIncremental,
          triggeredLoreIds,
          preferredConversationId: prevState?.hostConversationId || '',
          chatId: savedWithPending.id,
          parentIdForReply: built.parentIdForReply,
          userMessageNodeId: built.userMessageNodeId,
          chat: savedWithPending,
          preview: built.preview,
        };
      }

      case 'agyBridge.poll': {
        const rawTurnToken = typeof payload.turnToken === 'string' ? payload.turnToken : '';
        const recapture = Boolean(payload.recapture);
        const cachedFin = rawTurnToken ? this.finalizedBridgeTurns.get(rawTurnToken) : undefined;
        const conversationId =
          typeof payload.conversationId === 'string' ? payload.conversationId : '';
        const rawPreferredConvId =
          typeof payload.preferredConversationId === 'string'
            ? payload.preferredConversationId
            : '';

        if (cachedFin && !recapture) {
          return {
            status: 'done',
            content:
              cachedFin.chat.nodes[cachedFin.nodeId]?.content || '',
            reasoning:
              cachedFin.chat.nodes[cachedFin.nodeId]?.reasoning || '',
            conversationId:
              cachedFin.chat.agyBridgeState?.hostConversationId || conversationId,
            chat: cachedFin.chat,
            nodeId: cachedFin.nodeId,
            settings: cachedFin.settings,
          };
        }

        const chatIdHint = String(
          payload.chatId || (rawTurnToken && this.pendingBridgePreps.get(rawTurnToken)?.chatId) || '',
        );
        const cachedPrep = rawTurnToken ? this.pendingBridgePreps.get(rawTurnToken) : undefined;
        const recCtx =
          (recapture || (!cachedPrep && !payload.preview)) && chatIdHint
            ? this.prepareRecaptureContext(
                chatIdHint,
                rawTurnToken || undefined,
                conversationId || rawPreferredConvId || undefined,
              )
            : null;

        const effectiveTurnToken = rawTurnToken || recCtx?.turnToken || '';
        const effectivePreferredConvId =
          rawPreferredConvId || recCtx?.preferredConversationId || '';
        const payloadBridgeMode =
          payload.bridgeMode === 'director-hook' ||
          payload.bridgeMode === 'new' ||
          payload.bridgeMode === 'reuse'
            ? payload.bridgeMode
            : undefined;
        const effectiveBridgeMode: AgyBridgeMode | undefined =
          payloadBridgeMode || cachedPrep?.bridgeMode || recCtx?.bridgeMode;

        const snap = readAgyTurnSnapshot({
          bridgeMode: effectiveBridgeMode,
          conversationId: conversationId || undefined,
          preferredConversationId: effectivePreferredConvId || undefined,
          turnToken: effectiveTurnToken || undefined,
          fallbackUserMessage: recCtx?.fallbackUserMessage,
          dataDirHint: this.store.dataDir,
        });

        if (snap.status !== 'done') {
          return snap;
        }

        const finalToken = effectiveTurnToken || snap.turnToken || '';
        const chatId = String(payload.chatId || cachedPrep?.chatId || recCtx?.built.chat.id || '');
        const chat = this.store.getChat(chatId);
        const card = chat ? this.store.getCard(chat.characterId) : null;
        if (!chat || !card) {
          throw new Error('Chat or character card not found for agyBridge.poll');
        }

        const settings = this.store.getSettings();
        const personas = this.store.listPersonas();
        const persona = resolveEffectivePersona(
          personas,
          chat.personaId || settings.activePersonaId,
          card,
        );
        const activePreset =
          this.store.getPreset(settings.activePresetId) || this.store.listPresets()[0];
        const scripts = this.getEffectiveScripts(card, activePreset);
        const connFound = this.store.getConnectionWithSecret(
          cachedPrep?.connectionId || settings.activeConnectionId,
        );
        const triggeredLoreIds =
          cachedPrep?.triggeredLoreIds ||
          (Array.isArray(payload.triggeredLoreIds)
            ? payload.triggeredLoreIds.filter((x): x is string => typeof x === 'string')
            : recCtx?.triggeredLoreIds || []);
        const isIncremental = Boolean(
          cachedPrep
            ? cachedPrep.isIncremental
            : payload.isIncremental !== undefined
              ? payload.isIncremental
              : recCtx?.isIncremental,
        );
        const parentIdForReply =
          cachedPrep !== undefined
            ? cachedPrep.parentIdForReply
            : typeof payload.parentIdForReply === 'string'
              ? payload.parentIdForReply
              : recCtx?.leaf.id ?? null;
        const preview =
          cachedPrep?.preview ||
          (payload.preview as PromptPreviewResult | undefined) ||
          recCtx?.built.preview;
        if (!preview) {
          throw new Error('Missing preview context for agyBridge.poll finalization');
        }

        const finalized = this.finalizeAssistantReply({
          chatId,
          parentId: parentIdForReply,
          rawContent: snap.content,
          reasoning: snap.reasoning,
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
            agyBridgeMode: effectiveBridgeMode || 'director-hook',
            updatedAt: Date.now(),
          },
          agyBridgeUpdate:
            effectiveBridgeMode !== 'director-hook' && snap.conversationId
              ? {
                  hostConversationId: snap.conversationId,
                  syncedLoreIds: triggeredLoreIds,
                  mergeWithPreviousLore: isIncremental,
                }
              : undefined,
        });

        if (effectiveBridgeMode === 'director-hook' && finalToken) {
          markDirectorTurnDone(this.store.dataDir, finalToken);
        }

        if (finalToken) {
          this.pendingBridgePreps.delete(finalToken);
          this.finalizedBridgeTurns.set(finalToken, finalized);
        }

        return {
          status: 'done',
          content: snap.content,
          reasoning: snap.reasoning,
          conversationId: snap.conversationId,
          chat: finalized.chat,
          nodeId: finalized.nodeId,
          settings: finalized.settings,
        };
      }

      case 'chat.generateStart': {
        this.pruneRuntimeCaches();
        const chatId = String(payload.chatId || '');
        const userMessage =
          typeof payload.userMessage === 'string' ? payload.userMessage : undefined;
        const regenerateNodeId =
          typeof payload.regenerateNodeId === 'string'
            ? payload.regenerateNodeId
            : undefined;
        const settings = this.store.getSettings();
        const connId =
          typeof payload.connectionId === 'string'
            ? payload.connectionId
            : settings.activeConnectionId;

        const connFound = this.store.getConnectionWithSecret(connId);
        if (!connFound) {
          throw new Error(`Connection profile ${connId} not found`);
        }
        if (connFound.profile.driver === 'agy-host-bridge') {
          throw new Error('AGY Host Bridge must use agyBridge.prepare + agyBridge.poll');
        }

        const built = this.buildPromptForChat({
          chatId,
          pendingUserMessage: userMessage,
          regenerateNodeId,
        });
        const prepared = this.prepareExternalStreamRequest({
          built,
          profile: connFound.profile,
          settings,
        });

        // Abort any earlier running job on the same chat
        for (const existing of this.rpcJobs.values()) {
          if (existing.chatId === chatId && existing.status === 'running') {
            existing.controller.abort();
          }
        }

        const jobId = `job-${randomBytes(6).toString('hex')}`;
        const job: RpcGenerationJob = {
          jobId,
          chatId: built.chat.id,
          status: 'running',
          content: '',
          reasoning: '',
          controller: new AbortController(),
          createdAt: Date.now(),
        };
        this.rpcJobs.set(jobId, job);

        void (async () => {
          try {
            const out = await streamWithDriver({
              profile: connFound.profile,
              apiKey: connFound.apiKey,
              messages: prepared.messages,
              richMessages: prepared.richMessages,
              tools: prepared.tools,
              toolChoice: prepared.toolChoice,
              toolUnpacker: prepared.toolUnpacker,
              params: built.preset.params,
              signal: job.controller.signal,
              callbacks: {
                onDelta: (text) => {
                  job.content += text;
                },
                onThinking: (text) => {
                  job.reasoning += text;
                },
              },
            });

            if (out.content.trim().length > 0) {
              const finalized = this.finalizeAssistantReply({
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
              job.content = out.content;
              job.reasoning = out.reasoning;
              job.chat = finalized.chat;
              job.nodeId = finalized.nodeId;
              job.settings = finalized.settings;
              job.status = 'done';
            } else {
              job.error = job.controller.signal.aborted
                ? '已停止生成'
                : '模型返回了空响应';
              job.status = 'error';
            }
          } catch (err) {
            job.error = err instanceof Error ? err.message : String(err);
            job.status = 'error';
          }
        })();

        return {
          jobId,
          chat: built.chat,
          userMessageNodeId: built.userMessageNodeId,
          preview: built.preview,
        };
      }

      case 'chat.generatePoll': {
        const jobId = String(payload.jobId || '');
        const job = this.rpcJobs.get(jobId);
        if (!job) {
          throw new Error(`Generation job ${jobId} not found`);
        }
        return {
          status: job.status,
          content: job.content,
          reasoning: job.reasoning,
          chat: job.chat,
          nodeId: job.nodeId,
          settings: job.settings,
          error: job.error,
        };
      }

      case 'chat.abortJob': {
        const jobId = typeof payload.jobId === 'string' ? payload.jobId : '';
        const chatId = typeof payload.chatId === 'string' ? payload.chatId : '';
        let aborted = false;
        if (jobId && this.rpcJobs.has(jobId)) {
          const j = this.rpcJobs.get(jobId)!;
          j.controller.abort();
          aborted = true;
        } else if (chatId) {
          for (const j of this.rpcJobs.values()) {
            if (j.chatId === chatId && j.status === 'running') {
              j.controller.abort();
              aborted = true;
            }
          }
        }
        return { aborted };
      }

      case 'asset.getDataUrl': {
        const filename = String(payload.filename || '');
        if (!filename) return { dataUrl: null };
        const bytes = this.store.readAsset(filename);
        if (!bytes) return { dataUrl: null };
        const lower = filename.toLowerCase();
        const mime = lower.endsWith('.webp')
          ? 'image/webp'
          : lower.endsWith('.jpg') || lower.endsWith('.jpeg')
            ? 'image/jpeg'
            : lower.endsWith('.svg')
              ? 'image/svg+xml'
              : 'image/png';
        return {
          dataUrl: `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`,
        };
      }

      case 'card.exportToDisk': {
        const cardId = String(payload.cardId || '');
        const format = payload.format === 'json' ? 'json' : 'png';
        const card = this.store.getCard(cardId);
        if (!card) throw new Error(`Card ${cardId} not found`);

        const preferredDownloads = existsSync('D:\\Downloads')
          ? 'D:\\Downloads'
          : join(homedir(), 'Downloads');
        const exportDir = join(preferredDownloads, 'AgyTavern导出的角色卡');
        mkdirSync(exportDir, { recursive: true });

        const safeTitle =
          (card.name || 'character').replace(/[\\/:*?"<>|]/g, '_').trim() || 'character';

        if (format === 'json') {
          const { v3 } = exportCardToV2AndV3(card);
          const filename = `${safeTitle}.v3.json`;
          const filePath = resolve(join(exportDir, filename));
          writeFileSync(filePath, JSON.stringify(v3, null, 2), 'utf-8');
          return { filePath, dirPath: exportDir, filename };
        }

        const { filename, bytes } = this.exportCardPng(cardId);
        const filePath = resolve(join(exportDir, filename));
        writeFileSync(filePath, bytes);
        return { filePath, dirPath: exportDir, filename };
      }

      case 'card.revealFile': {
        const filePath = String(payload.filePath || '').trim();
        if (!filePath || !existsSync(filePath)) {
          throw new Error('目标导出文件不存在');
        }
        if (process.platform === 'win32') {
          const child = spawn('explorer.exe', [`/select,${resolve(filePath)}`], {
            detached: true,
            stdio: 'ignore',
          });
          child.unref();
        }
        return { ok: true };
      }

      case 'forge.aiAssist': {
        const kind =
          payload.kind === 'wish-ui' || payload.kind === 'wish-reforge'
            ? payload.kind
            : 'wish-card';
        const wishPrompt = String(payload.prompt || '').trim();
        if (!wishPrompt) throw new Error('请先输入你的许愿描述或改造要求');

        const master = getWorkshopMaster(
          typeof payload.masterId === 'string' ? payload.masterId : 'reina',
        );
        const branchMode =
          payload.templateId === 'narrative-v3' ||
          payload.templateId === 'mvu-core' ||
          payload.templateId === 'world-sim-ensemble'
            ? payload.templateId
            : 'mvu-rpg-hud';
        const uiThemeId = (typeof payload.uiThemeId === 'string'
          ? payload.uiThemeId
          : 'cyber-glitch') as UiForgeThemeId;

        const settings = this.store.getSettings();
        const requestedConnId =
          typeof payload.connectionId === 'string' && payload.connectionId
            ? payload.connectionId
            : settings.activeConnectionId;
        const connFound = this.store.getConnectionWithSecret(requestedConnId);

        if (!connFound || connFound.profile.driver === 'agy-host-bridge') {
          return {
            mode: 'host-bridge-required',
            masterName: master.name,
            message:
              '当前激活端点为「Antigravity 原生模型桥接」——可直接点击旁边的「💬 唤起工坊主理人共创」或切换至已配置 API Key / 本地 Ollama 端点直连生成。',
          };
        }

        const systemInstruction =
          kind === 'wish-ui'
            ? `${master.personaPrompt}\n请根据用户许愿，设计一个用于角色卡正则渲染的完整 <tavern-card>...</tavern-card> HTML+CSS+JS 前端面板。\n铁律：\n1. 根标签必须是 <tavern-card> ... </tavern-card>，支持 body.light-theme 亮暗色自适应。\n2. 通过 window.TavernHelper.getVariables({ type: 'chat' }).stat_data 读取变量并监听 window.addEventListener('message', ev => { if (ev.data?.source === 'agy-tavern-host' && ev.data?.type === 'vars') ... }) 实时重绘。\n3. 快捷交互按钮必须同时兼容 window.TavernBridge?.sendReply(txt) 与原版酒馆助手 window.TavernHelper?.triggerSlash('/send ' + txt + ' | /trigger')。\n4. 只输出纯净的 <tavern-card>...</tavern-card> 代码，不要包裹 markdown 代码块。`
            : `${master.personaPrompt}\n请根据用户的许愿脑洞，输出严格合法的 JSON 对象（禁止包裹 markdown 代码块，直接以 { 开头以 } 结尾），结构匹配 WorkshopCardDraft：\n{\n  "masterComment": "用你的人设口吻吐槽/点评两句设计亮点",\n  "name": "角色名",\n  "templateId": "${branchMode}",\n  "uiThemeId": "${uiThemeId}",\n  "hudEnabled": ${branchMode === 'mvu-rpg-hud' || branchMode === 'world-sim-ensemble'},\n  "tags": ["标签1", "标签2"],\n  "description": "高密度骨相、反差细节与行为锚点（350~650字）",\n  "personality": "精炼性格特质",\n  "scenario": "开局具体场景与矛盾",\n  "firstMes": "黄金三段式主开场白（严禁代写{{user}}言行）",\n  "alternateGreetings": ["差异化世界线分支开场白 #1", "差异化分支开场白 #2"],\n  "mesExample": "<START>\\n{{user}}: ...\\n{{char}}: ...",\n  "depthPrompt": "@D1 贴底防抢话与文风纪律",\n  "mvuInit": { "stat_data": { ... } },\n  "loreEntries": [{ "title": "条目名", "keys": ["关键词"], "constant": false, "position": "after_char", "content": "世界书或 EJS 动态内容" }]\n}`;

        const currentCardJson = isPlainObject(payload.currentCard)
          ? `\n\n[参考原卡摘要]\n${JSON.stringify(
              {
                name: payload.currentCard.name,
                description: payload.currentCard.description,
                personality: payload.currentCard.personality,
                firstMes: payload.currentCard.firstMes,
                initVariables: payload.currentCard.initVariables,
              },
              null,
              2,
            ).slice(0, 3500)}`
          : '';

        const activePreset =
          this.store.getPreset(settings.activePresetId) || createDefaultPreset();
        const out = await streamWithDriver({
          profile: connFound.profile,
          apiKey: connFound.apiKey,
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: `${wishPrompt}${currentCardJson}` },
          ],
          params: {
            ...activePreset.params,
            maxResponseTokens: Math.max(2400, activePreset.params.maxResponseTokens),
          },
          signal: AbortSignal.timeout(60_000),
          callbacks: { onDelta: () => {}, onThinking: () => {} },
        });

        const rawText = out.content.trim();
        if (kind === 'wish-ui') {
          const cardMatch = /<tavern-card>[\s\S]*<\/tavern-card>/i.exec(rawText);
          const htmlCode =
            cardMatch?.[0] ||
            buildUiForgeHtml({ themeId: uiThemeId, title: '定制状态面板' });
          return {
            mode: 'ok',
            masterName: master.shortName,
            html: htmlCode,
          };
        }

        const strippedFence = rawText
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();
        const firstBrace = strippedFence.indexOf('{');
        const lastBrace = strippedFence.lastIndexOf('}');
        if (firstBrace < 0 || lastBrace <= firstBrace) {
          throw new Error('模型未返回有效 JSON 蓝图，请重试或换个描述');
        }
        const parsedDraft = JSON.parse(strippedFence.slice(firstBrace, lastBrace + 1)) as Record<
          string,
          unknown
        >;
        return {
          mode: 'ok',
          masterName: master.shortName,
          masterComment:
            typeof parsedDraft.masterComment === 'string' ? parsedDraft.masterComment : '',
          draft: {
            ...parsedDraft,
            masterId: master.id,
            templateId: parsedDraft.templateId || branchMode,
            uiThemeId: parsedDraft.uiThemeId || uiThemeId,
          },
        };
      }

      case 'forge.smokeTest': {
        const rawCard = isPlainObject(payload.card)
          ? (payload.card as unknown as CharacterCard)
          : null;
        if (!rawCard) throw new Error('Missing card payload for smoke test');

        const card = normalizeCharacterCard(
          {
            ...rawCard,
            data: {
              name: rawCard.name,
              description: rawCard.description,
              personality: rawCard.personality,
              scenario: rawCard.scenario,
              first_mes: rawCard.firstMes,
              alternate_greetings: rawCard.alternateGreetings,
              mes_example: rawCard.mesExample,
              creator_notes: rawCard.creatorNotes,
              system_prompt: rawCard.systemPrompt,
              post_history_instructions: rawCard.postHistoryInstructions,
              tags: rawCard.tags,
              creator: rawCard.creator,
              character_version: rawCard.characterVersion,
              extensions: {
                ...(rawCard.extensions || {}),
                depth_prompt: rawCard.depthPrompt,
                regex_scripts: rawCard.regexScripts,
                ...(rawCard.initVariables ? { mvu_init: rawCard.initVariables } : {}),
              },
              character_book: rawCard.characterBook,
            },
          },
          { id: rawCard.id || 'smoke-card' },
        );
        card.initVariables = rawCard.initVariables;

        const settings = this.store.getSettings();
        const persona = resolveEffectivePersona(
          this.store.listPersonas(),
          settings.activePersonaId,
          card,
        );
        const preset = this.store.getPreset(settings.activePresetId) || createDefaultPreset();

        // Build temporary in-memory chat across 3 simulated user turns
        let tempChat = createChatFromCard(card, persona.id, persona.name, settings.globalVariables);
        const testPrompts = [
          '我打量着周围的环境，没有急着表态，只平静地问：“你刚才话里留了一半没说吧？”',
          '我把随身信物按在桌面上推过去半寸，观察你的反应。',
          '“行，既然条件摆开了，那接下来按我的节奏走。”',
        ];

        const rounds: Array<{
          round: number;
          userInput: string;
          assembledTokens: number;
          triggeredLoreCount: number;
          assistantReply: string;
          mvuPatchesApplied: number;
          hudRendered: boolean;
          historyStrippedCleanly: boolean;
          godmodWarning: boolean;
          liveLlm: boolean;
        }> = [];

        const runLive = Boolean(payload.liveLlm);
        const connFound = runLive
          ? this.store.getConnectionWithSecret(
              typeof payload.connectionId === 'string'
                ? payload.connectionId
                : settings.activeConnectionId,
            )
          : null;
        const canRunLive = Boolean(connFound && connFound.profile.driver !== 'agy-host-bridge');

        for (let i = 0; i < 3; i++) {
          const userInput = testPrompts[i];
          const leafBefore = getActiveLeafNode(tempChat);
          const userAppended = appendMessage(tempChat, leafBefore?.id || null, {
            role: 'user',
            name: persona.name,
            content: userInput,
          });
          tempChat = userAppended.session;

          const books = [
            ...(card.characterBook ? [card.characterBook] : []),
            ...this.store
              .listLorebooks()
              .filter(
                (b) =>
                  card.boundLorebookIds.includes(b.id) ||
                  settings.globalLorebookIds.includes(b.id),
              ),
          ];
          const scripts = this.getEffectiveScripts(card, preset);

          const branchNodes = getActiveBranch(tempChat).map((t) => t.node);
          const curLeaf = branchNodes[branchNodes.length - 1];
          const curFlat = curLeaf ? { ...curLeaf.variablesSnapshot } : {};
          const curStruct = extractStructuredState(curFlat, curLeaf?.structuredVariables);

          const preview = assemblePrompt({
            card,
            persona,
            preset,
            lorebooks: books,
            history: branchNodes,
            regexScripts: scripts,
            chatVariables: curFlat,
            structuredVariables: curStruct,
            globalVariables: settings.globalVariables,
          });

          // Verify history regex stripping on previous assistant floors (if i >= 1)
          const historyHasUnstrippedHud =
            i >= 1 &&
            preview.messages.some(
              (m) =>
                m.role === 'assistant' &&
                /<(?:status-hud|world-hud|UpdateVariable)\b/i.test(m.content),
            );

          let rawReply = '';
          if (canRunLive && connFound) {
            const out = await streamWithDriver({
              profile: connFound.profile,
              apiKey: connFound.apiKey,
              messages: preview.messages,
              params: { ...preset.params, maxResponseTokens: 700 },
              signal: AbortSignal.timeout(45_000),
              callbacks: { onDelta: () => {}, onThinking: () => {} },
            });
            rawReply = out.content;
          } else {
            // Deterministic pipeline simulation reply testing MVU + EJS + Regex HUD
            const hasMvu = Boolean(
              card.initVariables && Object.keys(card.initVariables).length > 0,
            );
            const displayRx = card.regexScripts.find((r) => !r.disabled && r.markdownOnly);
            const sampleHudTag = displayRx?.findRegex.includes('world-hud')
              ? '<world-hud />'
              : displayRx
                ? '<status-hud />'
                : '';
            const statRoot = isPlainObject(card.initVariables?.stat_data)
              ? (card.initVariables!.stat_data as Record<string, unknown>)
              : {};
            const firstGroupKey = Object.keys(statRoot)[0];
            const firstGroupObj =
              firstGroupKey && isPlainObject(statRoot[firstGroupKey])
                ? (statRoot[firstGroupKey] as Record<string, unknown>)
                : null;
            const firstNumKey = firstGroupObj
              ? Object.keys(firstGroupObj).find((k) => typeof firstGroupObj[k] === 'number')
              : undefined;

            const simPatch =
              hasMvu && firstGroupKey && firstNumKey
                ? `\n<UpdateVariable>\n_.set('stat_data.${firstGroupKey}.${firstNumKey}', ${35 + i * 20});\n</UpdateVariable>`
                : '';
            rawReply = `【模拟陪练第 ${i + 1} 轮响应】${card.name}目光微动，并未替${persona.name}做任何决定，而是顺着话头抛出了新的线索钩子。${simPatch}${sampleHudTag ? `\n${sampleHudTag}` : ''}`;
          }

          const prevStruct = extractStructuredState(
            preview.mutatedVariables,
            preview.mutatedStructuredVariables,
          );
          const mvuApplied = applyMvuUpdatesFromText(rawReply, prevStruct);
          const nextStruct =
            mvuApplied.patches.length > 0 ? mvuApplied.nextState : prevStruct;
          const nextFlat = serializeStructuredToFlat(nextStruct, preview.mutatedVariables);

          const displayOut = applyRegexPipeline(mvuApplied.cleanedText || rawReply, {
            phase: 'display',
            depth: 0,
            scripts,
          });
          const hudRendered = /<tavern-card>/i.test(displayOut);
          const godmodWarning =
            /(?:^|\n)\s*\{\{user\}\}\s*[：:]/.test(rawReply) ||
            new RegExp(`${persona.name}(?:心里暗想|决定|不由得说道)`).test(rawReply);

          const botAppended = appendMessage(tempChat, userAppended.node.id, {
            role: 'assistant',
            name: card.name,
            content: mvuApplied.cleanedText || rawReply,
            variablesSnapshot: nextFlat,
            structuredVariables: nextStruct,
          });
          tempChat = botAppended.session;

          rounds.push({
            round: i + 1,
            userInput,
            assembledTokens: preview.totalTokens,
            triggeredLoreCount: preview.triggeredLore.length,
            assistantReply: rawReply,
            mvuPatchesApplied: mvuApplied.patches.length,
            hudRendered,
            historyStrippedCleanly: !historyHasUnstrippedHud,
            godmodWarning,
            liveLlm: canRunLive,
          });
        }

        const leafAfter = getActiveLeafNode(tempChat);
        const finalEjsCheck = dryRunCardLorebook(
          card,
          leafAfter?.structuredVariables,
          persona.name,
        );

        return {
          liveLlmUsed: canRunLive,
          rounds,
          finalStructuredVariables: leafAfter?.structuredVariables || {},
          ejsAfter3Rounds: finalEjsCheck.entries.filter((e) => e.hasEjs),
        };
      }

      default:
        throw new Error(`Unknown action: ${action}`);
    }
  }
}
