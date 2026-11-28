import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  Download,
  FlaskConical,
  FolderOpen,
  HeartHandshake,
  Layers,
  Palette,
  Play,
  Plus,
  Save,
  Sparkles,
  Stethoscope,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import type {
  CharacterCard,
  ConnectionProfile,
  LorebookEntry,
  LorePlacement,
} from '../../core/types.ts';
import { exportCardToV2AndV3, makeUuid, normalizeLorebook } from '../../core/cards/cardNormalizer.ts';
import {
  CARDMAKER_WORKSHOP_ID,
  compileWorkshopDraftToCard,
  instantiateCardFromTemplate,
  type CardTemplateId,
} from '../../core/cards/cardTemplates.ts';
import {
  listWorkshopMasters,
  getWorkshopMaster,
  type WorkshopMasterId,
} from '../../core/cards/workshopMasters.ts';
import {
  analyzeCardVariables,
  applyGreetingPatchesToCard,
  auditStPortability,
  buildMockSnapshotsForCard,
  buildUiForgeHtml,
  buildUiForgeRegexPair,
  diagnoseLegacyCard,
  dryRunCardLorebook,
  finalizeForgedCard,
  getCardGreetingPatches,
  reforgeLegacyCard,
  UI_FORGE_THEMES,
  type GreetingPatchMap,
  type MockSnapshotPresetId,
  type UiForgeThemeId,
} from '../../core/cards/cardForgeEngine.ts';
import { countTokens as estimateTokens } from '../../core/tokenizer.ts';
import { deepClone, isPlainObject, setByPath } from '../../core/mvu/mvuEngine.ts';
import { bridgeClient } from '../bridge/mcpBridge.ts';
import { downloadBlobFile, extractRenderedSegments } from '../utils/clientHelpers.ts';
import { TavernCodeEditor } from './TavernCodeEditor.tsx';
import { SandboxedCardFrame } from './SandboxedCardFrame.tsx';

export type ForgeTabId = 'wish' | 'prose' | 'mvu-lore' | 'ui-forge' | 'reforge' | 'qa-smoke';

export interface CardForgeWorkspaceProps {
  cards: CharacterCard[];
  activeCard: CharacterCard | null;
  connections: ConnectionProfile[];
  activeConnectionId: string;
  theme: 'dark' | 'light';
  initialTab?: ForgeTabId;
  onSelectCard: (cardId: string) => void;
  onImportCardFile: (file: File) => Promise<CharacterCard | null>;
  onSaveCard: (card: CharacterCard, opts?: { switchToPlay?: boolean; rebuildStarterChat?: boolean }) => Promise<CharacterCard>;
  onJumpToWorkshopChat: (
    masterId: WorkshopMasterId,
    branchId: CardTemplateId,
    prefillWish: string,
    sourceCard?: CharacterCard,
  ) => Promise<void>;
}

function createFreshBlankCard(templateId: CardTemplateId = 'mvu-rpg-hud', name = '新锻造角色'): CharacterCard {
  const id = `card-forged-${makeUuid().slice(0, 8)}`;
  const card = instantiateCardFromTemplate(templateId, { id, name });
  card.avatarFile = `${id}.png`;
  return card;
}

export const CardForgeWorkspace: React.FC<CardForgeWorkspaceProps> = ({
  cards,
  activeCard,
  connections,
  activeConnectionId,
  theme,
  initialTab = 'wish',
  onSelectCard,
  onImportCardFile,
  onSaveCard,
  onJumpToWorkshopChat,
}) => {
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [lastExportedPath, setLastExportedPath] = useState<string>('');
  const editableCards = useMemo(
    () => cards.filter((c) => c.id !== CARDMAKER_WORKSHOP_ID),
    [cards],
  );

  const [tab, setTab] = useState<ForgeTabId>(initialTab);
  const [masterId, setMasterId] = useState<WorkshopMasterId>('reina');
  const [draftCard, setDraftCard] = useState<CharacterCard>(() => {
    if (activeCard && activeCard.id !== CARDMAKER_WORKSHOP_ID) return deepClone(activeCard);
    if (editableCards[0]) return deepClone(editableCards[0]);
    return createFreshBlankCard('mvu-rpg-hud');
  });
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusToast, setStatusToast] = useState<string>('');

  // Wish Forge state
  const [wishBranch, setWishBranch] = useState<CardTemplateId>('mvu-rpg-hud');
  const [wishTheme, setWishTheme] = useState<UiForgeThemeId>('cyber-glitch');
  const [wishPrompt, setWishPrompt] = useState('');
  const [wishGenerating, setWishGenerating] = useState(false);
  const [selectedLlmConnId, setSelectedLlmConnId] = useState(activeConnectionId);

  // Prose & Greeting Matrix state
  const [activeGreetingIdx, setActiveGreetingIdx] = useState<number>(0); // 0 = firstMes, 1..N = alternateGreetings
  const [greetingPatches, setGreetingPatches] = useState<GreetingPatchMap>(() =>
    getCardGreetingPatches(draftCard),
  );
  const [embedGreetingPatchSt, setEmbedGreetingPatchSt] = useState(true);
  const [newPatchPath, setNewPatchPath] = useState('');
  const [newPatchVal, setNewPatchVal] = useState('');

  // MVU & Lorebook state
  const [mvuViewMode, setMvuViewMode] = useState<'tree' | 'json'>('tree');
  const [mvuJsonText, setMvuJsonText] = useState<string>(() =>
    JSON.stringify(draftCard.initVariables || draftCard.extensions?.mvu_init || { stat_data: {} }, null, 2),
  );
  const [mvuJsonError, setMvuJsonError] = useState<string | null>(null);
  const [selectedLoreIdx, setSelectedLoreIdx] = useState<number>(0);
  const [newMvuGroup, setNewMvuGroup] = useState('');
  const [newFieldKeyByGroup, setNewFieldKeyByGroup] = useState<Record<string, string>>({});
  const [newFieldValByGroup, setNewFieldValByGroup] = useState<Record<string, string>>({});

  // UI Forge & Mock Sandbox state
  const [uiThemeId, setUiThemeId] = useState<UiForgeThemeId>('cyber-glitch');
  const [uiTagName, setUiTagName] = useState('status-hud');
  const [uiTitle, setUiTitle] = useState('');
  const [uiCollapsedDefault, setUiCollapsedDefault] = useState(false);
  const [uiWishText, setUiWishText] = useState('');
  const [uiGenerating, setUiGenerating] = useState(false);
  const [selectedRegexIdx, setSelectedRegexIdx] = useState(0);
  const [mockPresetId, setMockPresetId] = useState<MockSnapshotPresetId>('default');
  const [previewTheme, setPreviewTheme] = useState<'dark' | 'light'>(theme);
  const [sandboxActionLog, setSandboxActionLog] = useState<string>('');

  // Legacy Reforger state
  const [reforgeGuardrails, setReforgeGuardrails] = useState(true);
  const [reforgeMode, setReforgeMode] = useState<'keep-structure' | 'add-mvu-core' | 'add-ejs-mvu-ui'>(
    'add-ejs-mvu-ui',
  );
  const [reforgeTheme, setReforgeTheme] = useState<UiForgeThemeId>('cyber-glitch');
  const [lastReforgeLog, setLastReforgeLog] = useState<string[]>([]);

  // Smoke Test state
  const [smokeRunning, setSmokeRunning] = useState(false);
  const [smokeResult, setSmokeResult] = useState<{
    liveLlmUsed: boolean;
    rounds: Array<{
      round: number;
      userInput: string;
      assembledTokens: number;
      triggeredLoreCount: number;
      assistantReply: string;
      mvuPatchesApplied: number;
      hudRendered: boolean;
      historyStrippedCleanly: boolean;
      godmodWarning: boolean;
    }>;
    finalStructuredVariables: Record<string, unknown>;
    ejsAfter3Rounds: Array<{ entryId: string; title: string; compiledText: string }>;
  } | null>(null);

  useEffect(() => {
    setPreviewTheme(theme);
  }, [theme]);

  // Sync when user selects another non-workshop card from outside
  useEffect(() => {
    if (activeCard && activeCard.id !== CARDMAKER_WORKSHOP_ID && activeCard.id !== draftCard.id) {
      const cloned = deepClone(activeCard);
      setDraftCard(cloned);
      setGreetingPatches(getCardGreetingPatches(cloned));
      setMvuJsonText(
        JSON.stringify(cloned.initVariables || cloned.extensions?.mvu_init || { stat_data: {} }, null, 2),
      );
      setMvuJsonError(null);
      setActiveGreetingIdx(0);
      setSelectedLoreIdx(0);
      setSelectedRegexIdx(0);
      setDirty(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCard?.id]);

  const masters = useMemo(() => listWorkshopMasters(), []);
  const activeMaster = useMemo(() => getWorkshopMaster(masterId), [masterId]);

  const updateDraft = (updater: (prev: CharacterCard) => CharacterCard) => {
    setDraftCard((prev) => {
      const next = updater(prev);
      return next;
    });
    setDirty(true);
  };

  // Live Radar, DryRun, Mock Snapshots & Portability Audit
  const varRadar = useMemo(() => analyzeCardVariables(draftCard), [draftCard]);
  const mockSnapshots = useMemo(() => buildMockSnapshotsForCard(draftCard), [draftCard]);
  const activeMock = useMemo(
    () => mockSnapshots.find((m) => m.id === mockPresetId) || mockSnapshots[0],
    [mockSnapshots, mockPresetId],
  );
  const dryRunResult = useMemo(
    () => dryRunCardLorebook(draftCard, activeMock?.structuredVariables),
    [draftCard, activeMock],
  );
  const legacyDiagnostics = useMemo(() => diagnoseLegacyCard(draftCard), [draftCard]);
  const portabilityChecks = useMemo(() => auditStPortability(draftCard), [draftCard]);

  const flashToast = (msg: string) => {
    setStatusToast(msg);
    setTimeout(() => {
      setStatusToast((cur) => (cur === msg ? '' : cur));
    }, 4200);
  };

  // Assemble final card with greeting patches & normalized extensions before saving/exporting
  const buildFinalizedCardForSave = (overrideId?: string, overrideName?: string): CharacterCard => {
    const withPatches = applyGreetingPatchesToCard(
      draftCard,
      greetingPatches,
      embedGreetingPatchSt,
    );
    const finalized = finalizeForgedCard({
      ...withPatches,
      id: overrideId || withPatches.id,
      name: overrideName || withPatches.name,
      avatarFile: overrideId ? `${overrideId}.png` : withPatches.avatarFile || `${withPatches.id}.png`,
    });
    return finalized;
  };

  const handleSave = async (switchToPlay = false) => {
    setSaving(true);
    try {
      const finalCard = buildFinalizedCardForSave();
      const saved = await onSaveCard(finalCard, {
        switchToPlay,
        rebuildStarterChat: true,
      });
      setDraftCard(deepClone(saved));
      setDirty(false);
      flashToast(
        switchToPlay
          ? `🚀 已保存《${saved.name}》并切换至试玩舞台`
          : `✅ 已保存《${saved.name}》（开场白与 MVU 初始树已同步）`,
      );
    } catch (err) {
      flashToast(`❌ 保存失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleExportV3Json = async () => {
    setSaving(true);
    try {
      const finalCard = buildFinalizedCardForSave();
      const saved = await onSaveCard(finalCard, { switchToPlay: false, rebuildStarterChat: false });
      setDraftCard(deepClone(saved));
      setDirty(false);
      const res = await bridgeClient.rpc<{ filePath: string; filename: string }>('card.exportToDisk', {
        cardId: saved.id,
        format: 'json',
      });
      setLastExportedPath(res.filePath);
      flashToast(`📦 已导出至 ${res.filePath}`);
    } catch {
      const finalCard = buildFinalizedCardForSave();
      const { v3 } = exportCardToV2AndV3(finalCard);
      downloadBlobFile(`${finalCard.name || 'character'}.v3.json`, JSON.stringify(v3, null, 2));
      flashToast('📦 已导出标准 Chara Card V3 JSON');
    } finally {
      setSaving(false);
    }
  };

  const handleExportV3Png = async () => {
    setSaving(true);
    try {
      const finalCard = buildFinalizedCardForSave();
      const saved = await onSaveCard(finalCard, { switchToPlay: false, rebuildStarterChat: true });
      setDraftCard(deepClone(saved));
      setDirty(false);
      const res = await bridgeClient.rpc<{ filePath: string; filename: string }>('card.exportToDisk', {
        cardId: saved.id,
        format: 'png',
      });
      setLastExportedPath(res.filePath);
      flashToast(`🖼️ 已导出至 ${res.filePath}`);
    } catch (err) {
      flashToast(`❌ 导出失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleLoadCardIntoForge = (target: CharacterCard) => {
    const cloned = deepClone(target);
    setDraftCard(cloned);
    setGreetingPatches(getCardGreetingPatches(cloned));
    setMvuJsonText(
      JSON.stringify(cloned.initVariables || cloned.extensions?.mvu_init || { stat_data: {} }, null, 2),
    );
    setMvuJsonError(null);
    setActiveGreetingIdx(0);
    setSelectedLoreIdx(0);
    setSelectedRegexIdx(0);
    setDirty(false);
    onSelectCard(target.id);
  };

  const handleCreateNewBlank = (tplId: CardTemplateId) => {
    const fresh = createFreshBlankCard(tplId, '新锻造角色');
    setDraftCard(fresh);
    setGreetingPatches({});
    setMvuJsonText(JSON.stringify(fresh.initVariables || { stat_data: {} }, null, 2));
    setMvuJsonError(null);
    setActiveGreetingIdx(0);
    setSelectedLoreIdx(0);
    setSelectedRegexIdx(0);
    setDirty(true);
    flashToast(`🧱 已按「${tplId}」骨架创建新卡胚，可直接微调或许愿覆盖`);
  };

  // --- Wish Forge Actions ---
  const handleRunDirectAiWish = async () => {
    if (!wishPrompt.trim()) {
      flashToast('⚠️ 先写两句你的角色脑洞、XP 或设定方向吧！');
      return;
    }
    setWishGenerating(true);
    try {
      const res = await bridgeClient.rpc<{
        mode: 'ok' | 'host-bridge-required';
        masterName?: string;
        masterComment?: string;
        message?: string;
        draft?: Record<string, unknown>;
      }>('forge.aiAssist', {
        kind: 'wish-card',
        masterId,
        templateId: wishBranch,
        uiThemeId: wishTheme,
        prompt: wishPrompt,
        connectionId: selectedLlmConnId,
      });

      if (res.mode === 'host-bridge-required') {
        flashToast('💬 当前为 AGY 原生桥接端点，正为你切入工坊与主理人直接共创！');
        await onJumpToWorkshopChat(masterId, wishBranch, wishPrompt);
        return;
      }

      if (res.draft) {
        const compiled = compileWorkshopDraftToCard(res.draft, null);
        setDraftCard(compiled);
        setGreetingPatches(getCardGreetingPatches(compiled));
        setMvuJsonText(JSON.stringify(compiled.initVariables || { stat_data: {} }, null, 2));
        setDirty(true);
        setTab('prose');
        flashToast(
          `✨ ${res.masterName || activeMaster.shortName}已起胚完成${res.masterComment ? `：“${res.masterComment.slice(0, 42)}”` : '！'}`,
        );
      }
    } catch (err) {
      flashToast(`❌ 许愿生成异常: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setWishGenerating(false);
    }
  };

  // --- MVU Tree Helpers ---
  const statRootObj: Record<string, unknown> = useMemo(() => {
    const raw = isPlainObject(draftCard.initVariables)
      ? draftCard.initVariables
      : isPlainObject(draftCard.extensions?.mvu_init)
        ? (draftCard.extensions!.mvu_init as Record<string, unknown>)
        : {};
    return isPlainObject(raw.stat_data)
      ? (raw.stat_data as Record<string, unknown>)
      : raw;
  }, [draftCard.initVariables, draftCard.extensions]);

  const commitStatRoot = (nextStatRoot: Record<string, unknown>) => {
    const wrapped = Object.keys(nextStatRoot).length > 0 ? { stat_data: nextStatRoot } : undefined;
    setMvuJsonText(JSON.stringify(wrapped || { stat_data: {} }, null, 2));
    setMvuJsonError(null);
    updateDraft((prev) => ({
      ...prev,
      initVariables: wrapped,
      extensions: {
        ...(prev.extensions || {}),
        ...(wrapped ? { mvu_init: wrapped } : { mvu_init: undefined }),
      },
    }));
  };

  const parseSmartScalar = (raw: string): unknown => {
    const t = raw.trim();
    if (t === 'true') return true;
    if (t === 'false') return false;
    if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
    if ((t.startsWith('[') && t.endsWith(']')) || (t.startsWith('{') && t.endsWith('}'))) {
      try {
        return JSON.parse(t);
      } catch {
        return raw;
      }
    }
    return raw;
  };

  const handleAutoFixMissingMvuPaths = () => {
    if (varRadar.brokenReferences.length === 0) return;
    const nextRoot = deepClone(statRootObj);
    for (const br of varRadar.brokenReferences) {
      const shortPath = br.normalizedStatPath;
      if (!shortPath) continue;
      setByPath(nextRoot, shortPath, /好感|度|值|力|率|数|hp|mp|affection/i.test(shortPath) ? 30 : '初始状态');
    }
    commitStatRoot(nextRoot);
    flashToast(`🔧 已自动在 mvu_init 中补齐 ${varRadar.brokenReferences.length} 处缺失变量路径！`);
  };

  // --- UI Forge Helpers ---
  const handleApplyUiForgePreset = (presetTheme: UiForgeThemeId = uiThemeId) => {
    const html = buildUiForgeHtml({
      themeId: presetTheme,
      tagName: uiTagName,
      title: uiTitle.trim() || `${draftCard.name || '{{char}}'} · 状态面板`,
      collapsibleDefaultCollapsed: uiCollapsedDefault,
    });
    const pair = buildUiForgeRegexPair({
      tagName: uiTagName,
      html,
      scriptLabel: `${draftCard.name || '角色'} 状态栏 (${presetTheme})`,
    });
    const cleanTag = uiTagName.replace(/[^A-Za-z0-9_-]/g, '') || 'status-hud';
    const tagRe = new RegExp(`<${cleanTag}\\b`, 'i');

    updateDraft((prev) => {
      const others = (prev.regexScripts || []).filter(
        (r) =>
          !r.id.startsWith(`rx-uiforge-${cleanTag}-`) &&
          r.id !== 'rx-tpl-mvu-hud-display' &&
          r.id !== 'rx-tpl-mvu-hud-strip',
      );
      const nextFirst = tagRe.test(prev.firstMes)
        ? prev.firstMes
        : `${prev.firstMes.trimEnd()}\n<${cleanTag} />`;
      const nextAlts = prev.alternateGreetings.map((g) =>
        g.trim() && !tagRe.test(g) ? `${g.trimEnd()}\n<${cleanTag} />` : g,
      );
      return {
        ...prev,
        firstMes: nextFirst,
        alternateGreetings: nextAlts,
        regexScripts: [...pair, ...others],
      };
    });
    setSelectedRegexIdx(0);
    flashToast(`🎨 已铸入「${presetTheme}」双端兼容正则前端三件套！`);
  };

  const handleAiWishUi = async () => {
    if (!uiWishText.trim()) {
      flashToast('⚠️ 先输入你想要的卡面前端视觉风格或交互功能！');
      return;
    }
    setUiGenerating(true);
    try {
      const res = await bridgeClient.rpc<{
        mode: 'ok' | 'host-bridge-required';
        html?: string;
        message?: string;
      }>('forge.aiAssist', {
        kind: 'wish-ui',
        masterId,
        uiThemeId,
        prompt: uiWishText,
        currentCard: draftCard,
        connectionId: selectedLlmConnId,
      });
      if (res.mode === 'host-bridge-required') {
        flashToast('💬 当前为 AGY 原生桥接端点，先套用自适应主题，可切工坊让零奈手搓定制动效！');
        handleApplyUiForgePreset(uiThemeId);
        return;
      }
      if (res.html) {
        const pair = buildUiForgeRegexPair({
          tagName: uiTagName,
          html: res.html,
          scriptLabel: `${draftCard.name || '角色'} 许愿定制前端`,
        });
        const cleanTag = uiTagName.replace(/[^A-Za-z0-9_-]/g, '') || 'status-hud';
        updateDraft((prev) => ({
          ...prev,
          regexScripts: [
            ...pair,
            ...(prev.regexScripts || []).filter((r) => !r.id.startsWith(`rx-uiforge-${cleanTag}-`)),
          ],
        }));
        setSelectedRegexIdx(0);
        flashToast('✨ 定制 <tavern-card> 前端已生成并注入右侧实时沙盒！');
      }
    } catch (err) {
      flashToast(`❌ 前端生成失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setUiGenerating(false);
    }
  };

  // Extract live preview HTML for UI Forge Sandbox
  const previewSampleInput = `这里是正文叙事预览段落……\n<${uiTagName.replace(/[^A-Za-z0-9_-]/g, '') || 'status-hud'} />`;
  const renderedUiSegments = useMemo(
    () =>
      extractRenderedSegments(previewSampleInput, {
        depth: 0,
        role: 'assistant',
        scripts: draftCard.regexScripts || [],
        macroCtx: {
          charName: draftCard.name || '角色',
          userName: '旅人',
        },
      }),
    [previewSampleInput, draftCard.regexScripts, draftCard.name],
  );
  const firstCardHtmlSeg =
    renderedUiSegments.segments.find((s) => s.kind === 'card')?.content || '';

  // --- Legacy Reforger Action ---
  const handleRunLegacyReforge = async (saveAsCopy: boolean) => {
    const { upgradedCard, appliedActions } = reforgeLegacyCard(draftCard, {
      addAntiOocGuardrails: reforgeGuardrails,
      upgradeMode: reforgeMode,
      uiThemeId: reforgeTheme,
    });
    setLastReforgeLog(appliedActions);

    if (saveAsCopy) {
      const newId = `card-reforged-${makeUuid().slice(0, 8)}`;
      const copyCard: CharacterCard = {
        ...upgradedCard,
        id: newId,
        name: `${upgradedCard.name} · 现代化改造版`,
        avatarFile: `${newId}.png`,
      };
      const saved = await onSaveCard(copyCard, { switchToPlay: false, rebuildStarterChat: true });
      handleLoadCardIntoForge(saved);
      flashToast(`🩺 已另存为新卡《${saved.name}》，原老卡毫发无损！`);
    } else {
      setDraftCard(upgradedCard);
      setMvuJsonText(
        JSON.stringify(upgradedCard.initVariables || { stat_data: {} }, null, 2),
      );
      setDirty(true);
      flashToast(`⚡ 已完成 ${appliedActions.length} 项老卡现代化手术（满意后点右上角保存）`);
    }
  };

  // --- Auto-Polyfill TavernBridge -> ST TavernHelper.triggerSlash ---
  const handleInjectStDualBridgePolyfill = () => {
    const polyfillSnippet = `<script>(function(){if(!window.TavernBridge&&window.TavernHelper){window.TavernBridge={sendReply:function(t){window.TavernHelper.triggerSlash('/send '+t+' | /trigger');},roll:function(){return Math.floor(Math.random()*20)+1;}};}})();</script>\n`;
    updateDraft((prev) => ({
      ...prev,
      regexScripts: (prev.regexScripts || []).map((r) => {
        if (
          !r.disabled &&
          r.replaceString.includes('TavernBridge.') &&
          !r.replaceString.includes('TavernHelper.triggerSlash')
        ) {
          const nextReplace = r.replaceString.includes('<tavern-card>')
            ? r.replaceString.replace('<tavern-card>', `<tavern-card>\n${polyfillSnippet}`)
            : `${polyfillSnippet}${r.replaceString}`;
          return { ...r, replaceString: nextReplace };
        }
        return r;
      }),
    }));
    flashToast('✅ 已为全部前端正则注入原版 SillyTavern 酒馆助手回退桥接补丁！');
  };

  // --- 3-Turn Smoke Runner ---
  const handleRunSmokeTest = async (liveLlm: boolean) => {
    setSmokeRunning(true);
    try {
      const cardForSmoke = buildFinalizedCardForSave();
      const res = await bridgeClient.rpc<NonNullable<typeof smokeResult>>('forge.smokeTest', {
        card: cardForSmoke,
        liveLlm,
        connectionId: selectedLlmConnId,
      });
      setSmokeResult(res);
      flashToast(
        res.liveLlmUsed
          ? '🤖 真实大模型 3 轮陪练冒烟测试已完成！'
          : '⚡ 毫秒级 3 轮管线与 MVU/EJS/正则冒烟校验已完成！',
      );
    } catch (err) {
      flashToast(`❌ 冒烟测试失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSmokeRunning(false);
    }
  };

  // Greeting helpers
  const allGreetings = [draftCard.firstMes, ...draftCard.alternateGreetings];
  const currentGreetingText = allGreetings[activeGreetingIdx] ?? '';
  const currentGreetingPatch = greetingPatches[String(activeGreetingIdx)] || {};

  const setGreetingAtIndex = (idx: number, text: string) => {
    if (idx === 0) {
      updateDraft((p) => ({ ...p, firstMes: text }));
    } else {
      updateDraft((p) => {
        const alts = [...p.alternateGreetings];
        alts[idx - 1] = text;
        return { ...p, alternateGreetings: alts };
      });
    }
  };

  const currentLoreEntries = draftCard.characterBook?.entries || [];
  const activeLoreEntry: LorebookEntry | null = currentLoreEntries[selectedLoreIdx] || null;
  const activeDryRunEntry = activeLoreEntry
    ? dryRunResult.entries.find((e) => e.entryId === activeLoreEntry.id)
    : null;

  const ensureCharBook = (prev: CharacterCard) =>
    prev.characterBook ||
    normalizeLorebook(
      { name: `${prev.name || '角色'} · 专属世界书`, entries: [] },
      `${prev.name || '角色'} · 专属世界书`,
      `charbook-${prev.id}`,
    );

  return (
    <div className="forge-root">
      {/* 1. Studio Header */}
      <div className="forge-header">
        <div className="forge-header-left">
          <strong style={{ fontSize: 13.5, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            ⚒️ 当前打磨：
          </strong>
          <select
            value={editableCards.some((c) => c.id === draftCard.id) ? draftCard.id : '__unsaved__'}
            onChange={(e) => {
              const val = e.target.value;
              const found = editableCards.find((c) => c.id === val);
              if (found) handleLoadCardIntoForge(found);
            }}
            style={{ maxWidth: 210, fontWeight: 600 }}
          >
            {!editableCards.some((c) => c.id === draftCard.id) && (
              <option value="__unsaved__">✨ {draftCard.name} (未入库新胚)</option>
            )}
            {editableCards.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.specVersion.toUpperCase()})
              </option>
            ))}
          </select>

          <button
            className="btn btn-xs"
            onClick={() => handleCreateNewBlank('mvu-rpg-hud')}
            title="新建一张空白满配角色卡胚"
          >
            <Plus size={12} /> 新卡胚
          </button>

          <input
            ref={importInputRef}
            type="file"
            accept=".png,.json,image/png,application/json"
            style={{ display: 'none' }}
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              const imported = await onImportCardFile(f);
              if (imported) {
                handleLoadCardIntoForge(imported);
                flashToast(`📥 已导入《${imported.name}》！可直接改源码、去「老卡急诊」加前端，或点右上送工坊精修`);
              }
            }}
          />
          <button
            className="btn btn-xs"
            onClick={() => importInputRef.current?.click()}
            title="导入在别处下载的 V2/V3 .png 或 .json 角色卡进来修改或送工坊深化"
          >
            <Upload size={12} /> 导入外部卡
          </button>

          <span className="forge-badge" title="常驻人设 + 对话样本 + 常驻蓝灯世界书 Token 估算">
            📏 常驻 ~{dryRunResult.cardBaseTokens.totalPermanent} Tok
          </span>

          <button
            type="button"
            className={`forge-badge ${varRadar.brokenReferences.length > 0 ? 'warn' : 'ok'}`}
            onClick={() => setTab('mvu-lore')}
            style={{ cursor: 'pointer' }}
            title="点击查看 MVU 变量树与跨字段引用断链雷达"
          >
            {varRadar.brokenReferences.length > 0
              ? `⚠️ ${varRadar.brokenReferences.length} 处变量断链`
              : `🟢 变量对齐 (${varRadar.definedPaths.length})`}
          </button>

          <button
            type="button"
            className={`forge-badge ${portabilityChecks.every((c) => c.ok) ? 'ok' : 'warn'}`}
            onClick={() => setTab('qa-smoke')}
            style={{ cursor: 'pointer' }}
          >
            {portabilityChecks.every((c) => c.ok) ? '✅ 原版 ST 双向兼容' : '🔎 兼容质检提醒'}
          </button>
        </div>

        <div className="forge-header-right">
          {statusToast && (
            <span style={{ fontSize: 11.5, color: 'var(--accent)', fontWeight: 600, maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={statusToast}>
              {statusToast}
            </span>
          )}
          {lastExportedPath && (
            <button
              type="button"
              className="btn btn-xs"
              style={{ borderColor: 'var(--success)', color: 'var(--success)' }}
              onClick={() => void bridgeClient.rpc('card.revealFile', { filePath: lastExportedPath })}
              title={`在资源管理器中定位：${lastExportedPath}`}
            >
              <FolderOpen size={12} /> 打开导出文件夹
            </button>
          )}
          <button className="btn btn-xs" onClick={() => void handleExportV3Json()} title="导出标准 V3 JSON 到本地 Downloads/AgyTavern导出的角色卡">
            <Download size={12} /> JSON
          </button>
          <button className="btn btn-xs" onClick={() => void handleExportV3Png()} title="导出内嵌 V2/V3 数据的标准角色卡 PNG">
            <Download size={12} /> V3 PNG
          </button>
          <button
            className="btn btn-xs"
            disabled={saving}
            onClick={() => void handleSave(false)}
          >
            <Save size={12} /> {dirty ? '保存修改 *' : '已保存'}
          </button>
          <button
            className="btn btn-xs btn-primary"
            disabled={saving}
            onClick={() => void handleSave(true)}
          >
            <Play size={12} /> 保存并开聊试玩
          </button>
        </div>
      </div>

      {/* 2. Four-Seat Bishoujo + Siqi Master Switcher Bar */}
      <div className="forge-masters-strip">
        <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', flexShrink: 0 }}>
          👯 坐镇制卡主理人：
        </span>
        {masters.map((m) => (
          <button
            key={m.id}
            type="button"
            className={`forge-master-pill ${masterId === m.id ? 'active' : ''}`}
            onClick={() => setMasterId(m.id)}
            title={`${m.name}（${m.title}）— ${m.tagline}`}
          >
            <img src={m.avatarDataUrl} alt={m.shortName} className="forge-master-ava" />
            <span>{m.shortName}</span>
            <span style={{ fontSize: 10.5, opacity: 0.78 }}>{m.badge}</span>
          </button>
        ))}
        <button
          type="button"
          className="btn btn-xs"
          style={{ marginLeft: 'auto' }}
          onClick={() =>
            void onJumpToWorkshopChat(
              masterId,
              wishBranch,
              wishPrompt || `请基于当前已载入的《${draftCard.name}》设定继续深化打磨。`,
              buildFinalizedCardForSave(),
            )
          }
          title="将当前卡片完整灌回织梦工坊蓝图，让选中的主理人继续深化或改写"
        >
          <HeartHandshake size={12} /> 把《{draftCard.name}》送工坊找「{activeMaster.shortName}」深化
        </button>
      </div>

      {/* 3. Six Chamber Sub-Navigation */}
      <div className="forge-nav">
        <button
          className={`forge-nav-tab ${tab === 'wish' ? 'active' : ''}`}
          onClick={() => setTab('wish')}
        >
          <Sparkles size={14} /> 许愿式写卡 (三分支)
        </button>
        <button
          className={`forge-nav-tab ${tab === 'prose' ? 'active' : ''}`}
          onClick={() => setTab('prose')}
        >
          <Code2 size={14} /> 人设源码 &amp; 开场差分矩阵
        </button>
        <button
          className={`forge-nav-tab ${tab === 'mvu-lore' ? 'active' : ''}`}
          onClick={() => setTab('mvu-lore')}
        >
          <Layers size={14} /> MVU 变量树 &amp; EJS 世界书
          {varRadar.brokenReferences.length > 0 && (
            <span className="forge-badge warn">{varRadar.brokenReferences.length}</span>
          )}
        </button>
        <button
          className={`forge-nav-tab ${tab === 'ui-forge' ? 'active' : ''}`}
          onClick={() => setTab('ui-forge')}
        >
          <Palette size={14} /> 许愿前端锻造炉 ({draftCard.regexScripts.length})
        </button>
        <button
          className={`forge-nav-tab ${tab === 'reforge' ? 'active' : ''}`}
          onClick={() => setTab('reforge')}
        >
          <Stethoscope size={14} /> 老卡急诊改造舱
          {legacyDiagnostics.filter((d) => d.severity !== 'info').length > 0 && (
            <span className="forge-badge warn">
              {legacyDiagnostics.filter((d) => d.severity !== 'info').length}
            </span>
          )}
        </button>
        <button
          className={`forge-nav-tab ${tab === 'qa-smoke' ? 'active' : ''}`}
          onClick={() => setTab('qa-smoke')}
        >
          <FlaskConical size={14} /> 双端兼容 &amp; 三轮冒烟
        </button>
      </div>

      {/* 4. Main Chamber Body */}
      <div className="forge-body">
        {/* ==================== CHAMBER 1: WISH FORGE ==================== */}
        {tab === 'wish' && (
          <div>
            <div className="forge-master-hero">
              <img
                src={activeMaster.avatarDataUrl}
                alt={activeMaster.name}
                className="forge-master-hero-ava"
                style={{ borderColor: activeMaster.accentColor }}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 14 }}>{activeMaster.name}</strong>
                  <span className="forge-badge">{activeMaster.title}</span>
                  {activeMaster.specialtyTags.map((tg) => (
                    <span key={tg} className="forge-badge">
                      #{tg}
                    </span>
                  ))}
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 4 }}>
                  {activeMaster.tagline}
                </div>
              </div>
            </div>

            <div className="forge-card">
              <div className="forge-card-head">
                <div className="forge-card-title">1️⃣ 选择许愿写卡分支路线</div>
              </div>
              <div className="forge-branch-grid">
                <button
                  type="button"
                  className={`forge-branch-box ${wishBranch === 'narrative-v3' ? 'active' : ''}`}
                  onClick={() => setWishBranch('narrative-v3')}
                >
                  <div style={{ fontWeight: 700, marginBottom: 4 }}>📜 分支一：纯文字沉浸 V3</div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    零变量干扰、零花哨弹窗。专注高张力人物骨相、口癖对话样本、差分开场白与 @D1 防抢话铁律。
                  </div>
                </button>

                <button
                  type="button"
                  className={`forge-branch-box ${wishBranch === 'mvu-core' ? 'active' : ''}`}
                  onClick={() => setWishBranch('mvu-core')}
                >
                  <div style={{ fontWeight: 700, marginBottom: 4 }}>🧮 分支二：纯 MVU 逻辑账本</div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    后台静默维护 stat_data（好感/线索锁/背包/秘密）并自动剥离历史指令，保持纯净文字阅读界面。
                  </div>
                </button>

                <button
                  type="button"
                  className={`forge-branch-box ${wishBranch === 'mvu-rpg-hud' ? 'active' : ''}`}
                  onClick={() => setWishBranch('mvu-rpg-hud')}
                >
                  <div style={{ fontWeight: 700, marginBottom: 4 }}>⚡ 分支三：EJS + MVU + 前端满配</div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    MVU 动态记账 + EJS 按好感/阶段解锁隐藏世界书（防开局剧透）+ 双端兼容正则交互前端！
                  </div>
                </button>

                <button
                  type="button"
                  className={`forge-branch-box ${wishBranch === 'world-sim-ensemble' ? 'active' : ''}`}
                  onClick={() => setWishBranch('world-sim-ensemble')}
                >
                  <div style={{ fontWeight: 700, marginBottom: 4 }}>🌍 扩展分支：多角色群像箱庭</div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    GM 群像导演规范 + 势力声望 / 区域时钟 / 局势紧张度 + 1d100 事件检定沙盒面板。
                  </div>
                </button>
              </div>

              {wishBranch === 'mvu-rpg-hud' && (
                <div style={{ marginBottom: 12 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                    🎨 选择配套正则前端视觉主题（原版 ST 酒馆助手 &amp; AgyTavern 双端原生支持）：
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {UI_FORGE_THEMES.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        className={`btn btn-xs ${wishTheme === t.id ? 'btn-primary' : ''}`}
                        onClick={() => setWishTheme(t.id)}
                        title={t.description}
                      >
                        {t.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="forge-card-head" style={{ marginTop: 8 }}>
                <div className="forge-card-title">
                  2️⃣ 输入你的许愿脑洞（支持任意题材、反差锚点、XP 张力或世界观）
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>直连端点：</span>
                  <select
                    value={selectedLlmConnId}
                    onChange={(e) => setSelectedLlmConnId(e.target.value)}
                    style={{ fontSize: 11.5, padding: '3px 6px' }}
                  >
                    {connections.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.model})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <textarea
                rows={4}
                style={{ width: '100%', marginBottom: 10 }}
                placeholder={`把零散灵感甩给${activeMaster.shortName}吧！例如：\n“做一个表面禁欲守规矩的审判庭女执行官，私下却有重度甜食瘾和怕黑毛病；开局在暴雨夜押送{{user}}途中断桥被困同一间废弃礼拜堂，好感度过60解锁她当年放走{{user}}的秘密档案。”`}
                value={wishPrompt}
                onChange={(e) => setWishPrompt(e.target.value)}
              />

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={wishGenerating}
                  onClick={() => void handleRunDirectAiWish()}
                >
                  <Wand2 size={14} />
                  {wishGenerating
                    ? `⏳ ${activeMaster.shortName}正在全力起胚...`
                    : `⚡ 让「${activeMaster.shortName}」一键生成全套卡胚`}
                </button>

                <button
                  type="button"
                  className="btn"
                  onClick={() => void onJumpToWorkshopChat(masterId, wishBranch, wishPrompt)}
                >
                  <HeartHandshake size={14} /> 💬 切去工坊聊天室与「{activeMaster.shortName}」多轮共创
                </button>

                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    handleCreateNewBlank(wishBranch);
                    setTab('prose');
                  }}
                >
                  <Code2 size={14} /> 🧱 直接套用「{wishBranch}」骨架进入代码手扣台
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== CHAMBER 2: OLD-SCHOOL PROSE & GREETING MATRIX ==================== */}
        {tab === 'prose' && (
          <div className="forge-split">
            {/* Left: Core Prose Fields with CodeMirror 6 */}
            <div>
              <div className="forge-card">
                <div className="forge-card-head">
                  <div className="forge-card-title">🪪 基础元数据 &amp; 角色骨相 (CodeMirror 高亮)</div>
                  <span className="forge-badge">
                    输入 {'{{'} 或 stat_data. 自动补全
                  </span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 10 }}>
                  <div>
                    <label className="field-label">角色名称 ({'{{char}}'})</label>
                    <input
                      style={{ width: '100%' }}
                      value={draftCard.name}
                      onChange={(e) => updateDraft((p) => ({ ...p, name: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="field-label">标签 (逗号分隔)</label>
                    <input
                      style={{ width: '100%' }}
                      value={draftCard.tags.join(', ')}
                      onChange={(e) =>
                        updateDraft((p) => ({
                          ...p,
                          tags: e.target.value
                            .split(/[,，]/)
                            .map((s) => s.trim())
                            .filter(Boolean),
                        }))
                      }
                    />
                  </div>
                </div>

                <div style={{ marginBottom: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                    <label className="field-label">角色设定 (Description)</label>
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                      {estimateTokens(draftCard.description)} Tokens
                    </span>
                  </div>
                  <TavernCodeEditor
                    value={draftCard.description}
                    onChange={(v) => updateDraft((p) => ({ ...p, description: v }))}
                    mode="tavern-prose"
                    theme={theme}
                    minHeight={150}
                    maxHeight={280}
                    definedVariablePaths={varRadar.definedPaths}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 10 }}>
                  <div>
                    <label className="field-label">
                      性格摘要 (Personality · {estimateTokens(draftCard.personality)} Tok)
                    </label>
                    <TavernCodeEditor
                      value={draftCard.personality}
                      onChange={(v) => updateDraft((p) => ({ ...p, personality: v }))}
                      mode="tavern-prose"
                      theme={theme}
                      minHeight={85}
                      maxHeight={160}
                      showLineNumbers={false}
                      definedVariablePaths={varRadar.definedPaths}
                    />
                  </div>
                  <div>
                    <label className="field-label">
                      场景锚点 (Scenario · {estimateTokens(draftCard.scenario)} Tok)
                    </label>
                    <TavernCodeEditor
                      value={draftCard.scenario}
                      onChange={(v) => updateDraft((p) => ({ ...p, scenario: v }))}
                      mode="tavern-prose"
                      theme={theme}
                      minHeight={85}
                      maxHeight={160}
                      showLineNumbers={false}
                      definedVariablePaths={varRadar.definedPaths}
                    />
                  </div>
                </div>

                <div style={{ marginBottom: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                    <label className="field-label">对话语感校准样本 (mes_example · &lt;START&gt;)</label>
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                      {estimateTokens(draftCard.mesExample)} Tokens
                    </span>
                  </div>
                  <TavernCodeEditor
                    value={draftCard.mesExample}
                    onChange={(v) => updateDraft((p) => ({ ...p, mesExample: v }))}
                    mode="tavern-prose"
                    theme={theme}
                    minHeight={105}
                    maxHeight={200}
                    definedVariablePaths={varRadar.definedPaths}
                  />
                </div>

                <div style={{ marginBottom: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <label className="field-label">贴底深度护栏 (@D Depth Prompt · 专防抢话与OOC)</label>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <span style={{ fontSize: 11 }}>深度 @D</span>
                      <input
                        type="number"
                        min={0}
                        max={12}
                        style={{ width: 52, padding: '2px 5px', fontSize: 11.5 }}
                        value={draftCard.depthPrompt?.depth ?? 1}
                        onChange={(e) =>
                          updateDraft((p) => ({
                            ...p,
                            depthPrompt: {
                              ...(p.depthPrompt || { prompt: '', role: 'system' }),
                              depth: Number(e.target.value) || 0,
                            },
                          }))
                        }
                      />
                    </div>
                  </div>
                  <TavernCodeEditor
                    value={draftCard.depthPrompt?.prompt || ''}
                    onChange={(v) =>
                      updateDraft((p) => ({
                        ...p,
                        depthPrompt: {
                          prompt: v,
                          depth: p.depthPrompt?.depth ?? 1,
                          role: p.depthPrompt?.role ?? 'system',
                        },
                      }))
                    }
                    mode="tavern-prose"
                    theme={theme}
                    minHeight={72}
                    maxHeight={140}
                    showLineNumbers={false}
                    definedVariablePaths={varRadar.definedPaths}
                  />
                </div>
              </div>
            </div>

            {/* Right: Multi-Greeting + Variable Patch Matrix */}
            <div>
              <div className="forge-card">
                <div className="forge-card-head">
                  <div className="forge-card-title">🎬 多开场白 × 世界线初始变量差分矩阵</div>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => {
                      const nextIdx = draftCard.alternateGreetings.length + 1;
                      updateDraft((p) => ({
                        ...p,
                        alternateGreetings: [
                          ...p.alternateGreetings,
                          `【差分开场白 #${nextIdx}】写下另一条世界线的开局情境……`,
                        ],
                      }));
                      setActiveGreetingIdx(nextIdx);
                    }}
                  >
                    <Plus size={12} /> 新增差分开场
                  </button>
                </div>

                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 10 }}>
                  {allGreetings.map((_, idx) => {
                    const hasPatch =
                      greetingPatches[String(idx)] &&
                      Object.keys(greetingPatches[String(idx)]).length > 0;
                    return (
                      <button
                        key={idx}
                        type="button"
                        className={`btn btn-xs ${activeGreetingIdx === idx ? 'btn-primary' : ''}`}
                        onClick={() => setActiveGreetingIdx(idx)}
                      >
                        {idx === 0 ? '主开场 (#0)' : `分支 #${idx}`}
                        {hasPatch ? ' ⚡已绑变量' : ''}
                      </button>
                    );
                  })}
                  {activeGreetingIdx > 0 && (
                    <button
                      type="button"
                      className="btn btn-xs btn-danger"
                      onClick={() => {
                        const rmIdx = activeGreetingIdx - 1;
                        updateDraft((p) => ({
                          ...p,
                          alternateGreetings: p.alternateGreetings.filter((_, i) => i !== rmIdx),
                        }));
                        setActiveGreetingIdx(Math.max(0, activeGreetingIdx - 1));
                      }}
                    >
                      <Trash2 size={12} /> 删除当前分支
                    </button>
                  )}
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>
                    {activeGreetingIdx === 0 ? '主开场白 (first_mes)' : `备选开场白 #${activeGreetingIdx}`}
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                    {estimateTokens(currentGreetingText)} Tokens
                  </span>
                </div>

                <TavernCodeEditor
                  value={currentGreetingText}
                  onChange={(v) => setGreetingAtIndex(activeGreetingIdx, v)}
                  mode="tavern-prose"
                  theme={theme}
                  minHeight={210}
                  maxHeight={340}
                  definedVariablePaths={varRadar.definedPaths}
                />

                {/* Greeting-Bound MVU Override Matrix */}
                <div
                  style={{
                    marginTop: 12,
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: 'var(--bg-tertiary)',
                    border: '1px solid var(--border-primary)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
                    <strong style={{ fontSize: 12 }}>
                      🌌 开场 #{activeGreetingIdx} 专属初始变量覆盖补丁
                    </strong>
                    <label style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={embedGreetingPatchSt}
                        onChange={(e) => setEmbedGreetingPatchSt(e.target.checked)}
                      />
                      同步内嵌静默 &lt;UpdateVariable&gt; (兼容原版 ST)
                    </label>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginBottom: 8 }}>
                    比如分支 #1 是「宿敌决裂重逢」，可在此单独把好感度覆写为 -25、地点覆写为「暴雨断桥」，切开场白即自动切换初始数值！
                  </div>

                  {Object.entries(currentGreetingPatch).map(([k, v]) => (
                    <div key={k} className="forge-kv-row">
                      <code style={{ fontSize: 11.5 }}>{k}</code>
                      <input
                        style={{ fontSize: 11.5, padding: '3px 6px' }}
                        value={typeof v === 'string' ? v : JSON.stringify(v)}
                        onChange={(e) => {
                          const nextVal = parseSmartScalar(e.target.value);
                          setGreetingPatches((prev) => ({
                            ...prev,
                            [String(activeGreetingIdx)]: {
                              ...(prev[String(activeGreetingIdx)] || {}),
                              [k]: nextVal,
                            },
                          }));
                          setDirty(true);
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-xs btn-danger"
                        onClick={() => {
                          setGreetingPatches((prev) => {
                            const copy = { ...(prev[String(activeGreetingIdx)] || {}) };
                            delete copy[k];
                            return { ...prev, [String(activeGreetingIdx)]: copy };
                          });
                          setDirty(true);
                        }}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  ))}

                  <div className="forge-kv-row" style={{ marginTop: 6 }}>
                    <input
                      list="forge-mvu-shortpaths"
                      placeholder="路径，如 角色.好感度"
                      style={{ fontSize: 11.5, padding: '4px 6px' }}
                      value={newPatchPath}
                      onChange={(e) => setNewPatchPath(e.target.value)}
                    />
                    <datalist id="forge-mvu-shortpaths">
                      {varRadar.definedShortPaths.map((sp) => (
                        <option key={sp} value={sp} />
                      ))}
                    </datalist>
                    <input
                      placeholder="覆盖值，如 -20 或 审讯室"
                      style={{ fontSize: 11.5, padding: '4px 6px' }}
                      value={newPatchVal}
                      onChange={(e) => setNewPatchVal(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => {
                        const cleanKey = newPatchPath.trim().replace(/^stat_data\./, '');
                        if (!cleanKey) return;
                        setGreetingPatches((prev) => ({
                          ...prev,
                          [String(activeGreetingIdx)]: {
                            ...(prev[String(activeGreetingIdx)] || {}),
                            [cleanKey]: parseSmartScalar(newPatchVal),
                          },
                        }));
                        setNewPatchPath('');
                        setNewPatchVal('');
                        setDirty(true);
                      }}
                    >
                      <Plus size={12} /> 添加覆盖
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ==================== CHAMBER 3: MVU VARIABLE TREE & EJS LOREBOOK ==================== */}
        {tab === 'mvu-lore' && (
          <div className="forge-split">
            {/* Left: MVU Variable Tree + Broken-Link Radar */}
            <div>
              <div className="forge-card">
                <div className="forge-card-head">
                  <div className="forge-card-title">🧮 MVU 初始变量树 (extensions.mvu_init)</div>
                  <div className="mode-switch-pill">
                    <button
                      type="button"
                      className={`mode-switch-btn ${mvuViewMode === 'tree' ? 'active' : ''}`}
                      onClick={() => setMvuViewMode('tree')}
                    >
                      🌳 树状微调表
                    </button>
                    <button
                      type="button"
                      className={`mode-switch-btn ${mvuViewMode === 'json' ? 'active' : ''}`}
                      onClick={() => {
                        setMvuJsonText(
                          JSON.stringify(
                            Object.keys(statRootObj).length ? { stat_data: statRootObj } : { stat_data: {} },
                            null,
                            2,
                          ),
                        );
                        setMvuViewMode('json');
                      }}
                    >
                      {'{ }'} JSON 高亮源码
                    </button>
                  </div>
                </div>

                {mvuViewMode === 'tree' ? (
                  <div>
                    {Object.keys(statRootObj).length === 0 && (
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 10 }}>
                        当前无 MVU 初始变量（纯文字模式）。点击下方可一键新增变量分组：
                      </div>
                    )}

                    {Object.entries(statRootObj).map(([groupName, groupVal]) => {
                      const isGroupObj = isPlainObject(groupVal);
                      return (
                        <div key={groupName} className="forge-tree-group">
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                            <strong style={{ fontSize: 12.5, color: 'var(--accent)' }}>
                              📂 stat_data.{groupName}
                            </strong>
                            <button
                              type="button"
                              className="btn btn-xs btn-danger"
                              onClick={() => {
                                const copy = { ...statRootObj };
                                delete copy[groupName];
                                commitStatRoot(copy);
                              }}
                            >
                              <Trash2 size={11} /> 删组
                            </button>
                          </div>

                          {isGroupObj ? (
                            <>
                              {Object.entries(groupVal as Record<string, unknown>).map(([fk, fv]) => (
                                <div key={fk} className="forge-kv-row">
                                  <span style={{ fontSize: 12 }}>{fk}</span>
                                  <input
                                    style={{ fontSize: 12, padding: '3px 6px' }}
                                    value={typeof fv === 'string' ? fv : JSON.stringify(fv)}
                                    onChange={(e) => {
                                      const nextRoot = deepClone(statRootObj);
                                      (nextRoot[groupName] as Record<string, unknown>)[fk] =
                                        parseSmartScalar(e.target.value);
                                      commitStatRoot(nextRoot);
                                    }}
                                  />
                                  <button
                                    type="button"
                                    className="btn btn-xs btn-danger"
                                    onClick={() => {
                                      const nextRoot = deepClone(statRootObj);
                                      delete (nextRoot[groupName] as Record<string, unknown>)[fk];
                                      commitStatRoot(nextRoot);
                                    }}
                                  >
                                    <Trash2 size={11} />
                                  </button>
                                </div>
                              ))}
                              <div className="forge-kv-row" style={{ marginTop: 6 }}>
                                <input
                                  placeholder="新字段名 (如 黑化值)"
                                  style={{ fontSize: 11.5, padding: '3px 6px' }}
                                  value={newFieldKeyByGroup[groupName] || ''}
                                  onChange={(e) =>
                                    setNewFieldKeyByGroup((p) => ({ ...p, [groupName]: e.target.value }))
                                  }
                                />
                                <input
                                  placeholder="初始值 (如 0 或 ['钥匙'])"
                                  style={{ fontSize: 11.5, padding: '3px 6px' }}
                                  value={newFieldValByGroup[groupName] || ''}
                                  onChange={(e) =>
                                    setNewFieldValByGroup((p) => ({ ...p, [groupName]: e.target.value }))
                                  }
                                />
                                <button
                                  type="button"
                                  className="btn btn-xs"
                                  onClick={() => {
                                    const k = (newFieldKeyByGroup[groupName] || '').trim();
                                    if (!k) return;
                                    const nextRoot = deepClone(statRootObj);
                                    (nextRoot[groupName] as Record<string, unknown>)[k] = parseSmartScalar(
                                      newFieldValByGroup[groupName] || '0',
                                    );
                                    commitStatRoot(nextRoot);
                                    setNewFieldKeyByGroup((p) => ({ ...p, [groupName]: '' }));
                                    setNewFieldValByGroup((p) => ({ ...p, [groupName]: '' }));
                                  }}
                                >
                                  <Plus size={11} /> 加字段
                                </button>
                              </div>
                            </>
                          ) : (
                            <input
                              style={{ width: '100%', fontSize: 12 }}
                              value={typeof groupVal === 'string' ? groupVal : JSON.stringify(groupVal)}
                              onChange={(e) => {
                                const nextRoot = { ...statRootObj, [groupName]: parseSmartScalar(e.target.value) };
                                commitStatRoot(nextRoot);
                              }}
                            />
                          )}
                        </div>
                      );
                    })}

                    <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                      <input
                        placeholder="新增分组名，如 角色 / 主角 / 世界"
                        style={{ flex: 1, fontSize: 12 }}
                        value={newMvuGroup}
                        onChange={(e) => setNewMvuGroup(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => {
                          const g = newMvuGroup.trim();
                          if (!g) return;
                          commitStatRoot({
                            ...statRootObj,
                            [g]: isPlainObject(statRootObj[g]) ? statRootObj[g] : { 好感度: 30 },
                          });
                          setNewMvuGroup('');
                        }}
                      >
                        <Plus size={12} /> 新增分组
                      </button>
                    </div>
                  </div>
                ) : (
                  <div>
                    <TavernCodeEditor
                      value={mvuJsonText}
                      onChange={(txt) => {
                        setMvuJsonText(txt);
                        try {
                          const parsed = JSON.parse(txt) as unknown;
                          if (isPlainObject(parsed)) {
                            const normalized = isPlainObject(parsed.stat_data)
                              ? parsed
                              : { stat_data: parsed };
                            setMvuJsonError(null);
                            updateDraft((p) => ({
                              ...p,
                              initVariables: normalized,
                              extensions: { ...(p.extensions || {}), mvu_init: normalized },
                            }));
                          }
                        } catch (err) {
                          setMvuJsonError(err instanceof Error ? err.message : 'JSON 语法有误');
                        }
                      }}
                      mode="json"
                      theme={theme}
                      minHeight={240}
                      maxHeight={380}
                    />
                    {mvuJsonError && (
                      <div style={{ color: 'var(--danger)', fontSize: 11.5, marginTop: 6 }}>
                        ⚠️ JSON 解析错误：{mvuJsonError}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Variable Broken-Link Radar Card */}
              <div className="forge-card">
                <div className="forge-card-head">
                  <div className="forge-card-title">📡 跨字段变量引用 &amp; 断链抓虫雷达</div>
                  {varRadar.brokenReferences.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-xs btn-primary"
                      onClick={handleAutoFixMissingMvuPaths}
                    >
                      🔧 一键在 mvu_init 补齐缺失字段
                    </button>
                  )}
                </div>

                {varRadar.brokenReferences.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--success)' }}>
                    ✅ 完美对齐！共扫描到 {varRadar.references.length} 处变量读取/修改，无任何拼写断链。
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {varRadar.brokenReferences.map((br, i) => (
                      <div
                        key={`${br.path}-${i}`}
                        style={{
                          fontSize: 12,
                          padding: '6px 8px',
                          borderRadius: 6,
                          background: 'rgba(251, 191, 36, 0.12)',
                          border: '1px solid rgba(251, 191, 36, 0.35)',
                        }}
                      >
                        ⚠️ <strong>{br.sourceLabel}</strong> 引用了未定义路径{' '}
                        <code>{br.path}</code>
                      </div>
                    ))}
                  </div>
                )}

                {varRadar.unusedPaths.length > 0 && (
                  <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)', marginTop: 8 }}>
                    💡 尚未在 EJS/前端显式引用的叶节点（仍可由 AI 自由读写）：
                    {varRadar.unusedPaths.slice(0, 6).join('、')}
                  </div>
                )}
              </div>
            </div>

            {/* Right: Character Lorebook EJS IDE + Live Dry-Run */}
            <div>
              <div className="forge-card">
                <div className="forge-card-head">
                  <div className="forge-card-title">
                    📚 角色内嵌世界书 &amp; EJS 阶段编译器 ({currentLoreEntries.length} 条)
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => {
                        const firstNumPath =
                          varRadar.definedShortPaths.find((p) => /好感|信任|度|值/.test(p)) ||
                          '角色.好感度';
                        updateDraft((p) => {
                          const book = ensureCharBook(p);
                          const newEntry: LorebookEntry = {
                            id: `entry-${makeUuid().slice(0, 8)}`,
                            uid: book.entries.length + 1,
                            title: 'EJS 好感分阶隐藏设定',
                            keys: ['EJS_STAGE'],
                            secondaryKeys: [],
                            selective: false,
                            selectiveLogic: 'AND_ANY',
                            content: `<%\nconst v = Number(_.get(stat_data, '${firstNumPath}', 30));\nif (v < 30) { %>[低好感阶段 (${firstNumPath}=<%= v %>)] {{char}}言辞疏离防备，绝不透露底牌。<% } else if (v < 70) { %>[升温阶段 (${firstNumPath}=<%= v %>)] {{char}}开始流露默契与私下反差习惯。<% } else { %>[深层解锁 (${firstNumPath}=<%= v %>)] {{char}}彻底卸下防线，触发专属隐藏执念与亲密互动！<% } %>`,
                            enabled: true,
                            constant: true,
                            position: 'at_depth',
                            depth: 1,
                            role: 'system',
                            order: 240,
                            probability: 100,
                            useProbability: true,
                            excludeRecursion: true,
                            preventRecursion: true,
                            delayUntilRecursion: 0,
                            sticky: 0,
                            cooldown: 0,
                            delay: 0,
                            group: '',
                            groupWeight: 100,
                          };
                          const nextEntries = [...book.entries, newEntry];
                          setSelectedLoreIdx(nextEntries.length - 1);
                          return { ...p, characterBook: { ...book, entries: nextEntries } };
                        });
                      }}
                    >
                      <Sparkles size={12} /> + 插入 EJS 分阶模板
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => {
                        updateDraft((p) => {
                          const book = ensureCharBook(p);
                          const newEntry: LorebookEntry = {
                            id: `entry-${makeUuid().slice(0, 8)}`,
                            uid: book.entries.length + 1,
                            title: `新设定条目 #${book.entries.length + 1}`,
                            keys: ['关键词'],
                            secondaryKeys: [],
                            selective: false,
                            selectiveLogic: 'AND_ANY',
                            content: '',
                            enabled: true,
                            constant: false,
                            position: 'after_char',
                            depth: 2,
                            role: 'system',
                            order: 150,
                            probability: 100,
                            useProbability: true,
                            excludeRecursion: false,
                            preventRecursion: false,
                            delayUntilRecursion: 0,
                            sticky: 0,
                            cooldown: 0,
                            delay: 0,
                            group: '',
                            groupWeight: 100,
                          };
                          const nextEntries = [...book.entries, newEntry];
                          setSelectedLoreIdx(nextEntries.length - 1);
                          return { ...p, characterBook: { ...book, entries: nextEntries } };
                        });
                      }}
                    >
                      <Plus size={12} /> + 普通条目
                    </button>
                  </div>
                </div>

                {currentLoreEntries.length > 0 ? (
                  <>
                    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 10 }}>
                      {currentLoreEntries.map((ent, idx) => (
                        <button
                          key={ent.id}
                          type="button"
                          className={`btn btn-xs ${selectedLoreIdx === idx ? 'btn-primary' : ''}`}
                          onClick={() => setSelectedLoreIdx(idx)}
                        >
                          {ent.constant ? '🔵' : '🟢'} {ent.title || `条目#${idx + 1}`}
                        </button>
                      ))}
                    </div>

                    {activeLoreEntry && (
                      <div>
                        <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr auto', gap: 6, marginBottom: 8 }}>
                          <input
                            placeholder="条目标题"
                            value={activeLoreEntry.title}
                            onChange={(e) =>
                              updateDraft((p) => {
                                const book = ensureCharBook(p);
                                const entries = book.entries.map((it, i) =>
                                  i === selectedLoreIdx ? { ...it, title: e.target.value } : it,
                                );
                                return { ...p, characterBook: { ...book, entries } };
                              })
                            }
                          />
                          <input
                            placeholder="触发词 (逗号分隔)"
                            disabled={activeLoreEntry.constant}
                            value={activeLoreEntry.keys.join(', ')}
                            onChange={(e) =>
                              updateDraft((p) => {
                                const book = ensureCharBook(p);
                                const entries = book.entries.map((it, i) =>
                                  i === selectedLoreIdx
                                    ? {
                                        ...it,
                                        keys: e.target.value
                                          .split(/[,，]/)
                                          .map((s) => s.trim())
                                          .filter(Boolean),
                                      }
                                    : it,
                                );
                                return { ...p, characterBook: { ...book, entries } };
                              })
                            }
                          />
                          <button
                            type="button"
                            className="btn btn-xs btn-danger"
                            onClick={() => {
                              updateDraft((p) => {
                                const book = ensureCharBook(p);
                                const entries = book.entries.filter((_, i) => i !== selectedLoreIdx);
                                return { ...p, characterBook: { ...book, entries } };
                              });
                              setSelectedLoreIdx(Math.max(0, selectedLoreIdx - 1));
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>

                        <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', fontSize: 12 }}>
                          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={activeLoreEntry.constant}
                              onChange={(e) =>
                                updateDraft((p) => {
                                  const book = ensureCharBook(p);
                                  const entries = book.entries.map((it, i) =>
                                    i === selectedLoreIdx ? { ...it, constant: e.target.checked } : it,
                                  );
                                  return { ...p, characterBook: { ...book, entries } };
                                })
                              }
                            />
                            🔵 常驻蓝灯 (Constant)
                          </label>

                          <select
                            value={activeLoreEntry.position}
                            onChange={(e) =>
                              updateDraft((p) => {
                                const book = ensureCharBook(p);
                                const entries = book.entries.map((it, i) =>
                                  i === selectedLoreIdx
                                    ? { ...it, position: e.target.value as LorePlacement }
                                    : it,
                                );
                                return { ...p, characterBook: { ...book, entries } };
                              })
                            }
                            style={{ fontSize: 11.5, padding: '2px 6px' }}
                          >
                            <option value="before_char">角色定义前 (before_char)</option>
                            <option value="after_char">角色定义后 (after_char)</option>
                            <option value="at_depth">指定深度 (@D at_depth)</option>
                          </select>

                          {activeLoreEntry.position === 'at_depth' && (
                            <input
                              type="number"
                              min={0}
                              max={12}
                              style={{ width: 54, padding: '2px 5px', fontSize: 11.5 }}
                              value={activeLoreEntry.depth}
                              onChange={(e) =>
                                updateDraft((p) => {
                                  const book = ensureCharBook(p);
                                  const entries = book.entries.map((it, i) =>
                                    i === selectedLoreIdx
                                      ? { ...it, depth: Number(e.target.value) || 0 }
                                      : it,
                                  );
                                  return { ...p, characterBook: { ...book, entries } };
                                })
                              }
                            />
                          )}
                        </div>

                        <TavernCodeEditor
                          value={activeLoreEntry.content}
                          onChange={(v) =>
                            updateDraft((p) => {
                              const book = ensureCharBook(p);
                              const entries = book.entries.map((it, i) =>
                                i === selectedLoreIdx ? { ...it, content: v } : it,
                              );
                              return { ...p, characterBook: { ...book, entries } };
                            })
                          }
                          mode="tavern-prose"
                          theme={theme}
                          minHeight={180}
                          maxHeight={300}
                          definedVariablePaths={varRadar.definedPaths}
                        />

                        {/* Live EJS Dry-Run Preview */}
                        <div style={{ marginTop: 12 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
                            <strong style={{ fontSize: 12 }}>
                              👁️ EJS 实时编译透视窗 ({activeDryRunEntry?.tokens ?? 0} Tokens)
                            </strong>
                            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                              {mockSnapshots.map((ms) => (
                                <button
                                  key={ms.id}
                                  type="button"
                                  className={`btn btn-xs ${mockPresetId === ms.id ? 'btn-primary' : ''}`}
                                  onClick={() => setMockPresetId(ms.id)}
                                >
                                  {ms.label}
                                </button>
                              ))}
                            </div>
                          </div>
                          {activeDryRunEntry?.error ? (
                            <div className="forge-dryrun-box" style={{ color: 'var(--danger)' }}>
                              ❌ EJS 语法编译错误：{activeDryRunEntry.error}
                            </div>
                          ) : (
                            <div className="forge-dryrun-box">
                              {activeDryRunEntry?.compiledText || '（当前变量条件下该条目编译输出为空字符串，零 Token 消耗）'}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                    当前角色卡尚未内嵌世界书条目，可点右上角「+ 插入 EJS 分阶模板」快速起步。
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ==================== CHAMBER 4: UI FORGE & LIVE MOCK SANDBOX ==================== */}
        {tab === 'ui-forge' && (
          <div className="forge-split">
            {/* Left: Theme Picker, AI UI Wisher & CodeMirror HTML/CSS/JS Editor */}
            <div>
              <div className="forge-card">
                <div className="forge-card-head">
                  <div className="forge-card-title">🎨 许愿式正则前端锻造炉 (100% 兼容酒馆助手)</div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
                  <div>
                    <label className="field-label">触发占位标签 (每轮末尾输出)</label>
                    <input
                      style={{ width: '100%' }}
                      value={uiTagName}
                      onChange={(e) => setUiTagName(e.target.value)}
                      placeholder="status-hud"
                    />
                  </div>
                  <div>
                    <label className="field-label">状态栏标题</label>
                    <input
                      style={{ width: '100%' }}
                      value={uiTitle}
                      onChange={(e) => setUiTitle(e.target.value)}
                      placeholder={`${draftCard.name || '{{char}}'} · 状态面板`}
                    />
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
                  {UI_FORGE_THEMES.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`btn btn-xs ${uiThemeId === t.id ? 'btn-primary' : ''}`}
                      onClick={() => {
                        setUiThemeId(t.id);
                        handleApplyUiForgePreset(t.id);
                      }}
                      title={t.description}
                    >
                      {t.name}
                    </button>
                  ))}
                </div>

                <label
                  style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5, marginBottom: 10, cursor: 'pointer' }}
                >
                  <input
                    type="checkbox"
                    checked={uiCollapsedDefault}
                    onChange={(e) => setUiCollapsedDefault(e.target.checked)}
                  />
                  默认折叠为单行胶囊（点击标题展开，适合偏爱沉浸阅读的玩家）
                </label>

                <div
                  style={{
                    padding: '10px',
                    borderRadius: 8,
                    background: 'var(--bg-tertiary)',
                    border: '1px solid var(--border-primary)',
                  }}
                >
                  <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                    ✨ 自然语言定制卡面前端（直连当前模型手搓专属 HTML/CSS/JS）
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      style={{ flex: 1 }}
                      placeholder="例如：做一个黑金塔罗牌风格的浮动面板，带好感星芒进度条与两个命运抽牌按钮"
                      value={uiWishText}
                      onChange={(e) => setUiWishText(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-xs btn-primary"
                      disabled={uiGenerating}
                      onClick={() => void handleAiWishUi()}
                    >
                      <Wand2 size={12} /> {uiGenerating ? '锻造中...' : '许愿铸 UI'}
                    </button>
                  </div>
                </div>
              </div>

              {/* Raw Regex HTML/CSS/JS CodeMirror Editor */}
              <div className="forge-card">
                <div className="forge-card-head">
                  <div className="forge-card-title">
                    ⌨️ 卡片正则脚本源码舱 ({draftCard.regexScripts.length} 条)
                  </div>
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => handleApplyUiForgePreset(uiThemeId)}
                  >
                    ⚡ 重新生成标准渲染+剥离双正则
                  </button>
                </div>

                {draftCard.regexScripts.length > 0 ? (
                  <>
                    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 8 }}>
                      {draftCard.regexScripts.map((rx, idx) => (
                        <button
                          key={rx.id}
                          type="button"
                          className={`btn btn-xs ${selectedRegexIdx === idx ? 'btn-primary' : ''}`}
                          onClick={() => setSelectedRegexIdx(idx)}
                        >
                          {rx.markdownOnly ? '🎨 Display' : rx.promptOnly ? '🧹 Strip' : '⚙️'}{' '}
                          {rx.scriptName}
                        </button>
                      ))}
                    </div>
                    {draftCard.regexScripts[selectedRegexIdx] && (
                      <div>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 6, marginBottom: 8 }}>
                          <input
                            value={draftCard.regexScripts[selectedRegexIdx].scriptName}
                            onChange={(e) =>
                              updateDraft((p) => ({
                                ...p,
                                regexScripts: p.regexScripts.map((r, i) =>
                                  i === selectedRegexIdx ? { ...r, scriptName: e.target.value } : r,
                                ),
                              }))
                            }
                            placeholder="脚本名称"
                          />
                          <input
                            value={draftCard.regexScripts[selectedRegexIdx].findRegex}
                            onChange={(e) =>
                              updateDraft((p) => ({
                                ...p,
                                regexScripts: p.regexScripts.map((r, i) =>
                                  i === selectedRegexIdx ? { ...r, findRegex: e.target.value } : r,
                                ),
                              }))
                            }
                            placeholder="/<status-hud\s*\/?>/gi"
                          />
                          <button
                            type="button"
                            className="btn btn-xs btn-danger"
                            onClick={() => {
                              updateDraft((p) => ({
                                ...p,
                                regexScripts: p.regexScripts.filter((_, i) => i !== selectedRegexIdx),
                              }));
                              setSelectedRegexIdx(0);
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>

                        <TavernCodeEditor
                          value={draftCard.regexScripts[selectedRegexIdx].replaceString}
                          onChange={(v) =>
                            updateDraft((p) => ({
                              ...p,
                              regexScripts: p.regexScripts.map((r, i) =>
                                i === selectedRegexIdx ? { ...r, replaceString: v } : r,
                              ),
                            }))
                          }
                          mode="html-ui"
                          theme={theme}
                          minHeight={220}
                          maxHeight={380}
                          definedVariablePaths={varRadar.definedPaths}
                        />
                      </div>
                    )}
                  </>
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    当前无卡片级正则前端，点击上方任意一套视觉主题即可秒级挂载！
                  </div>
                )}
              </div>
            </div>

            {/* Right: Live SandboxedCardFrame + 4 Mock Stress Snapshots */}
            <div>
              <div className="forge-card">
                <div className="forge-card-head">
                  <div className="forge-card-title">🖥️ 实时热重载前端沙盒 &amp; 4 档压力快照</div>
                  <div className="mode-switch-pill">
                    <button
                      type="button"
                      className={`mode-switch-btn ${previewTheme === 'dark' ? 'active' : ''}`}
                      onClick={() => setPreviewTheme('dark')}
                    >
                      🌙 暗色宿主
                    </button>
                    <button
                      type="button"
                      className={`mode-switch-btn ${previewTheme === 'light' ? 'active' : ''}`}
                      onClick={() => setPreviewTheme('light')}
                    >
                      ☀️ 亮色宿主
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
                  {mockSnapshots.map((ms) => (
                    <button
                      key={ms.id}
                      type="button"
                      className={`btn btn-xs ${mockPresetId === ms.id ? 'btn-primary' : ''}`}
                      onClick={() => setMockPresetId(ms.id)}
                      title={ms.description}
                    >
                      {ms.label}
                    </button>
                  ))}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginBottom: 10 }}>
                  当前注入快照：{activeMock?.description}
                </div>

                {firstCardHtmlSeg ? (
                  <div
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      background: previewTheme === 'light' ? '#f8fafc' : '#0b0e17',
                      border: '1px solid var(--border-primary)',
                    }}
                  >
                    <SandboxedCardFrame
                      html={firstCardHtmlSeg}
                      charName={draftCard.name}
                      variables={activeMock?.flatVariables || {}}
                      structuredVariables={activeMock?.structuredVariables}
                      globalVariables={{}}
                      theme={previewTheme}
                      onSendReply={(txt) =>
                        setSandboxActionLog(`📤 按钮触发回复预览：「${txt}」`)
                      }
                      onSetVariable={(k, v) =>
                        setSandboxActionLog(`🔧 沙盒写入变量：${k} = ${v}`)
                      }
                    />
                  </div>
                ) : (
                  <div
                    style={{
                      padding: 24,
                      textAlign: 'center',
                      borderRadius: 10,
                      border: '1px dashed var(--border-primary)',
                      color: 'var(--text-secondary)',
                      fontSize: 12.5,
                    }}
                  >
                    尚未检测到匹配的 &lt;{uiTagName} /&gt; 渲染正则——点击左侧任意一套主题按钮立即点亮沙盒预览！
                  </div>
                )}

                {sandboxActionLog && (
                  <div
                    style={{
                      marginTop: 10,
                      padding: '7px 10px',
                      borderRadius: 7,
                      background: 'var(--accent-soft)',
                      fontSize: 12,
                    }}
                  >
                    {sandboxActionLog}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ==================== CHAMBER 5: LEGACY CARD REFORGER ==================== */}
        {tab === 'reforge' && (
          <div className="forge-split">
            <div>
              <div className="forge-card">
                <div className="forge-card-head">
                  <div className="forge-card-title">
                    🩺 诺艾尔的老卡病灶扫描报告：《{draftCard.name}》
                  </div>
                </div>

                {legacyDiagnostics.length === 0 ? (
                  <div style={{ color: 'var(--success)', fontSize: 12.5 }}>
                    ✨ 这张卡结构非常现代化，未检出明显远古病灶！你仍可在右侧更换前端皮肤或调整架构。
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {legacyDiagnostics.map((item) => (
                      <div
                        key={item.id}
                        style={{
                          padding: '9px 11px',
                          borderRadius: 8,
                          background: 'var(--bg-tertiary)',
                          borderLeft: `3px solid ${
                            item.severity === 'error'
                              ? 'var(--danger)'
                              : item.severity === 'warn'
                                ? 'var(--warning)'
                                : 'var(--accent)'
                          }`,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                          <strong style={{ fontSize: 12.5 }}>{item.title}</strong>
                          <span className={`forge-badge ${item.severity === 'error' ? 'err' : item.severity === 'warn' ? 'warn' : ''}`}>
                            {item.autoFixable ? '⚡ 支持一键微创修复' : '✍️ 建议手扣精修'}
                          </span>
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                          {item.detail}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div>
              <div className="forge-card">
                <div className="forge-card-head">
                  <div className="forge-card-title">🔧 一键无损现代化手术包</div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 14 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={reforgeGuardrails}
                      onChange={(e) => setReforgeGuardrails(e.target.checked)}
                    />
                    <strong>注入 @D1 贴底防抢话 / 防总结升华护栏</strong>（不动原卡灵魂文风）
                  </label>

                  <div style={{ fontSize: 12.5, fontWeight: 600, marginTop: 4 }}>
                    选择动态化加装方案：
                  </div>

                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="reforge-mode"
                      checked={reforgeMode === 'keep-structure'}
                      onChange={() => setReforgeMode('keep-structure')}
                    />
                    仅升级 V3 规范与防抢话护栏（保持纯文字零变量）
                  </label>

                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="reforge-mode"
                      checked={reforgeMode === 'add-mvu-core'}
                      onChange={() => setReforgeMode('add-mvu-core')}
                    />
                    外挂「纯 MVU 逻辑账本」（后台记账 + 历史剥离正则，不加状态栏）
                  </label>

                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="reforge-mode"
                      checked={reforgeMode === 'add-ejs-mvu-ui'}
                      onChange={() => setReforgeMode('add-ejs-mvu-ui')}
                    />
                    外挂「EJS 分阶世界书 + MVU + 双端兼容正则前端」（老卡满配焕新！）
                  </label>

                  {reforgeMode === 'add-ejs-mvu-ui' && (
                    <div style={{ paddingLeft: 22 }}>
                      <span style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 5 }}>
                        选择新外挂前端皮肤：
                      </span>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {UI_FORGE_THEMES.map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            className={`btn btn-xs ${reforgeTheme === t.id ? 'btn-primary' : ''}`}
                            onClick={() => setReforgeTheme(t.id)}
                          >
                            {t.name}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void handleRunLegacyReforge(false)}
                  >
                    ⚡ 应用手术到当前工作台草稿
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleRunLegacyReforge(true)}
                  >
                    📄 另存为改造版新卡（100% 保留老卡原件）
                  </button>
                </div>

                {lastReforgeLog.length > 0 && (
                  <div style={{ marginTop: 12, padding: 10, borderRadius: 8, background: 'var(--bg-tertiary)', fontSize: 12 }}>
                    <strong>✅ 本次已完成微创改造项：</strong>
                    <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                      {lastReforgeLog.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ==================== CHAMBER 6: ST PORTABILITY & 3-TURN SMOKE LAB ==================== */}
        {tab === 'qa-smoke' && (
          <div className="forge-split">
            <div>
              <div className="forge-card">
                <div className="forge-card-head">
                  <div className="forge-card-title">
                    🛡️ 双端兼容质检标尺 (AgyTavern ⇄ 原版 SillyTavern + 酒馆助手)
                  </div>
                  {portabilityChecks.some((c) => c.id === 'dual-bridge-ui' && !c.ok) && (
                    <button
                      type="button"
                      className="btn btn-xs btn-primary"
                      onClick={handleInjectStDualBridgePolyfill}
                    >
                      🔧 一键注入原版 ST Slash 桥接补丁
                    </button>
                  )}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {portabilityChecks.map((chk) => (
                    <div
                      key={chk.id}
                      style={{
                        padding: '9px 11px',
                        borderRadius: 8,
                        background: 'var(--bg-tertiary)',
                        display: 'flex',
                        gap: 9,
                        alignItems: 'flex-start',
                      }}
                    >
                      {chk.ok ? (
                        <CheckCircle2 size={16} style={{ color: 'var(--success)', flexShrink: 0, marginTop: 2 }} />
                      ) : (
                        <AlertTriangle size={16} style={{ color: 'var(--warning)', flexShrink: 0, marginTop: 2 }} />
                      )}
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 12.5 }}>{chk.label}</div>
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                          {chk.detail}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div>
              <div className="forge-card">
                <div className="forge-card-head">
                  <div className="forge-card-title">🧪 三轮陪练假人自动冒烟测试舱</div>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 10 }}>
                  自动模拟 3 轮玩家推进，连续检验 Prompt 拼装 Token、世界书触发、&lt;UpdateVariable&gt; 数值落盘、正则前端渲染以及历史楼层标签剥离是否严丝合缝。
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={smokeRunning}
                    onClick={() => void handleRunSmokeTest(false)}
                  >
                    <FlaskConical size={14} /> ⚡ 毫秒级三轮管线冒烟实跑 (免 API)
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={smokeRunning}
                    onClick={() => void handleRunSmokeTest(true)}
                    title="使用所选外部 API / Ollama 模型真实对打 3 轮检测抢话与格式遵循度"
                  >
                    🤖 真实模型三轮陪练对打
                  </button>
                </div>

                {smokeResult && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {smokeResult.rounds.map((r) => (
                      <div
                        key={r.round}
                        style={{
                          padding: '9px 11px',
                          borderRadius: 8,
                          background: 'var(--bg-tertiary)',
                          border: '1px solid var(--border-secondary)',
                          fontSize: 12,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 4 }}>
                          <strong>第 {r.round} 轮 · 上下文 {r.assembledTokens} Tok</strong>
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                            <span className="forge-badge ok">世界书触发 {r.triggeredLoreCount}</span>
                            <span className="forge-badge ok">MVU 变更 {r.mvuPatchesApplied}</span>
                            {r.round >= 2 && (
                              <span className={`forge-badge ${r.historyStrippedCleanly ? 'ok' : 'warn'}`}>
                                {r.historyStrippedCleanly ? '历史剥离干净' : '历史残留标签'}
                              </span>
                            )}
                            {r.godmodWarning && <span className="forge-badge err">疑似代写抢话</span>}
                          </div>
                        </div>
                        <div style={{ color: 'var(--text-secondary)', fontSize: 11.5 }}>
                          回复摘要：{r.assistantReply.slice(0, 140)}
                          {r.assistantReply.length > 140 ? '…' : ''}
                        </div>
                      </div>
                    ))}

                    {Object.keys(smokeResult.finalStructuredVariables).length > 0 && (
                      <div className="forge-dryrun-box">
                        <strong>📊 三轮后最终 stat_data 快照：</strong>
                        {'\n'}
                        {JSON.stringify(smokeResult.finalStructuredVariables, null, 2)}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
