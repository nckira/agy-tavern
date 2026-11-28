import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isBuiltinConnectionId,
  type AppSettings,
  type CharacterCard,
  type ChatSession,
  type ConnectionProfile,
  type Lorebook,
  type PromptPreset,
  type RegexScript,
  type UserPersona,
} from '../../core/types.ts';
import { getDefaultCatGodOracleState } from '../../core/prompt/catgodCompiler.ts';
import {
  CARDMAKER_WORKSHOP_ID,
  buildCardMakerWorkshopBundle,
} from '../../core/cards/cardMakerWorkshop.ts';
import { createChatFromCard } from '../../core/chat/chatTree.ts';
import { buildDefaultConnections, buildStarterSeed } from './seedStarterData.ts';

export function resolveDefaultDataDir(): string {
  return join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-tavern');
}

function maskSecret(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export class TavernDataStore {
  public readonly dataDir: string;
  private readonly cardsDir: string;
  private readonly assetsDir: string;
  private readonly lorebooksDir: string;
  private readonly presetsDir: string;
  private readonly chatsDir: string;
  private readonly personasFile: string;
  private readonly regexFile: string;
  private readonly connectionsFile: string;
  private readonly settingsFile: string;
  private readonly secretsFile: string;

  constructor(dataDir?: string) {
    this.dataDir = resolve(dataDir || resolveDefaultDataDir());
    this.cardsDir = join(this.dataDir, 'cards');
    this.assetsDir = join(this.dataDir, 'assets');
    this.lorebooksDir = join(this.dataDir, 'lorebooks');
    this.presetsDir = join(this.dataDir, 'presets');
    this.chatsDir = join(this.dataDir, 'chats');
    this.personasFile = join(this.dataDir, 'personas.json');
    this.regexFile = join(this.dataDir, 'regex_scripts.json');
    this.connectionsFile = join(this.dataDir, 'connections.json');
    this.settingsFile = join(this.dataDir, 'settings.json');
    this.secretsFile = join(this.dataDir, 'secrets.json');

    this.ensureDirs();
    const wasFreshSeed = this.seedIfEmpty();
    this.ensureBuiltinHostConnection();
    this.ensureBuiltinWorkshopCard(wasFreshSeed);
  }

  private ensureBuiltinHostConnection(): void {
    const list = this.readJson<ConnectionProfile[]>(this.connectionsFile, []);
    if (!list.some((c) => c.id === 'conn-agy-host')) {
      const hostDef = buildDefaultConnections().find((c) => c.id === 'conn-agy-host');
      if (hostDef) {
        list.push(hostDef);
        this.writeJson(this.connectionsFile, list);
      }
    }
  }

  private resolveBundledMasterPng(masterId: 'reina' | 'lilith' | 'noelle' | 'siqi'): Uint8Array | null {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidates = [
      join(here, '..', '..', 'assets', 'masters', `${masterId}.png`),
      join(here, '..', '..', '..', 'plugin-template', 'assets', 'masters', `${masterId}.png`),
      join(process.cwd(), 'plugin-template', 'assets', 'masters', `${masterId}.png`),
      join(process.cwd(), 'assets', 'masters', `${masterId}.png`),
    ];
    for (const p of candidates) {
      if (existsSync(p)) {
        try {
          return new Uint8Array(readFileSync(p));
        } catch {
          // try next
        }
      }
    }
    return null;
  }

  private ensureBuiltinWorkshopCard(wasFreshSeed: boolean): void {
    const markerFile = join(this.dataDir, '.workshop_card_seeded_v2');
    if (existsSync(markerFile)) {
      return;
    }

    // Copy all 4 master portraits into runtime assets/ if available
    for (const mid of ['reina', 'lilith', 'noelle', 'siqi'] as const) {
      const png = this.resolveBundledMasterPng(mid);
      if (png) {
        this.saveAsset(`workshop-master-${mid}.png`, png);
      }
    }

    const existingWorkshop = this.getCard(CARDMAKER_WORKSHOP_ID);
    const reinaCover = this.resolveBundledMasterPng('reina') || undefined;
    const { card: workshopCard, avatarPng } = buildCardMakerWorkshopBundle(reinaCover);
    const irene = this.getCard('card-irene-astral');
    const updatedAt =
      existingWorkshop?.updatedAt ??
      (wasFreshSeed && irene ? irene.updatedAt - 10 : Date.now());

    this.saveCard(workshopCard, { updatedAt });
    this.saveAsset(workshopCard.avatarFile || `${workshopCard.id}.png`, avatarPng);

    const existingChats = this.listChats(CARDMAKER_WORKSHOP_ID);
    const persona = this.listPersonas()[0];
    if (existingChats.length === 0) {
      const starterChat = createChatFromCard(
        workshopCard,
        persona?.id || 'persona-default',
        persona?.name || '旅人',
        {},
      );
      this.saveChat(starterChat);
    } else if (
      existingChats.length === 1 &&
      Object.values(existingChats[0].nodes).every((n) => n.parentId === null)
    ) {
      // Refresh untouched workshop chat so all 4 master seats appear as root swipes
      const rebuilt = createChatFromCard(
        workshopCard,
        persona?.id || 'persona-default',
        persona?.name || '旅人',
        {},
      );
      this.saveChat({
        ...rebuilt,
        id: existingChats[0].id,
        createdAt: existingChats[0].createdAt,
      });
    }

    writeFileSync(markerFile, String(Date.now()), 'utf-8');
  }

  private ensureDirs(): void {
    for (const d of [
      this.dataDir,
      this.cardsDir,
      this.assetsDir,
      this.lorebooksDir,
      this.presetsDir,
      this.chatsDir,
    ]) {
      mkdirSync(d, { recursive: true });
    }
  }

  private readJson<T>(filePath: string, fallback: T): T {
    try {
      if (!existsSync(filePath)) return fallback;
      return JSON.parse(readFileSync(filePath, 'utf-8')) as T;
    } catch {
      return fallback;
    }
  }

  private writeJson(filePath: string, value: unknown, mode?: number): void {
    writeFileSync(filePath, JSON.stringify(value, null, 2), {
      encoding: 'utf-8',
      ...(mode ? { mode } : {}),
    });
  }

  private readSecrets(): Record<string, string> {
    return this.readJson<Record<string, string>>(this.secretsFile, {});
  }

  private writeSecrets(secrets: Record<string, string>): void {
    this.writeJson(this.secretsFile, secrets, 0o600);
  }

  private seedIfEmpty(): boolean {
    const existingCards = existsSync(this.cardsDir)
      ? readdirSync(this.cardsDir).filter((f) => f.endsWith('.json'))
      : [];
    if (existingCards.length > 0 && existsSync(this.settingsFile)) {
      return false;
    }

    const seed = buildStarterSeed();
    if (existingCards.length === 0) {
      this.saveCard(seed.card);
      this.saveAsset(seed.card.avatarFile || `${seed.card.id}.png`, seed.avatarPng);
    }
    if (!existsSync(this.personasFile)) {
      this.savePersonas([seed.persona]);
    }
    if (readdirSync(this.lorebooksDir).filter((f) => f.endsWith('.json')).length === 0) {
      this.saveLorebook(seed.lorebook);
    }
    if (readdirSync(this.presetsDir).filter((f) => f.endsWith('.json')).length === 0) {
      this.savePreset(seed.preset);
    }
    if (!existsSync(this.regexFile)) {
      this.saveGlobalRegexScripts(seed.regexScripts);
    }
    if (!existsSync(this.connectionsFile)) {
      this.writeJson(this.connectionsFile, seed.connections);
    }
    if (readdirSync(this.chatsDir).filter((f) => f.endsWith('.json')).length === 0) {
      this.saveChat(seed.chat);
    }
    if (!existsSync(this.settingsFile)) {
      this.saveSettings(seed.settings);
    }
    return true;
  }

  // --- Assets ---
  saveAsset(filename: string, bytes: Uint8Array): string {
    const safeName = filename.replace(/[^A-Za-z0-9._-]/g, '_');
    writeFileSync(join(this.assetsDir, safeName), bytes);
    return safeName;
  }

  readAsset(filename: string): Uint8Array | null {
    const safeName = filename.replace(/[^A-Za-z0-9._-]/g, '_');
    const p = join(this.assetsDir, safeName);
    if (!existsSync(p)) return null;
    return new Uint8Array(readFileSync(p));
  }

  // --- Cards ---
  listCards(): CharacterCard[] {
    return readdirSync(this.cardsDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => this.readJson<CharacterCard | null>(join(this.cardsDir, f), null))
      .filter((c): c is CharacterCard => Boolean(c))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  getCard(id: string): CharacterCard | null {
    const safeId = id.replace(/[^A-Za-z0-9._-]/g, '_');
    return this.readJson<CharacterCard | null>(join(this.cardsDir, `${safeId}.json`), null);
  }

  saveCard(card: CharacterCard, opts?: { updatedAt?: number }): CharacterCard {
    const safeId = card.id.replace(/[^A-Za-z0-9._-]/g, '_');
    const updated = { ...card, updatedAt: opts?.updatedAt ?? Date.now() };
    this.writeJson(join(this.cardsDir, `${safeId}.json`), updated);
    return updated;
  }

  deleteCard(id: string): void {
    const safeId = id.replace(/[^A-Za-z0-9._-]/g, '_');
    const p = join(this.cardsDir, `${safeId}.json`);
    if (existsSync(p)) rmSync(p);
  }

  // --- Personas ---
  listPersonas(): UserPersona[] {
    return this.readJson<UserPersona[]>(this.personasFile, []);
  }

  savePersonas(personas: UserPersona[]): UserPersona[] {
    this.writeJson(this.personasFile, personas);
    return personas;
  }

  // --- Lorebooks ---
  listLorebooks(): Lorebook[] {
    return readdirSync(this.lorebooksDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => this.readJson<Lorebook | null>(join(this.lorebooksDir, f), null))
      .filter((b): b is Lorebook => Boolean(b))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  getLorebook(id: string): Lorebook | null {
    const safeId = id.replace(/[^A-Za-z0-9._-]/g, '_');
    return this.readJson<Lorebook | null>(join(this.lorebooksDir, `${safeId}.json`), null);
  }

  saveLorebook(book: Lorebook): Lorebook {
    const safeId = book.id.replace(/[^A-Za-z0-9._-]/g, '_');
    const updated = { ...book, updatedAt: Date.now() };
    this.writeJson(join(this.lorebooksDir, `${safeId}.json`), updated);
    return updated;
  }

  deleteLorebook(id: string): void {
    const safeId = id.replace(/[^A-Za-z0-9._-]/g, '_');
    const p = join(this.lorebooksDir, `${safeId}.json`);
    if (existsSync(p)) rmSync(p);
  }

  // --- Presets ---
  listPresets(): PromptPreset[] {
    return readdirSync(this.presetsDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => this.readJson<PromptPreset | null>(join(this.presetsDir, f), null))
      .filter((p): p is PromptPreset => Boolean(p))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  getPreset(id: string): PromptPreset | null {
    const safeId = id.replace(/[^A-Za-z0-9._-]/g, '_');
    return this.readJson<PromptPreset | null>(join(this.presetsDir, `${safeId}.json`), null);
  }

  savePreset(preset: PromptPreset): PromptPreset {
    const safeId = preset.id.replace(/[^A-Za-z0-9._-]/g, '_');
    const updated = { ...preset, updatedAt: Date.now() };
    this.writeJson(join(this.presetsDir, `${safeId}.json`), updated);
    return updated;
  }

  deletePreset(id: string): void {
    const safeId = id.replace(/[^A-Za-z0-9._-]/g, '_');
    const p = join(this.presetsDir, `${safeId}.json`);
    if (existsSync(p)) rmSync(p);
  }

  // --- Regex Scripts ---
  listGlobalRegexScripts(): RegexScript[] {
    return this.readJson<RegexScript[]>(this.regexFile, []);
  }

  saveGlobalRegexScripts(scripts: RegexScript[]): RegexScript[] {
    this.writeJson(this.regexFile, scripts);
    return scripts;
  }

  // --- Connections (with separated secrets) ---
  listConnections(): ConnectionProfile[] {
    const raw = this.readJson<ConnectionProfile[]>(this.connectionsFile, []);
    const secrets = this.readSecrets();
    return raw.map((c) => {
      const key = secrets[c.id] || '';
      return {
        ...c,
        agyBridgeMode:
          c.driver === 'agy-host-bridge' ? (c.agyBridgeMode ?? 'reuse') : c.agyBridgeMode,
        agyDirectorDelivery:
          c.driver === 'agy-host-bridge'
            ? (c.agyDirectorDelivery ?? 'stream')
            : c.agyDirectorDelivery,
        hasApiKey: key.length > 0,
        apiKeyMasked: key ? maskSecret(key) : undefined,
      };
    });
  }

  getConnectionWithSecret(id: string): { profile: ConnectionProfile; apiKey: string } | null {
    const list = this.listConnections();
    const profile = list.find((c) => c.id === id);
    if (!profile) return null;
    const secrets = this.readSecrets();
    return { profile, apiKey: secrets[id] || '' };
  }

  upsertConnection(profile: ConnectionProfile, newApiKey?: string): ConnectionProfile[] {
    const list = this.readJson<ConnectionProfile[]>(this.connectionsFile, []);
    const clean: ConnectionProfile = {
      id: profile.id,
      name: profile.name,
      driver: profile.id === 'conn-agy-host' ? 'agy-host-bridge' : profile.driver,
      baseUrl: profile.baseUrl,
      model: profile.model,
      hasApiKey: profile.hasApiKey,
      agyBridgeMode: profile.agyBridgeMode,
      agyDirectorDelivery: profile.agyDirectorDelivery,
      customHeaders: profile.customHeaders,
      updatedAt: Date.now(),
    };
    const idx = list.findIndex((c) => c.id === clean.id);
    if (idx >= 0) list[idx] = clean;
    else list.push(clean);

    this.writeJson(this.connectionsFile, list);

    if (typeof newApiKey === 'string') {
      const secrets = this.readSecrets();
      if (newApiKey.trim() === '') {
        delete secrets[clean.id];
      } else {
        secrets[clean.id] = newApiKey.trim();
      }
      this.writeSecrets(secrets);
    }

    return this.listConnections();
  }

  deleteConnection(id: string): ConnectionProfile[] {
    if (isBuiltinConnectionId(id)) {
      throw new Error('内置预存端点不可删除');
    }
    const list = this.readJson<ConnectionProfile[]>(this.connectionsFile, []).filter(
      (c) => c.id !== id,
    );
    this.writeJson(this.connectionsFile, list);
    const secrets = this.readSecrets();
    delete secrets[id];
    this.writeSecrets(secrets);
    return this.listConnections();
  }

  restoreDefaultConnections(): ConnectionProfile[] {
    const list = this.readJson<ConnectionProfile[]>(this.connectionsFile, []);
    const existingIds = new Set(list.map((c) => c.id));
    for (const def of buildDefaultConnections()) {
      if (!existingIds.has(def.id)) {
        list.push(def);
      }
    }
    this.writeJson(this.connectionsFile, list);
    return this.listConnections();
  }

  // --- Chats ---
  listChats(characterId?: string): ChatSession[] {
    return readdirSync(this.chatsDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => this.readJson<ChatSession | null>(join(this.chatsDir, f), null))
      .filter((c): c is ChatSession => Boolean(c))
      .filter((c) => !characterId || c.characterId === characterId)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  getChat(id: string): ChatSession | null {
    const safeId = id.replace(/[^A-Za-z0-9._-]/g, '_');
    return this.readJson<ChatSession | null>(join(this.chatsDir, `${safeId}.json`), null);
  }

  saveChat(chat: ChatSession): ChatSession {
    const safeId = chat.id.replace(/[^A-Za-z0-9._-]/g, '_');
    const updated = { ...chat, updatedAt: Date.now() };
    this.writeJson(join(this.chatsDir, `${safeId}.json`), updated);
    return updated;
  }

  deleteChat(id: string): void {
    const safeId = id.replace(/[^A-Za-z0-9._-]/g, '_');
    const p = join(this.chatsDir, `${safeId}.json`);
    if (existsSync(p)) rmSync(p);
  }

  // --- Settings ---
  getSettings(): AppSettings {
    const raw = this.readJson<AppSettings>(this.settingsFile, {
      activeCardId: '',
      activePersonaId: 'persona-default',
      activePresetId: 'preset-default-st',
      activeConnectionId: 'conn-agy-host',
      activeChatIdByCard: {},
      globalVariables: {},
      globalLorebookIds: [],
      themeOverride: 'auto',
      catgodOracle: getDefaultCatGodOracleState(),
    });
    return {
      ...raw,
      catgodOracle: {
        ...getDefaultCatGodOracleState(),
        ...(raw.catgodOracle || {}),
      },
    };
  }

  saveSettings(settings: AppSettings): AppSettings {
    this.writeJson(this.settingsFile, settings);
    return settings;
  }
}
