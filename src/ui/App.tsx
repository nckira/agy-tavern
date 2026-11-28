import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type {
  AppSettings,
  CatGodOracleState,
  CharacterCard,
  ChatSession,
  ConnectionProfile,
  Lorebook,
  MemoryPluginConfig,
  PromptPreset,
  PromptPreviewResult,
  RegexScript,
  RuntimeCapabilities,
  UserPersona,
} from '../core/types.ts';
import { getDefaultCatGodOracleState } from '../core/prompt/catgodCompiler.ts';
import { createDefaultPersona, resolveEffectivePersona } from '../core/cards/personaStore.ts';
import { exportCardToV2AndV3 } from '../core/cards/cardNormalizer.ts';
import {
  CARDMAKER_WORKSHOP_ID,
  compileWorkshopDraftToCard,
  type CardTemplateId,
} from '../core/cards/cardTemplates.ts';
import { decompileCardToWorkshopDraft } from '../core/cards/cardForgeEngine.ts';
import type { WorkshopMasterId } from '../core/cards/workshopMasters.ts';
import {
  extractHelperScriptsFromExtensions,
  extractStructuredState,
  serializeFlatValue,
} from '../core/mvu/mvuEngine.ts';
import { isProseBeautifierScript } from '../core/regex/cardDomRewrite.ts';
import { normalizeMemoryPluginConfig } from '../core/memory/memoryEngine.ts';
import { executeStScript } from '../core/slash/stScriptRunner.ts';
import { bridgeClient } from './bridge/mcpBridge.ts';
import { getActiveBranchUI } from './utils/clientHelpers.ts';
import { LeftSidebar } from './components/LeftSidebar.tsx';
import { ChatCanvas } from './components/ChatCanvas.tsx';
import { StudioPanel } from './components/StudioPanel.tsx';
import { CharacterModal } from './components/CharacterModal.tsx';
import {
  CardForgeWorkspace,
  type ForgeTabId,
} from './components/CardForgeWorkspace.tsx';
import { PromptXRayModal } from './components/PromptXRayModal.tsx';
import { BranchTreeModal } from './components/BranchTreeModal.tsx';
import { MvuInspectorDrawer } from './components/MvuInspectorDrawer.tsx';
import { MvuZodRuntimeHost } from './components/MvuZodRuntimeHost.tsx';
import {
  DEFAULT_STAGE_CONFIG,
  StageSettingsPopover,
  type StageConfig,
} from './components/VisualStageLayer.tsx';

interface BootstrapResponse {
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

export const App: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [connectedHost, setConnectedHost] = useState(false);
  const [canHostBridge, setCanHostBridge] = useState(false);

  const [cards, setCards] = useState<CharacterCard[]>([]);
  const [personas, setPersonas] = useState<UserPersona[]>([]);
  const [lorebooks, setLorebooks] = useState<Lorebook[]>([]);
  const [presets, setPresets] = useState<PromptPreset[]>([]);
  const [globalRegexScripts, setGlobalRegexScripts] = useState<RegexScript[]>([]);
  const [connections, setConnections] = useState<ConnectionProfile[]>([]);
  const [chats, setChats] = useState<ChatSession[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [capabilities, setCapabilities] = useState<RuntimeCapabilities>({
    loopbackApiBase: '',
    agyPythonSdkAvailable: false,
    surfaceMode: 'standalone',
    dataDir: '',
  });

  const [mobileView, setMobileView] = useState<'chat' | 'left' | 'right'>('chat');
  const [appMode, setAppMode] = useState<'play' | 'forge'>('play');
  const [forgeTab, setForgeTab] = useState<ForgeTabId>('wish');
  const [showLeft, setShowLeft] = useState(true);
  const [showRight, setShowRight] = useState(true);

  const [composerText, setComposerText] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingThinking, setStreamingThinking] = useState('');
  const [generationError, setGenerationError] = useState<string | null>(null);

  const [editingCardModal, setEditingCardModal] = useState<{ open: boolean; card: CharacterCard | null }>({
    open: false,
    card: null,
  });
  const [xrayModal, setXrayModal] = useState<{
    open: boolean;
    loading: boolean;
    preview: PromptPreviewResult | null;
  }>({ open: false, loading: false, preview: null });
  const [stageSettingsOpen, setStageSettingsOpen] = useState(false);
  const [branchTreeOpen, setBranchTreeOpen] = useState(false);
  const [mvuDrawerOpen, setMvuDrawerOpen] = useState(false);

  const loadBootstrap = async (auxPaneOverride?: boolean) => {
    setBootError(null);
    try {
      const data = await bridgeClient.rpc<BootstrapResponse>('bootstrap', {
        isAuxPane: auxPaneOverride ?? bridgeClient.canUseHostBridge(),
      });
      setCards(data.cards);
      setPersonas(data.personas);
      setLorebooks(data.lorebooks);
      setPresets(data.presets);
      setGlobalRegexScripts(data.globalRegexScripts);
      setConnections(data.connections);
      setChats(data.chats);
      setSettings(data.settings);
      setCapabilities(data.capabilities);
    } catch (err) {
      setBootError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let unsubState: (() => void) | undefined;
    let unsubTool: (() => void) | undefined;

    (async () => {
      const state = await bridgeClient.init();
      const auxCapable = bridgeClient.canUseHostBridge();
      setConnectedHost(state.connectedToHost);
      setCanHostBridge(auxCapable);
      unsubState = bridgeClient.onStateChange((s) => {
        setConnectedHost(s.connectedToHost);
        setCanHostBridge(bridgeClient.canUseHostBridge());
      });
      unsubTool = bridgeClient.onToolPayload(async (payload) => {
        if (payload.view === 'forge' || payload.view === 'studio') {
          setAppMode('forge');
        } else if (payload.view === 'chat' || payload.view === 'play') {
          setAppMode('play');
        }
        if (payload.cardId) {
          await bridgeClient.rpc('settings.update', { activeCardId: payload.cardId }).catch(() => {});
        }
        await loadBootstrap(bridgeClient.canUseHostBridge());
      });
      await loadBootstrap(auxCapable);
    })();

    return () => {
      unsubState?.();
      unsubTool?.();
    };
  }, []);

  if (loading || !settings) {
    return (
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100%',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div>{bootError ? `加载失败: ${bootError}` : '正在初始化 AgyTavern 工作台...'}</div>
        {bootError && (
          <button className="btn btn-primary" onClick={() => void loadBootstrap()}>
            重试
          </button>
        )}
      </div>
    );
  }

  const activeCard = cards.find((c) => c.id === settings.activeCardId) || cards[0] || null;
  const activePersona = resolveEffectivePersona(
    personas.length ? personas : [createDefaultPersona()],
    settings.activePersonaId,
    activeCard || undefined,
  );
  const activeChatId =
    (activeCard && settings.activeChatIdByCard[activeCard.id]) || chats[0]?.id || '';
  const activeChat = chats.find((c) => c.id === activeChatId) || chats[0] || null;
  const activePreset =
    presets.find((p) => p.id === settings.activePresetId) || presets[0] || null;
  const effectiveScripts = [
    ...globalRegexScripts,
    ...(activePreset?.regexScripts || []),
    ...(activeCard?.regexScripts || []),
  ];
  const effectiveTheme: 'dark' | 'light' =
    settings.themeOverride === 'light' || settings.themeOverride === 'dark'
      ? settings.themeOverride
      : typeof window !== 'undefined' &&
          window.matchMedia?.('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark';

  const bridgeState = bridgeClient.getState();
  const resolveStageAssetUrl = (val?: string): string => {
    if (!val) return '';
    if (/^(?:https?:|data:|blob:)/i.test(val)) return val;
    return bridgeClient.getAssetUrl(val) || val;
  };
  const cardVisuals = (activeCard?.extensions?.agy_visuals || {}) as {
    backgroundFile?: string;
    sprites?: Record<string, string>;
  };
  const cardBgUrl = resolveStageAssetUrl(cardVisuals.backgroundFile);
  const cardSprites: Record<string, string> = {};
  for (const [emo, fileOrUrl] of Object.entries(cardVisuals.sprites || {})) {
    const resolved = resolveStageAssetUrl(fileOrUrl);
    if (resolved) cardSprites[emo] = resolved;
  }
  const savedStage = (settings.stageConfig || {}) as Partial<StageConfig>;
  const effectiveStageConfig: StageConfig = {
    ...DEFAULT_STAGE_CONFIG,
    ...savedStage,
    backdropId:
      savedStage.backdropId ?? (cardBgUrl ? 'custom' : DEFAULT_STAGE_CONFIG.backdropId),
    customBackdropUrl: savedStage.customBackdropUrl || cardBgUrl || '',
    sprites: {
      ...cardSprites,
      ...(savedStage.sprites || {}),
    },
  };

  const activeBranch = getActiveBranchUI(activeChat);
  const activeLeaf = activeBranch[activeBranch.length - 1]?.node;
  const activeFlatVars = activeLeaf?.variablesSnapshot || {};
  const activeStructuredVars = extractStructuredState(
    activeFlatVars,
    activeLeaf?.structuredVariables,
  );
  const activeHelperScripts = extractHelperScriptsFromExtensions(activeCard?.extensions).filter(
    (s) => s.enabled,
  );
  const proseBeautifierScripts = activeHelperScripts.filter((s) =>
    isProseBeautifierScript(s.content),
  );
  const mvuZodScripts = activeHelperScripts.filter((s) => !isProseBeautifierScript(s.content));
  const sandboxChatMessages = activeBranch.map((t, i) => ({
    message_id: i,
    name: t.node.name,
    role: t.node.role,
    message: t.node.content,
  }));

  const updateSettings = async (patch: Partial<AppSettings>) => {
    const updated = await bridgeClient.rpc<AppSettings>('settings.update', patch);
    setSettings(updated);
    return updated;
  };

  const handleStageConfigChange = async (next: StageConfig) => {
    let nextBackdropUrl = next.customBackdropUrl || '';
    let nextBackdropId = next.backdropId;
    const nextGlobalSprites: Record<string, string> = {};
    let updatedCard = activeCard;
    let cardVisualsDirty = false;
    const nextCardVisuals: { backgroundFile?: string; sprites: Record<string, string> } = {
      ...(cardVisuals.backgroundFile ? { backgroundFile: cardVisuals.backgroundFile } : {}),
      sprites: { ...(cardVisuals.sprites || {}) },
    };

    if (nextBackdropUrl.startsWith('data:image/') && updatedCard) {
      const uploaded = await bridgeClient.rpc<{ filename: string; card: CharacterCard | null }>(
        'card.uploadStageAsset',
        {
          cardId: updatedCard.id,
          kind: 'background',
          contentBase64: nextBackdropUrl,
        },
      );
      if (uploaded.card) {
        updatedCard = uploaded.card;
        setCards((prev) => prev.map((c) => (c.id === uploaded.card!.id ? uploaded.card! : c)));
      }
      nextBackdropId = 'custom';
      nextBackdropUrl = '';
      if (uploaded.filename) nextCardVisuals.backgroundFile = uploaded.filename;
    } else if (!nextBackdropUrl && cardVisuals.backgroundFile && updatedCard) {
      delete nextCardVisuals.backgroundFile;
      cardVisualsDirty = true;
    }

    for (const [emo, val] of Object.entries(next.sprites || {})) {
      if (val.startsWith('data:image/') && updatedCard) {
        const uploaded = await bridgeClient.rpc<{ filename: string; card: CharacterCard | null }>(
          'card.uploadStageAsset',
          {
            cardId: updatedCard.id,
            kind: 'sprite',
            emotion: emo,
            contentBase64: val,
          },
        );
        if (uploaded.card) {
          updatedCard = uploaded.card;
          setCards((prev) => prev.map((c) => (c.id === uploaded.card!.id ? uploaded.card! : c)));
        }
        if (uploaded.filename) nextCardVisuals.sprites[emo] = uploaded.filename;
      } else if (cardSprites[emo] !== val) {
        nextGlobalSprites[emo] = val;
      }
    }

    for (const emo of Object.keys(cardVisuals.sprites || {})) {
      if (!(emo in (next.sprites || {}))) {
        delete nextCardVisuals.sprites[emo];
        cardVisualsDirty = true;
      }
    }

    if (cardVisualsDirty && updatedCard) {
      const savedCard = await bridgeClient.rpc<CharacterCard>('card.save', {
        ...updatedCard,
        extensions: {
          ...(updatedCard.extensions || {}),
          agy_visuals: nextCardVisuals,
        },
      });
      setCards((prev) => prev.map((c) => (c.id === savedCard.id ? savedCard : c)));
    }

    await updateSettings({
      stageConfig: {
        ...next,
        backdropId: nextBackdropId,
        customBackdropUrl: nextBackdropUrl,
        sprites: nextGlobalSprites,
      } as unknown as Record<string, unknown>,
    });
  };

  const handleUpdateOracleState = async (patch: Partial<CatGodOracleState>) => {
    const current = settings.catgodOracle || getDefaultCatGodOracleState();
    await updateSettings({
      catgodOracle: { ...current, ...patch },
    });
  };

  const handleSelectCard = async (cardId: string) => {
    await updateSettings({ activeCardId: cardId });
    await loadBootstrap();
    setMobileView('chat');
  };

  const handleImportCardFile = async (file: File): Promise<CharacterCard | null> => {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    const base64 = btoa(binary);
    const imported = await bridgeClient.rpc<CharacterCard>('card.import', {
      filename: file.name,
      contentBase64: base64,
    });
    await loadBootstrap();
    return imported;
  };

  const handleLoadCardIntoWorkshop = async (
    targetCard: CharacterCard | undefined,
    masterId: WorkshopMasterId = 'reina',
    branchOverride?: CardTemplateId,
    prefillWish = '',
  ) => {
    await updateSettings({ activeCardId: CARDMAKER_WORKSHOP_ID });
    const refreshed = await bridgeClient.rpc<BootstrapResponse>('bootstrap', {
      isAuxPane: canHostBridge,
    });
    const wkChatId = refreshed.settings.activeChatIdByCard[CARDMAKER_WORKSHOP_ID];
    const wkChat = refreshed.chats.find((c) => c.id === wkChatId);
    if (wkChat) {
      const branch = getActiveBranchUI(wkChat);
      const leaf = branch[branch.length - 1]?.node;
      const prevStruct = extractStructuredState(
        leaf?.variablesSnapshot || {},
        leaf?.structuredVariables,
      );
      const prevDraft =
        prevStruct.stat_data && typeof prevStruct.stat_data === 'object'
          ? ((prevStruct.stat_data as Record<string, unknown>).draft as
              | Record<string, unknown>
              | undefined)
          : undefined;

      const nextDraftPatch = targetCard
        ? {
            ...decompileCardToWorkshopDraft(targetCard, masterId),
            ...(branchOverride ? { templateId: branchOverride } : {}),
          }
        : {
            ...(prevDraft || {}),
            masterId,
            ...(branchOverride
              ? {
                  templateId: branchOverride,
                  hudEnabled:
                    branchOverride === 'mvu-rpg-hud' || branchOverride === 'world-sim-ensemble',
                }
              : {}),
          };

      await bridgeClient.rpc('chat.setStructuredVars', {
        chatId: wkChat.id,
        merge: false,
        structuredVariables: {
          stat_data: {
            draft: nextDraftPatch,
          },
        },
      });
    }
    await loadBootstrap();
    if (prefillWish.trim()) {
      setComposerText(prefillWish.trim());
    } else if (targetCard) {
      setComposerText(
        `我把《${targetCard.name}》载入蓝图啦，请先帮我看看现在的人设、开场白和状态栏还有哪些可以继续深化或升级的地方！`,
      );
    }
    setAppMode('play');
    setMobileView('chat');
  };

  const handleSendMessage = async (overrideText?: string) => {
    if (!activeChat || isGenerating) return;
    const text = (overrideText !== undefined ? overrideText : composerText).trim();
    if (!text) return;

    const conn =
      connections.find((c) => c.id === settings.activeConnectionId) || connections[0];
    if (!conn) return;

    if (overrideText === undefined) setComposerText('');
    setGenerationError(null);
    setStreamingText('');
    setStreamingThinking('');
    setIsGenerating(true);

    try {
      await bridgeClient.streamGenerate({
        chatId: activeChat.id,
        userMessage: text,
        connectionId: conn.id,
        isAgyHostBridge: conn.driver === 'agy-host-bridge',
        onStart: ({ chat }) => {
          setChats((prev) => prev.map((c) => (c.id === chat.id ? chat : c)));
        },
        onDelta: (delta) => setStreamingText((prev) => prev + delta),
        onThinking: (think) => setStreamingThinking((prev) => prev + think),
        onDone: ({ chat, settings: nextSettings }) => {
          setChats((prev) => prev.map((c) => (c.id === chat.id ? chat : c)));
          if (nextSettings) setSettings(nextSettings);
          setIsGenerating(false);
          setStreamingText('');
          setStreamingThinking('');
        },
        onError: (msg) => {
          setGenerationError(msg);
          setIsGenerating(false);
          void loadBootstrap();
        },
      });
    } catch (err) {
      setGenerationError(err instanceof Error ? err.message : String(err));
      setIsGenerating(false);
    }
  };

  const handleRegenerateNode = async (nodeId: string) => {
    if (!activeChat || isGenerating) return;
    const conn =
      connections.find((c) => c.id === settings.activeConnectionId) || connections[0];
    if (!conn) return;

    setGenerationError(null);
    setStreamingText('');
    setStreamingThinking('');
    setIsGenerating(true);

    try {
      await bridgeClient.streamGenerate({
        chatId: activeChat.id,
        regenerateNodeId: nodeId,
        connectionId: conn.id,
        isAgyHostBridge: conn.driver === 'agy-host-bridge',
        onDelta: (delta) => setStreamingText((prev) => prev + delta),
        onThinking: (think) => setStreamingThinking((prev) => prev + think),
        onDone: ({ chat, settings: nextSettings }) => {
          setChats((prev) => prev.map((c) => (c.id === chat.id ? chat : c)));
          if (nextSettings) setSettings(nextSettings);
          setIsGenerating(false);
          setStreamingText('');
          setStreamingThinking('');
        },
        onError: (msg) => {
          setGenerationError(msg);
          setIsGenerating(false);
        },
      });
    } catch (err) {
      setGenerationError(err instanceof Error ? err.message : String(err));
      setIsGenerating(false);
    }
  };

  const handleOpenXRay = async () => {
    if (!activeChat) return;
    setXrayModal({ open: true, loading: true, preview: null });
    try {
      const preview = await bridgeClient.rpc<PromptPreviewResult>('prompt.preview', {
        chatId: activeChat.id,
        draftUserMessage: composerText.trim() || undefined,
      });
      setXrayModal({ open: true, loading: false, preview });
    } catch {
      setXrayModal({ open: true, loading: false, preview: null });
    }
  };

  const handleTriggerGeneration = async () => {
    if (!activeChat || isGenerating) return;
    const conn =
      connections.find((c) => c.id === settings.activeConnectionId) || connections[0];
    if (!conn) return;
    setGenerationError(null);
    setStreamingText('');
    setStreamingThinking('');
    setIsGenerating(true);
    try {
      await bridgeClient.streamGenerate({
        chatId: activeChat.id,
        connectionId: conn.id,
        isAgyHostBridge: conn.driver === 'agy-host-bridge',
        onStart: ({ chat }) => {
          setChats((prev) => prev.map((c) => (c.id === chat.id ? chat : c)));
        },
        onDelta: (delta) => setStreamingText((prev) => prev + delta),
        onThinking: (think) => setStreamingThinking((prev) => prev + think),
        onDone: ({ chat, settings: nextSettings }) => {
          setChats((prev) => prev.map((c) => (c.id === chat.id ? chat : c)));
          if (nextSettings) setSettings(nextSettings);
          setIsGenerating(false);
          setStreamingText('');
          setStreamingThinking('');
        },
        onError: (msg) => {
          setGenerationError(msg);
          setIsGenerating(false);
        },
      });
    } catch (err) {
      setGenerationError(err instanceof Error ? err.message : String(err));
      setIsGenerating(false);
    }
  };

  const handleSaveStructuredVariables = async (nextStruct: Record<string, unknown>) => {
    if (!activeChat) return;
    const updated = await bridgeClient.rpc<ChatSession>('chat.setStructuredVars', {
      chatId: activeChat.id,
      structuredVariables: nextStruct,
    });
    setChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
  };

  const handleMutateVariables = async (scope: string, nextVars: Record<string, unknown>) => {
    if (scope === 'global') {
      const nextGlobal: Record<string, string> = {};
      for (const [k, v] of Object.entries(nextVars)) {
        nextGlobal[k] = serializeFlatValue(v);
      }
      await updateSettings({ globalVariables: nextGlobal });
      return;
    }
    if ((scope === 'chat' || scope === 'message') && activeChat) {
      const updated = await bridgeClient.rpc<ChatSession>('chat.setStructuredVars', {
        chatId: activeChat.id,
        structuredVariables: nextVars,
      });
      setChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    }
  };

  const handleCreateCardFromDraft = async (
    draft: Record<string, unknown>,
    switchToCard: boolean,
  ): Promise<{ id: string; name: string; switched?: boolean }> => {
    if (
      activeCard?.id !== CARDMAKER_WORKSHOP_ID &&
      !window.confirm(`是否将草稿「${String(draft?.name || '新角色')}」铸造为新角色卡？`)
    ) {
      throw new Error('已取消铸卡');
    }

    try {
      const res = await bridgeClient.rpc<{
        card: CharacterCard;
        chatId: string;
        switched: boolean;
      }>('card.createFromDraft', { draft, switchToCard });
      await loadBootstrap();
      if (switchToCard) {
        setMobileView('chat');
      }
      return {
        id: res.card.id,
        name: res.card.name,
        switched: res.switched,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('Unknown action')) {
        throw err;
      }
      // Fallback for un-restarted background MCP server instances without card.createFromDraft
      const prevActiveCardId = settings.activeCardId;
      const existingTarget =
        typeof draft.createdCardId === 'string'
          ? cards.find((c) => c.id === draft.createdCardId) || null
          : null;
      const compiled = compileWorkshopDraftToCard(draft, existingTarget);
      let savedCard: CharacterCard;
      if (existingTarget && existingTarget.extensions?.createdByWorkshop === true) {
        savedCard = await bridgeClient.rpc<CharacterCard>(
          'card.save',
          compiled as unknown as Record<string, unknown>,
        );
        if (switchToCard) {
          await updateSettings({ activeCardId: savedCard.id });
        }
      } else {
        const { v3 } = exportCardToV2AndV3(compiled);
        savedCard = await bridgeClient.rpc<CharacterCard>('card.import', {
          filename: `${compiled.name}.json`,
          json: v3,
        });
        if (!switchToCard && prevActiveCardId) {
          await updateSettings({ activeCardId: prevActiveCardId });
        }
      }
      await loadBootstrap();
      if (switchToCard) {
        setMobileView('chat');
      }
      return {
        id: savedCard.id,
        name: savedCard.name,
        switched: switchToCard,
      };
    }
  };

  const handleRecaptureHostReply = async () => {
    if (!activeChat || isGenerating) return;
    setGenerationError(null);
    setStreamingText('');
    setStreamingThinking('');
    setIsGenerating(true);

    try {
      await bridgeClient.recaptureAgyHostReply({
        chatId: activeChat.id,
        onDelta: (delta) => setStreamingText((prev) => prev + delta),
        onThinking: (think) => setStreamingThinking((prev) => prev + think),
        onDone: ({ chat, settings: nextSettings }) => {
          setChats((prev) => prev.map((c) => (c.id === chat.id ? chat : c)));
          if (nextSettings) setSettings(nextSettings);
          setIsGenerating(false);
          setStreamingText('');
          setStreamingThinking('');
        },
        onError: (msg) => {
          setGenerationError(msg);
          setIsGenerating(false);
        },
      });
    } catch (err) {
      setGenerationError(err instanceof Error ? err.message : String(err));
      setIsGenerating(false);
    }
  };

  const handleRunSlash = async (script: string): Promise<string | void> => {
    const localVars: Record<string, string> = { ...activeFlatVars };
    const localGlobalVars: Record<string, string> = { ...settings.globalVariables };
    let chatDirty = false;
    let globalDirty = false;

    const flushDirtyVars = async () => {
      if (chatDirty && activeChat) {
        chatDirty = false;
        const updated = await bridgeClient.rpc<ChatSession>('chat.updateVars', {
          chatId: activeChat.id,
          variables: { ...localVars },
        });
        setChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      }
      if (globalDirty) {
        globalDirty = false;
        await updateSettings({ globalVariables: { ...localGlobalVars } });
      }
    };

    const result = await executeStScript(script, {
      variables: localVars,
      globalVariables: localGlobalVars,
      getVar: (k) => localVars[k],
      setVar: (k, v) => {
        localVars[k] = v;
        chatDirty = true;
      },
      delVar: (k) => {
        delete localVars[k];
        chatDirty = true;
      },
      getGlobalVar: (k) => localGlobalVars[k],
      setGlobalVar: (k, v) => {
        localGlobalVars[k] = v;
        globalDirty = true;
      },
      onSend: async (text, opts) => {
        await flushDirtyVars();
        if (opts?.trigger) {
          await handleSendMessage(text);
        } else if (activeChat) {
          const updated = await bridgeClient.rpc<ChatSession>('chat.appendMessage', {
            chatId: activeChat.id,
            role: 'user',
            name: activePersona.name,
            content: text,
          });
          setChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        }
        return text;
      },
      onSendAs: async (name, text) => {
        await flushDirtyVars();
        if (activeChat) {
          const updated = await bridgeClient.rpc<ChatSession>('chat.appendMessage', {
            chatId: activeChat.id,
            role: 'assistant',
            name: name || activeCard?.name || 'Character',
            content: text,
          });
          setChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        }
        return text;
      },
      onSys: async (text) => {
        await flushDirtyVars();
        if (activeChat) {
          const updated = await bridgeClient.rpc<ChatSession>('chat.appendMessage', {
            chatId: activeChat.id,
            role: 'system',
            name: 'System',
            content: text,
          });
          setChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        }
        return text;
      },
      onTrigger: async () => {
        await flushDirtyVars();
        await handleTriggerGeneration();
      },
      onGen: async (text) => {
        await flushDirtyVars();
        if (text && text.trim()) {
          await handleSendMessage(text);
        } else {
          await handleTriggerGeneration();
        }
      },
    });

    await flushDirtyVars();
    return result.output;
  };

  const workspaceClass = [
    'tavern-workspace',
    !showLeft ? 'hide-left' : '',
    !showRight ? 'hide-right' : '',
    !showLeft && !showRight ? 'hide-both' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="tavern-shell">
      {/* Top Bar */}
      <div className="tavern-topbar">
        <div className="topbar-left">
          <span className="brand-badge">
            <span className="brand-dot" />
            AgyTavern
          </span>
          <div className="mode-switch-pill" title="在沉浸游玩舞台与全能写卡工作台之间切换">
            <button
              type="button"
              className={`mode-switch-btn ${appMode === 'play' ? 'active' : ''}`}
              onClick={() => setAppMode('play')}
            >
              🎭 酒馆游玩
            </button>
            <button
              type="button"
              className={`mode-switch-btn ${appMode === 'forge' ? 'active' : ''}`}
              onClick={() => setAppMode('forge')}
            >
              ⚒️ 全能写卡台
            </button>
          </div>
          <span className="pill-badge">
            {connectedHost ? 'MCP App Host 已连接' : '本地独立模式'}
          </span>
        </div>
        <div className="topbar-right">
          <button
            className="btn btn-xs"
            onClick={() => setStageSettingsOpen(true)}
            title="配置背景壁纸、氛围光影与角色差分立绘"
          >
            🎨 舞台
          </button>
          <button
            className="btn btn-xs"
            disabled={!activeChat}
            onClick={() => setBranchTreeOpen(true)}
            title="查看对话 DAG 分支树并切换历史世界线"
          >
            🌿 分支树
          </button>
          <button
            className="btn btn-xs"
            onClick={() => void loadBootstrap()}
            title="刷新工作台数据"
          >
            <RefreshCw size={12} /> 同步
          </button>
        </div>
      </div>

      {appMode === 'forge' ? (
        <CardForgeWorkspace
          key={forgeTab}
          cards={cards}
          activeCard={activeCard}
          connections={connections}
          activeConnectionId={settings.activeConnectionId}
          theme={effectiveTheme}
          initialTab={forgeTab}
          onSelectCard={(id) => void handleSelectCard(id)}
          onImportCardFile={handleImportCardFile}
          onSaveCard={async (card, opts) => {
            const saved = await bridgeClient.rpc<CharacterCard>('card.save', {
              ...(card as unknown as Record<string, unknown>),
              __rebuildStarterChat: Boolean(opts?.rebuildStarterChat),
              __switchToCard: Boolean(opts?.switchToPlay),
            });
            await loadBootstrap();
            if (opts?.switchToPlay) {
              setAppMode('play');
            }
            return saved;
          }}
          onJumpToWorkshopChat={async (masterId, branchId, prefillWish, sourceCard) => {
            await handleLoadCardIntoWorkshop(sourceCard, masterId, branchId, prefillWish);
          }}
        />
      ) : (
      <>
      {/* Narrow Aux-Pane Switcher */}
      <div className="compact-tabs">
        <button
          className={`btn btn-xs ${mobileView === 'chat' ? 'btn-primary' : ''}`}
          style={{ flex: 1 }}
          onClick={() => setMobileView('chat')}
        >
          对话画布
        </button>
        <button
          className={`btn btn-xs ${mobileView === 'left' ? 'btn-primary' : ''}`}
          style={{ flex: 1 }}
          onClick={() => {
            setShowLeft(true);
            setMobileView('left');
          }}
        >
          角色 / 存档
        </button>
        <button
          className={`btn btn-xs ${mobileView === 'right' ? 'btn-primary' : ''}`}
          style={{ flex: 1 }}
          onClick={() => {
            setShowRight(true);
            setMobileView('right');
          }}
        >
          引擎控制台
        </button>
      </div>

      <div className={workspaceClass}>
        <div
          className={[
            'pane-slot',
            !showLeft ? 'pane-collapsed-desktop' : '',
            mobileView !== 'left' ? 'pane-hidden-mobile' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <LeftSidebar
              cards={cards}
              activeCardId={activeCard?.id || ''}
              personas={personas}
              activePersonaId={activePersona.id}
              chats={chats}
              activeChatId={activeChat?.id || ''}
              onSelectCard={(id) => void handleSelectCard(id)}
              onImportCardFile={handleImportCardFile}
              onNewCard={() => {
                setForgeTab('wish');
                setAppMode('forge');
              }}
              onEditCard={(c) => {
                if (c.id === CARDMAKER_WORKSHOP_ID) {
                  void handleSelectCard(c.id);
                  setAppMode('play');
                  return;
                }
                void handleSelectCard(c.id);
                setForgeTab('prose');
                setAppMode('forge');
              }}
              onSendCardToWorkshop={(c) => {
                void handleLoadCardIntoWorkshop(c, 'reina');
              }}
              onDeleteCard={async (id) => {
                await bridgeClient.rpc('card.delete', { id });
                await loadBootstrap();
              }}
              onSelectPersona={(pid) => void updateSettings({ activePersonaId: pid })}
              onSavePersona={async (p) => {
                const list = await bridgeClient.rpc<UserPersona[]>('persona.upsert', p);
                setPersonas(list);
              }}
              onDeletePersona={async (id) => {
                const list = await bridgeClient.rpc<UserPersona[]>('persona.delete', { id });
                setPersonas(list);
              }}
              onSelectChat={async (cid) => {
                if (!activeCard) return;
                await updateSettings({
                  activeChatIdByCard: { ...settings.activeChatIdByCard, [activeCard.id]: cid },
                });
                setMobileView('chat');
              }}
              onNewChat={async () => {
                if (!activeCard) return;
                const created = await bridgeClient.rpc<ChatSession>('chat.new', {
                  cardId: activeCard.id,
                });
                setChats((prev) => [created, ...prev]);
                await updateSettings({
                  activeChatIdByCard: { ...settings.activeChatIdByCard, [activeCard.id]: created.id },
                });
                setMobileView('chat');
              }}
              onDeleteChat={async (cid) => {
                await bridgeClient.rpc('chat.delete', { chatId: cid });
                await loadBootstrap();
              }}
              onImportJsonl={async (file) => {
                if (!activeCard) return;
                const txt = await file.text();
                await bridgeClient.rpc('chat.importJsonl', {
                  jsonl: txt,
                  cardId: activeCard.id,
                  personaId: activePersona.id,
                  title: file.name,
                });
                await loadBootstrap();
              }}
            onActivateNode={async (nodeId) => {
              if (!activeChat) return;
              const updated = await bridgeClient.rpc<ChatSession>('chat.activateNode', {
                chatId: activeChat.id,
                nodeId,
              });
              setChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
            }}
          />
        </div>

        <div
          className={[
            'pane-slot',
            mobileView !== 'chat' ? 'pane-hidden-mobile' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <ChatCanvas
            card={activeCard}
            persona={activePersona}
            chat={activeChat}
            connections={connections}
            activeConnectionId={settings.activeConnectionId}
            globalVariables={settings.globalVariables}
            effectiveScripts={effectiveScripts}
            theme={effectiveTheme}
            stageConfig={effectiveStageConfig}
            proseBeautifierScripts={proseBeautifierScripts}
            proxyBaseUrl={bridgeState.apiBase || capabilities.loopbackApiBase}
            proxyToken={bridgeState.token}
            isGenerating={isGenerating}
            streamingText={streamingText}
            streamingThinking={streamingThinking}
            generationError={generationError}
            composerText={composerText}
            showLeft={showLeft}
            showRight={showRight}
            onToggleLeft={() => setShowLeft((v) => !v)}
            onToggleRight={() => setShowRight((v) => !v)}
            onComposerChange={setComposerText}
            onSelectConnection={(connId) => void updateSettings({ activeConnectionId: connId })}
            onToggleDirectorDelivery={async (deliveryMode) => {
              const targetConn =
                connections.find((c) => c.id === settings.activeConnectionId) || connections[0];
              if (!targetConn) return;
              const list = await bridgeClient.rpc<ConnectionProfile[]>('connection.upsert', {
                profile: { ...targetConn, agyDirectorDelivery: deliveryMode },
              });
              setConnections(list);
            }}
            onSendMessage={handleSendMessage}
            onAbortGeneration={async () => {
              if (activeChat) await bridgeClient.abortGeneration(activeChat.id);
              setIsGenerating(false);
            }}
            onRegenerateNode={handleRegenerateNode}
            onSwipe={async (nodeId, dir) => {
              if (!activeChat) return;
              const updated = await bridgeClient.rpc<ChatSession>('chat.swipe', {
                chatId: activeChat.id,
                nodeId,
                target: dir,
              });
              setChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
            }}
            onEditNode={async (nodeId, content, mode) => {
              if (!activeChat) return;
              const updated = await bridgeClient.rpc<ChatSession>('chat.editNode', {
                chatId: activeChat.id,
                nodeId,
                content,
                mode,
              });
              setChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
            }}
            onDeleteNode={async (nodeId) => {
              if (!activeChat) return;
              const updated = await bridgeClient.rpc<ChatSession>('chat.deleteNode', {
                chatId: activeChat.id,
                nodeId,
              });
              setChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
            }}
            onSetChatVariable={async (key, value, remove) => {
              if (!activeChat) return;
              const branch = getActiveBranchUI(activeChat);
              const leaf = branch[branch.length - 1]?.node;
              const vars = { ...(leaf?.variablesSnapshot || {}) };
              if (remove) delete vars[key];
              else vars[key] = value;
              const updated = await bridgeClient.rpc<ChatSession>('chat.updateVars', {
                chatId: activeChat.id,
                variables: vars,
              });
              setChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
            }}
            onMutateVariables={handleMutateVariables}
            onRunSlash={handleRunSlash}
            onCreateCardFromDraft={handleCreateCardFromDraft}
            onRecaptureHostReply={handleRecaptureHostReply}
            onOpenMvuDrawer={() => setMvuDrawerOpen(true)}
            onNewChat={async () => {
              if (!activeCard) return;
              const created = await bridgeClient.rpc<ChatSession>('chat.new', {
                cardId: activeCard.id,
              });
              setChats((prev) => [created, ...prev]);
              await updateSettings({
                activeChatIdByCard: { ...settings.activeChatIdByCard, [activeCard.id]: created.id },
              });
            }}
            onOpenXRay={() => void handleOpenXRay()}
            allCards={cards}
            onLoadCardIntoWorkshop={async (targetCard) => {
              await handleLoadCardIntoWorkshop(targetCard, 'reina');
            }}
            onImportFileIntoWorkshop={async (file) => {
              const imported = await handleImportCardFile(file);
              if (imported) {
                await handleLoadCardIntoWorkshop(imported, 'reina');
              }
            }}
          />
        </div>

        <div
          className={[
            'pane-slot',
            !showRight ? 'pane-collapsed-desktop' : '',
            mobileView !== 'right' ? 'pane-hidden-mobile' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <StudioPanel
              connections={connections}
              settings={settings}
              presets={presets}
              lorebooks={lorebooks}
              globalRegexScripts={globalRegexScripts}
              activeCard={activeCard}
              activeChat={activeChat}
              capabilities={capabilities}
              canHostBridge={canHostBridge}
              onSaveConnection={async (profile, apiKey) => {
                const list = await bridgeClient.rpc<ConnectionProfile[]>('connection.upsert', {
                  profile,
                  apiKey,
                });
                setConnections(list);
              }}
              onDeleteConnection={async (id) => {
                const list = await bridgeClient.rpc<ConnectionProfile[]>('connection.delete', { id });
                setConnections(list);
                if (settings.activeConnectionId === id && list[0]) {
                  await updateSettings({ activeConnectionId: list[0].id });
                }
              }}
              onRestoreDefaultConnections={async () => {
                const list = await bridgeClient.rpc<ConnectionProfile[]>(
                  'connection.restoreDefaults',
                  {},
                );
                setConnections(list);
                const exists = list.some((c) => c.id === settings.activeConnectionId);
                if (!exists) {
                  const preferred = list.find((c) => c.id === 'conn-agy-host') || list[0];
                  if (preferred) {
                    await updateSettings({ activeConnectionId: preferred.id });
                  }
                }
              }}
              onSelectConnection={(id) => void updateSettings({ activeConnectionId: id })}
              onSelectPreset={async (id) => {
                await updateSettings({ activePresetId: id });
              }}
              onUpdateOracleState={handleUpdateOracleState}
              onResetAgySync={async (chatId) => {
                const updated = await bridgeClient.rpc<ChatSession>('chat.resetAgySync', {
                  chatId,
                });
                setChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
              }}
              onSavePreset={async (preset) => {
                const saved = await bridgeClient.rpc<PromptPreset>('preset.save', preset as unknown as Record<string, unknown>);
                setPresets((prev) => {
                  const idx = prev.findIndex((p) => p.id === saved.id);
                  if (idx >= 0) return prev.map((p) => (p.id === saved.id ? saved : p));
                  return [saved, ...prev];
                });
              }}
              onImportPreset={async (json, name) => {
                const imported = await bridgeClient.rpc<PromptPreset>('preset.import', { json, name });
                setPresets((prev) => [imported, ...prev]);
                await updateSettings({ activePresetId: imported.id });
              }}
              onSaveLorebook={async (book) => {
                const saved = await bridgeClient.rpc<Lorebook>('lorebook.save', book as unknown as Record<string, unknown>);
                setLorebooks((prev) => {
                  const idx = prev.findIndex((b) => b.id === saved.id);
                  if (idx >= 0) return prev.map((b) => (b.id === saved.id ? saved : b));
                  return [saved, ...prev];
                });
              }}
              onImportLorebook={async (json, name) => {
                const imported = await bridgeClient.rpc<Lorebook>('lorebook.import', { json, name });
                setLorebooks((prev) => [imported, ...prev]);
                await updateSettings({
                  globalLorebookIds: [...settings.globalLorebookIds, imported.id],
                });
              }}
              onDeleteLorebook={async (id) => {
                await bridgeClient.rpc('lorebook.delete', { id });
                setLorebooks((prev) => prev.filter((b) => b.id !== id));
              }}
              onToggleGlobalLorebook={async (id) => {
                const exists = settings.globalLorebookIds.includes(id);
                const next = exists
                  ? settings.globalLorebookIds.filter((x) => x !== id)
                  : [...settings.globalLorebookIds, id];
                await updateSettings({ globalLorebookIds: next });
              }}
              onToggleCardLorebook={async (id) => {
                if (!activeCard) return;
                const exists = activeCard.boundLorebookIds.includes(id);
                const next = exists
                  ? activeCard.boundLorebookIds.filter((x) => x !== id)
                  : [...activeCard.boundLorebookIds, id];
                const saved = await bridgeClient.rpc<CharacterCard>('card.save', {
                  ...activeCard,
                  boundLorebookIds: next,
                });
                setCards((prev) => prev.map((c) => (c.id === saved.id ? saved : c)));
              }}
              onSaveCard={async (card) => {
                const saved = await bridgeClient.rpc<CharacterCard>(
                  'card.save',
                  card as unknown as Record<string, unknown>,
                );
                setCards((prev) => prev.map((c) => (c.id === saved.id ? saved : c)));
              }}
              onSaveGlobalRegex={async (scripts) => {
                const saved = await bridgeClient.rpc<RegexScript[]>('regex.saveGlobal', { scripts });
                setGlobalRegexScripts(saved);
              }}
              onUpdateMemoryPlugin={async (patch: Partial<MemoryPluginConfig>) => {
                const merged = normalizeMemoryPluginConfig({
                  ...(settings.memoryPlugin || {}),
                  ...patch,
                });
                await updateSettings({ memoryPlugin: merged });
              }}
              onUpdateNodeMemorySummary={async (chatId, nodeId, summary) => {
                const updated = await bridgeClient.rpc<ChatSession>('chat.updateMemorySummary', {
                  chatId,
                  nodeId,
                  summary,
                });
                setChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
              }}
            />
          </div>
      </div>
      </>
      )}

      {activeCard && activeChat && mvuZodScripts.length > 0 && (
        <MvuZodRuntimeHost
          cardId={activeCard.id}
          scripts={mvuZodScripts}
          variables={activeFlatVars}
          structuredVariables={activeStructuredVars}
          globalVariables={settings.globalVariables}
          messages={sandboxChatMessages}
          onMutateVariables={(scope, nextVars) => void handleMutateVariables(scope, nextVars)}
        />
      )}

      {editingCardModal.open && (
        <CharacterModal
          initialCard={editingCardModal.card}
          onSave={async (card) => {
            await bridgeClient.rpc('card.save', card as unknown as Record<string, unknown>);
            await updateSettings({ activeCardId: card.id });
            await loadBootstrap();
          }}
          onClose={() => setEditingCardModal({ open: false, card: null })}
        />
      )}

      {xrayModal.open && (
        <PromptXRayModal
          preview={xrayModal.preview}
          loading={xrayModal.loading}
          onClose={() => setXrayModal({ open: false, loading: false, preview: null })}
        />
      )}

      <StageSettingsPopover
        open={stageSettingsOpen}
        config={effectiveStageConfig}
        onChange={(next) => void handleStageConfigChange(next)}
        onClose={() => setStageSettingsOpen(false)}
      />

      <BranchTreeModal
        open={branchTreeOpen}
        chat={activeChat}
        onClose={() => setBranchTreeOpen(false)}
        onActivateNode={async (nodeId) => {
          if (!activeChat) return;
          const updated = await bridgeClient.rpc<ChatSession>('chat.activateNode', {
            chatId: activeChat.id,
            nodeId,
          });
          setChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        }}
        onDeleteSubtree={async (nodeId) => {
          if (!activeChat) return;
          const updated = await bridgeClient.rpc<ChatSession>('chat.deleteNode', {
            chatId: activeChat.id,
            nodeId,
          });
          setChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        }}
      />

      <MvuInspectorDrawer
        open={mvuDrawerOpen}
        onClose={() => setMvuDrawerOpen(false)}
        structuredVariables={activeStructuredVars}
        flatVariables={activeFlatVars}
        onSaveStructuredVariables={handleSaveStructuredVariables}
        onSetFlatVariable={async (key, value, remove) => {
          if (!activeChat) return;
          const vars = { ...activeFlatVars };
          if (remove) delete vars[key];
          else vars[key] = value;
          const updated = await bridgeClient.rpc<ChatSession>('chat.updateVars', {
            chatId: activeChat.id,
            variables: vars,
          });
          setChats((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        }}
      />
    </div>
  );
};
