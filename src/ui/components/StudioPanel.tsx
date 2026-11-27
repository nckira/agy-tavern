import React, { useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  FlaskConical,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  isBuiltinConnectionId,
  type AppSettings,
  type AuthorNoteConfig,
  type CatGodOracleState,
  type CharacterCard,
  type ChatSession,
  type ConnectionProfile,
  type LLMDriverKind,
  type LorePlacement,
  type Lorebook,
  type LorebookEntry,
  type MemoryPluginConfig,
  type MessageRole,
  type PromptBlock,
  type PromptPreset,
  type RegexPlacement,
  type RegexScript,
  type RuntimeCapabilities,
  type SelectiveLogic,
} from '../../core/types.ts';
import {
  buildFallbackSummary,
  normalizeMemoryPluginConfig,
} from '../../core/memory/memoryEngine.ts';
import {
  getDefaultCatGodOracleState,
  isCatGodPreset,
  parseCatGodPresetConfig,
} from '../../core/prompt/catgodCompiler.ts';
import { applyRegexPipeline } from '../../core/regex/regexEngine.ts';
import { bridgeClient } from '../bridge/mcpBridge.ts';
import {
  downloadBlobFile,
  extractRenderedSegments,
  getActiveBranchUI,
  renderSafeMarkdown,
} from '../utils/clientHelpers.ts';
import { SandboxedCardFrame } from './SandboxedCardFrame.tsx';

interface StudioPanelProps {
  connections: ConnectionProfile[];
  settings: AppSettings;
  presets: PromptPreset[];
  lorebooks: Lorebook[];
  globalRegexScripts: RegexScript[];
  activeCard: CharacterCard | null;
  activeChat: ChatSession | null;
  capabilities: RuntimeCapabilities;
  canHostBridge: boolean;
  onSaveConnection: (profile: ConnectionProfile, apiKey?: string) => Promise<void>;
  onDeleteConnection: (id: string) => Promise<void>;
  onRestoreDefaultConnections: () => Promise<void>;
  onSelectConnection: (id: string) => void;
  onSelectPreset: (id: string) => Promise<void>;
  onUpdateOracleState: (patch: Partial<CatGodOracleState>) => Promise<void>;
  onResetAgySync: (chatId: string) => Promise<void>;
  onSavePreset: (preset: PromptPreset) => Promise<void>;
  onImportPreset: (json: Record<string, unknown>, name?: string) => Promise<void>;
  onSaveLorebook: (book: Lorebook) => Promise<void>;
  onImportLorebook: (json: Record<string, unknown>, name?: string) => Promise<void>;
  onDeleteLorebook: (id: string) => Promise<void>;
  onToggleGlobalLorebook: (id: string) => Promise<void>;
  onToggleCardLorebook: (id: string) => Promise<void>;
  onSaveCard: (card: CharacterCard) => Promise<void>;
  onSaveGlobalRegex: (scripts: RegexScript[]) => Promise<void>;
  onUpdateMemoryPlugin: (patch: Partial<MemoryPluginConfig>) => Promise<void>;
  onUpdateNodeMemorySummary: (chatId: string, nodeId: string, summary: string) => Promise<void>;
}

export const StudioPanel: React.FC<StudioPanelProps> = ({
  connections,
  settings,
  presets,
  lorebooks,
  globalRegexScripts,
  activeCard,
  activeChat,
  capabilities,
  canHostBridge,
  onSaveConnection,
  onDeleteConnection,
  onRestoreDefaultConnections,
  onSelectConnection,
  onSelectPreset,
  onUpdateOracleState,
  onResetAgySync,
  onSavePreset,
  onImportPreset,
  onSaveLorebook,
  onImportLorebook,
  onDeleteLorebook,
  onToggleGlobalLorebook,
  onToggleCardLorebook,
  onSaveCard,
  onSaveGlobalRegex,
  onUpdateMemoryPlugin,
  onUpdateNodeMemorySummary,
}) => {
  const [tab, setTab] = useState<'conn' | 'prompt' | 'lore' | 'regex' | 'memory'>('conn');
  const [memoryDraftByNode, setMemoryDraftByNode] = useState<Record<string, string>>({});
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string; latencyMs: number } | null>(null);
  const [testing, setTesting] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [modelFetchError, setModelFetchError] = useState<string | null>(null);

  const [selectedLoreId, setSelectedLoreId] = useState<string>(
    lorebooks[0]?.id || (activeCard?.characterBook ? '__charbook__' : ''),
  );
  const [selectedEntryIdx, setSelectedEntryIdx] = useState<number>(0);
  const activeConn =
    connections.find((c) => c.id === settings.activeConnectionId) || connections[0];
  const activePreset =
    presets.find((p) => p.id === settings.activePresetId) || presets[0];
  const catgodActive = isCatGodPreset(activePreset);
  const catgodConfig = parseCatGodPresetConfig(activePreset);
  const oracleState = settings.catgodOracle || getDefaultCatGodOracleState();
  const [showThinkingSteps, setShowThinkingSteps] = useState(false);

  const [regexScope, setRegexScope] = useState<'card' | 'preset' | 'global'>(
    activeCard?.regexScripts.length
      ? 'card'
      : activePreset?.regexScripts?.length
        ? 'preset'
        : 'global',
  );
  const [regexTestInput, setRegexTestInput] = useState(
    '<hud hp="88/100" mp="75/100" loc="暗影回廊" mood="专注" quests="追踪星图线索" />',
  );

  const presetInputRef = useRef<HTMLInputElement | null>(null);
  const loreInputRef = useRef<HTMLInputElement | null>(null);

  const [connDraft, setConnDraft] = useState<ConnectionProfile | null>(null);
  const [confirmDeleteConnId, setConfirmDeleteConnId] = useState<string | null>(null);
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const effectiveConn = connDraft && connDraft.id === activeConn?.id ? connDraft : activeConn;

  const activeLorebook: Lorebook | null =
    selectedLoreId === '__charbook__'
      ? activeCard?.characterBook || null
      : lorebooks.find((b) => b.id === selectedLoreId) || lorebooks[0] || null;

  const currentRegexList =
    regexScope === 'preset'
      ? activePreset?.regexScripts || []
      : regexScope === 'card'
        ? activeCard?.regexScripts || []
        : globalRegexScripts;

  const moveBlock = async (idx: number, dir: -1 | 1) => {
    if (!activePreset) return;
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= activePreset.blocks.length) return;
    const blocks = [...activePreset.blocks];
    const [item] = blocks.splice(idx, 1);
    blocks.splice(nextIdx, 0, item);
    await onSavePreset({ ...activePreset, blocks });
  };

  const updateBlock = async (idx: number, patch: Partial<PromptBlock>) => {
    if (!activePreset) return;
    const blocks = activePreset.blocks.map((b, i) => (i === idx ? { ...b, ...patch } : b));
    await onSavePreset({ ...activePreset, blocks });
  };

  const updateAuthorNote = async (patch: Partial<AuthorNoteConfig>) => {
    if (!activePreset) return;
    await onSavePreset({
      ...activePreset,
      authorNote: { ...activePreset.authorNote, ...patch },
    });
  };

  const saveCurrentLorebook = async (book: Lorebook) => {
    if (selectedLoreId === '__charbook__' && activeCard) {
      await onSaveCard({ ...activeCard, characterBook: book });
    } else {
      await onSaveLorebook(book);
    }
  };

  const updateLoreEntry = async (idx: number, patch: Partial<LorebookEntry>) => {
    if (!activeLorebook) return;
    const entries = activeLorebook.entries.map((e, i) => (i === idx ? { ...e, ...patch } : e));
    await saveCurrentLorebook({ ...activeLorebook, entries });
  };

  const saveRegexList = async (list: RegexScript[]) => {
    if (regexScope === 'preset' && activePreset) {
      await onSavePreset({ ...activePreset, regexScripts: list });
    } else if (regexScope === 'card' && activeCard) {
      await onSaveCard({ ...activeCard, regexScripts: list });
    } else {
      await onSaveGlobalRegex(list);
    }
  };

  const allPreviewScripts = [
    ...globalRegexScripts,
    ...(activePreset?.regexScripts || []),
    ...(activeCard?.regexScripts || []),
  ];

  const previewPromptRegex = applyRegexPipeline(regexTestInput, {
    phase: 'prompt',
    depth: 1,
    scripts: allPreviewScripts,
  });
  const previewDisplay = extractRenderedSegments(regexTestInput, {
    depth: 0,
    role: 'assistant',
    scripts: allPreviewScripts,
    macroCtx: {
      charName: activeCard?.name || 'Char',
      userName: 'User',
    },
  });

  return (
    <div className="pane-right">
      <div className="studio-tabs">
        <button
          className={`studio-tab ${tab === 'conn' ? 'active' : ''}`}
          onClick={() => setTab('conn')}
        >
          API/模型
        </button>
        <button
          className={`studio-tab ${tab === 'prompt' ? 'active' : ''}`}
          onClick={() => setTab('prompt')}
        >
          Prompt编排
        </button>
        <button
          className={`studio-tab ${tab === 'lore' ? 'active' : ''}`}
          onClick={() => setTab('lore')}
        >
          世界书
        </button>
        <button
          className={`studio-tab ${tab === 'regex' ? 'active' : ''}`}
          onClick={() => setTab('regex')}
        >
          正则/卡片
        </button>
        <button
          className={`studio-tab ${tab === 'memory' ? 'active' : ''}`}
          onClick={() => setTab('memory')}
        >
          记忆
        </button>
      </div>

      <div className="scroll-area">
        {/* TAB 1: CONNECTION & SAMPLING */}
        {tab === 'conn' && effectiveConn && (
          <>
            <div className="section-box">
              <div className="section-title">
                <span>连接配置 (Connection Profile)</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    className="btn btn-xs"
                    onClick={async () => {
                      await onRestoreDefaultConnections();
                      setConnDraft(null);
                    }}
                    title="补回所有被误删的内置预存端点（不会覆盖现有配置）"
                  >
                    恢复内置
                  </button>
                  <button
                    className="btn btn-xs"
                    onClick={async () => {
                      const id = `conn-${Math.random().toString(36).slice(2, 8)}`;
                      const fresh: ConnectionProfile = {
                        id,
                        name: '自定义 OpenAI 兼容端点',
                        driver: 'openai-compatible',
                        baseUrl: 'https://api.openai.com/v1',
                        model: 'gpt-4o-mini',
                        hasApiKey: false,
                        updatedAt: Date.now(),
                      };
                      await onSaveConnection(fresh);
                      onSelectConnection(id);
                      setConnDraft(null);
                    }}
                  >
                    <Plus size={12} /> 新增
                  </button>
                </div>
              </div>

              <div className="field-group">
                <select
                  style={{ width: '100%' }}
                  value={effectiveConn.id}
                  onChange={(e) => {
                    setConnDraft(null);
                    setConfirmDeleteConnId(null);
                    setApiKeyDraft('');
                    setTestResult(null);
                    setAvailableModels([]);
                    setModelFetchError(null);
                    onSelectConnection(e.target.value);
                  }}
                >
                  {connections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.driver})
                    </option>
                  ))}
                </select>
              </div>

              <div className="field-group">
                <label className="field-label">配置名称</label>
                <input
                  style={{ width: '100%' }}
                  value={effectiveConn.name}
                  onChange={(e) => setConnDraft({ ...effectiveConn, name: e.target.value })}
                />
              </div>

              <div className="field-group">
                <label className="field-label">底层驱动类型</label>
                <select
                  style={{ width: '100%' }}
                  disabled={effectiveConn.id === 'conn-agy-host'}
                  title={
                    effectiveConn.id === 'conn-agy-host'
                      ? '内置 Antigravity 原生桥接端点，驱动类型已锁定'
                      : undefined
                  }
                  value={effectiveConn.driver}
                  onChange={(e) =>
                    setConnDraft({ ...effectiveConn, driver: e.target.value as LLMDriverKind })
                  }
                >
                  <option value="openai-compatible">OpenAI 兼容 (OpenAI / DeepSeek / Ollama / 反代)</option>
                  <option value="gemini-api">Google Gemini API (直连)</option>
                  <option value="anthropic">Anthropic Claude API</option>
                  <option value="agy-host-bridge">Antigravity 宿主会话桥接 (免 API Key)</option>
                  <option value="agy-python-sdk">Antigravity Python SDK (本地只读 Agent)</option>
                </select>
              </div>

              {effectiveConn.driver === 'agy-host-bridge' && (
                <>
                  <div
                    style={{
                      fontSize: 11.5,
                      padding: '6px 8px',
                      borderRadius: 6,
                      marginBottom: 8,
                      background: canHostBridge ? 'rgba(52,211,153,0.12)' : 'rgba(251,191,36,0.12)',
                      border: `1px solid ${canHostBridge ? 'rgba(52,211,153,0.35)' : 'rgba(251,191,36,0.35)'}`,
                    }}
                  >
                    {canHostBridge
                      ? '✅ 当前面板已连接 AGY 宿主消息通道（ui/message），可直接免 Key 对话。'
                      : 'ℹ️ 全局全屏视图或浏览器直连模式不支持 ui/message 宿主桥接；请切用上方外部 API 端点，或从对话右上角 + 菜单打开 AgyTavern 辅助面板使用原生桥接。'}
                  </div>
                  <div className="field-group">
                    <label className="field-label">宿主会话模式</label>
                    <select
                      style={{ width: '100%' }}
                      value={effectiveConn.agyBridgeMode ?? 'director-hook'}
                      onChange={async (e) => {
                        const val = e.target.value;
                        const mode: 'director-hook' | 'reuse' | 'new' =
                          val === 'new' ? 'new' : val === 'reuse' ? 'reuse' : 'director-hook';
                        const updated = { ...effectiveConn, agyBridgeMode: mode };
                        setConnDraft(updated);
                        await onSaveConnection(updated);
                      }}
                    >
                      <option value="director-hook">
                        导演 Hook + 干净子写手（推荐 — System 级注入 · 真流式 · 主窗口零污染）
                      </option>
                      <option value="reuse">
                        复用当前宿主对话（增量模式 — 侧边栏不新增对话）
                      </option>
                      <option value="new">
                        每轮新建后台对话（纯净无状态 — 每轮侧边栏+1）
                      </option>
                    </select>
                  </div>
                  {(effectiveConn.agyBridgeMode ?? 'director-hook') === 'director-hook' && (
                    <>
                      <div className="field-group">
                        <label className="field-label">写手交稿方式</label>
                        <select
                          style={{ width: '100%' }}
                          value={effectiveConn.agyDirectorDelivery ?? 'stream'}
                          onChange={async (e) => {
                            const delivery: 'stream' | 'tool' =
                              e.target.value === 'tool' ? 'tool' : 'stream';
                            const updated = { ...effectiveConn, agyDirectorDelivery: delivery };
                            setConnDraft(updated);
                            await onSaveConnection(updated);
                          }}
                        >
                          <option value="stream">
                            ⚡ 纯文本真流式（推荐日常 / 清水 — 实时打字机，延迟最低）
                          </option>
                          <option value="tool">
                            🛡️ Tool Call 交稿（tavern_commit_turn — 高尺度 / 绕纯文本输出外审）
                          </option>
                        </select>
                      </div>
                      <div
                        style={{
                          fontSize: 11,
                          padding: '6px 8px',
                          borderRadius: 6,
                          marginBottom: 8,
                          background: 'var(--bg-secondary)',
                          border: '1px solid var(--border-secondary)',
                          color: 'var(--text-secondary)',
                          lineHeight: 1.5,
                        }}
                      >
                        🎭 每轮自动将完整角色卡、预设与世界书注入独立 <code style={{ fontSize: 10.5 }}>tavern-writer</code> 子智能体的 System 上下文；「纯文本」实时打字机流式回传，「Tool Call 交稿」通过 <code style={{ fontSize: 10.5 }}>tavern_commit_turn</code> 工具参数提交正文，主窗口始终只留 1 行极简记录。
                      </div>
                    </>
                  )}
                  {(effectiveConn.agyBridgeMode ?? 'director-hook') === 'reuse' && activeChat && (
                    <div
                      style={{
                        fontSize: 11,
                        padding: '6px 8px',
                        borderRadius: 6,
                        marginBottom: 8,
                        background: 'var(--bg-secondary)',
                        border: '1px solid var(--border-secondary)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                      }}
                    >
                      <span style={{ color: 'var(--text-secondary)' }}>
                        {activeChat.agyBridgeState?.syncedLeafNodeId
                          ? `🔗 已绑定单会话增量同步（${activeChat.agyBridgeState.hostConversationId.slice(0, 8)}...）`
                          : '📄 下轮将向当前宿主会话发送完整角色设定'}
                      </span>
                      {activeChat.agyBridgeState && (
                        <button
                          className="btn btn-xs"
                          onClick={() => void onResetAgySync(activeChat.id)}
                          title="切换到新的 AGY 对话或需要强制重发全量设定时点击"
                        >
                          🔄 重置全量
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}

              {effectiveConn.driver === 'agy-python-sdk' && (
                <div
                  style={{
                    fontSize: 11.5,
                    padding: '6px 8px',
                    borderRadius: 6,
                    marginBottom: 8,
                    background: capabilities.agyPythonSdkAvailable
                      ? 'rgba(52,211,153,0.12)'
                      : 'rgba(248,113,113,0.12)',
                  }}
                >
                  {capabilities.agyPythonSdkAvailable
                    ? '✅ 检测到本地 google-antigravity Python SDK 已安装。'
                    : `⚠️ ${capabilities.agyPythonSdkReason || '未安装 google-antigravity Python 包'}`}
                </div>
              )}

              {effectiveConn.driver !== 'agy-host-bridge' &&
                effectiveConn.driver !== 'agy-python-sdk' && (
                  <>
                    <div className="field-group">
                      <label className="field-label">Base URL</label>
                      <input
                        style={{ width: '100%' }}
                        value={effectiveConn.baseUrl}
                        onChange={(e) =>
                          setConnDraft({ ...effectiveConn, baseUrl: e.target.value })
                        }
                      />
                    </div>
                    <div className="field-group">
                      <label className="field-label">模型名称 (Model ID)</label>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          style={{ flex: 1 }}
                          value={effectiveConn.model}
                          onChange={(e) =>
                            setConnDraft({ ...effectiveConn, model: e.target.value })
                          }
                        />
                        <button
                          type="button"
                          className="btn btn-xs"
                          disabled={fetchingModels}
                          onClick={async () => {
                            setFetchingModels(true);
                            setModelFetchError(null);
                            try {
                              const res = await bridgeClient.rpc<{
                                models: string[];
                                source: string;
                              }>('connection.listModels', {
                                connectionId: effectiveConn.id,
                                driver: effectiveConn.driver,
                                baseUrl: effectiveConn.baseUrl,
                                apiKey: apiKeyDraft || undefined,
                              });
                              setAvailableModels(res.models || []);
                              if (!res.models || res.models.length === 0) {
                                setModelFetchError('端点未返回任何可用模型');
                              }
                            } catch (err) {
                              setModelFetchError(
                                err instanceof Error ? err.message : String(err),
                              );
                            } finally {
                              setFetchingModels(false);
                            }
                          }}
                          title="从 API 端点拉取可用模型列表"
                        >
                          {fetchingModels ? '拉取中...' : '拉取模型列表'}
                        </button>
                      </div>
                      {availableModels.length > 0 && (
                        <select
                          style={{ width: '100%', marginTop: 6, fontSize: 12 }}
                          value={availableModels.includes(effectiveConn.model) ? effectiveConn.model : ''}
                          onChange={(e) => {
                            if (e.target.value) {
                              setConnDraft({ ...effectiveConn, model: e.target.value });
                            }
                          }}
                        >
                          <option value="">-- 选择已拉取的模型 ({availableModels.length}) --</option>
                          {availableModels.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      )}
                      {modelFetchError && (
                        <div style={{ marginTop: 4, fontSize: 11, color: 'var(--danger)' }}>
                          ⚠️ {modelFetchError}
                        </div>
                      )}
                    </div>
                    <div className="field-group">
                      <label className="field-label">
                        API Key（本地安全存储于 secrets.json，
                        {effectiveConn.hasApiKey
                          ? `当前已保存 ${effectiveConn.apiKeyMasked}`
                          : '未设置'}
                        ）
                      </label>
                      <input
                        type="password"
                        placeholder={effectiveConn.hasApiKey ? '留空保持现有密钥不变' : 'sk-...'}
                        style={{ width: '100%' }}
                        value={apiKeyDraft}
                        onChange={(e) => setApiKeyDraft(e.target.value)}
                      />
                    </div>
                  </>
                )}

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  className="btn btn-xs btn-primary"
                  onClick={async () => {
                    await onSaveConnection(
                      effectiveConn,
                      apiKeyDraft ? apiKeyDraft : undefined,
                    );
                    setApiKeyDraft('');
                    setConnDraft(null);
                  }}
                >
                  保存配置
                </button>
                <button
                  className="btn btn-xs"
                  disabled={testing}
                  onClick={async () => {
                    setTesting(true);
                    try {
                      if (connDraft || apiKeyDraft) {
                        await onSaveConnection(
                          effectiveConn,
                          apiKeyDraft ? apiKeyDraft : undefined,
                        );
                        setApiKeyDraft('');
                        setConnDraft(null);
                      }
                      const res = await bridgeClient.rpc<{
                        ok: boolean;
                        message: string;
                        latencyMs: number;
                      }>('connection.test', { id: effectiveConn.id });
                      setTestResult(res);
                    } finally {
                      setTesting(false);
                    }
                  }}
                >
                  <FlaskConical size={12} /> {testing ? '测试中...' : '测试连接'}
                </button>
                {!isBuiltinConnectionId(effectiveConn.id) && connections.length > 1 && (
                  <button
                    className="btn btn-xs btn-danger"
                    onClick={async () => {
                      if (confirmDeleteConnId !== effectiveConn.id) {
                        setConfirmDeleteConnId(effectiveConn.id);
                        if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
                        confirmTimerRef.current = setTimeout(() => {
                          setConfirmDeleteConnId(null);
                        }, 4000);
                        return;
                      }
                      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
                      setConfirmDeleteConnId(null);
                      await onDeleteConnection(effectiveConn.id);
                    }}
                    title="为防误触，需连续点击两次才会删除当前端点"
                  >
                    {confirmDeleteConnId === effectiveConn.id ? '确认删除?' : '删除'}
                  </button>
                )}
              </div>

              {testResult && (
                <div
                  style={{
                    marginTop: 8,
                    fontSize: 11.5,
                    color: testResult.ok ? 'var(--success)' : 'var(--danger)',
                  }}
                >
                  {testResult.ok ? '✅' : '❌'} {testResult.message} ({testResult.latencyMs} ms)
                </div>
              )}
            </div>

            {activePreset && (
              <div className="section-box">
                <div className="section-title">采样与上下文预算 ({activePreset.name})</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <div className="field-group">
                    <label className="field-label">最大上下文 Token</label>
                    <input
                      type="number"
                      style={{ width: '100%' }}
                      value={activePreset.params.maxContextTokens}
                      onChange={(e) =>
                        void onSavePreset({
                          ...activePreset,
                          params: {
                            ...activePreset.params,
                            maxContextTokens: Number(e.target.value) || 4096,
                          },
                        })
                      }
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label">最大回复 Token</label>
                    <input
                      type="number"
                      style={{ width: '100%' }}
                      value={activePreset.params.maxResponseTokens}
                      onChange={(e) =>
                        void onSavePreset({
                          ...activePreset,
                          params: {
                            ...activePreset.params,
                            maxResponseTokens: Number(e.target.value) || 1024,
                          },
                        })
                      }
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label">
                      Temperature: {activePreset.params.temperature}
                    </label>
                    <input
                      type="range"
                      min={0}
                      max={2}
                      step={0.05}
                      style={{ width: '100%', padding: 0 }}
                      value={activePreset.params.temperature}
                      onChange={(e) =>
                        void onSavePreset({
                          ...activePreset,
                          params: {
                            ...activePreset.params,
                            temperature: Number(e.target.value),
                          },
                        })
                      }
                    />
                  </div>
                  <div className="field-group">
                    <label className="field-label">Top-P: {activePreset.params.topP}</label>
                    <input
                      type="range"
                      min={0.05}
                      max={1}
                      step={0.05}
                      style={{ width: '100%', padding: 0 }}
                      value={activePreset.params.topP}
                      onChange={(e) =>
                        void onSavePreset({
                          ...activePreset,
                          params: {
                            ...activePreset.params,
                            topP: Number(e.target.value),
                          },
                        })
                      }
                    />
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {/* TAB 2: PROMPT MANAGER */}
        {tab === 'prompt' && activePreset && (
          <>
            <div className="section-box">
              <div className="section-title">
                <span>
                  当前预设 (Preset)
                  {catgodActive && (
                    <span className="pill-badge" style={{ marginLeft: 6 }}>
                      🐾 猫神 SPreset
                    </span>
                  )}
                </span>
                <button className="btn btn-xs" onClick={() => presetInputRef.current?.click()}>
                  <Upload size={11} /> 导入预设
                </button>
              </div>
              <select
                style={{ width: '100%' }}
                value={activePreset.id}
                onChange={(e) => void onSelectPreset(e.target.value)}
              >
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {isCatGodPreset(p) ? '🐾 ' : ''}
                    {p.name} ({p.blocks.length} 积木)
                  </option>
                ))}
              </select>
            </div>

            {catgodActive && (
              <div className="section-box">
                <div className="section-title">
                  <span>🐾 猫神控制台 (CatGod Console)</span>
                  <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                    {oracleState.mode === 'chat' ? '本体聊天' : '剧场模式'}
                    {oracleState.deepThink ? ' · 大思考 ON' : ''}
                  </span>
                </div>

                {/* 模式与大思考控制 */}
                <div style={{ display: 'flex', gap: 6, marginBottom: 8, flexWrap: 'wrap' }}>
                  <button
                    className={`btn btn-xs ${oracleState.mode === 'theater' ? 'btn-primary' : ''}`}
                    style={{ flex: 1 }}
                    onClick={() => void onUpdateOracleState({ mode: 'theater' })}
                  >
                    🎭 剧场模式
                  </button>
                  <button
                    className={`btn btn-xs ${oracleState.mode === 'chat' ? 'btn-primary' : ''}`}
                    style={{ flex: 1 }}
                    onClick={() => void onUpdateOracleState({ mode: 'chat' })}
                  >
                    💬 猫神聊天
                  </button>
                  <button
                    className={`btn btn-xs ${oracleState.deepThink ? 'btn-primary' : ''}`}
                    onClick={() => void onUpdateOracleState({ deepThink: !oracleState.deepThink })}
                    title="开启深度大思考模式，逐条按序号推演 thinkingSteps"
                  >
                    🧠 大思考 ({catgodConfig.numberedThinkingSteps.length}步)
                  </button>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, marginBottom: 8 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <input
                      type="checkbox"
                      checked={oracleState.autoReturn}
                      onChange={(e) => void onUpdateOracleState({ autoReturn: e.target.checked })}
                    />
                    聊完一句自动回剧场
                  </label>
                  {catgodConfig.numberedThinkingSteps.length > 0 && (
                    <button
                      className="btn-ghost btn-xs"
                      onClick={() => setShowThinkingSteps((v) => !v)}
                    >
                      {showThinkingSteps ? '收起思考步骤' : '查看思考步骤'}
                    </button>
                  )}
                </div>

                {showThinkingSteps && catgodConfig.numberedThinkingSteps.length > 0 && (
                  <div
                    style={{
                      fontSize: 11,
                      padding: 6,
                      borderRadius: 6,
                      marginBottom: 8,
                      background: 'var(--bg-secondary)',
                      border: '1px solid var(--border-secondary)',
                      color: 'var(--text-secondary)',
                    }}
                  >
                    {catgodConfig.numberedThinkingSteps.map((st, idx) => (
                      <div key={idx} style={{ marginBottom: 3 }}>
                        {st}
                      </div>
                    ))}
                  </div>
                )}

                {/* 场外导演小纸条 */}
                <div className="field-group">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <label className="field-label" style={{ marginBottom: 0 }}>
                      📝 场外导演小纸条 (Director Note)
                    </label>
                    <label style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <input
                        type="checkbox"
                        checked={oracleState.noteAutoClear}
                        onChange={(e) =>
                          void onUpdateOracleState({ noteAutoClear: e.target.checked })
                        }
                      />
                      发送后自动清空
                    </label>
                  </div>
                  <textarea
                    rows={2}
                    style={{ width: '100%', fontSize: 11.5 }}
                    placeholder="给模型递一张场外导演小纸条（如：接下来放慢节奏、加强氛围与细节描写）"
                    value={oracleState.noteText}
                    onChange={(e) => void onUpdateOracleState({ noteText: e.target.value })}
                  />
                </div>

                {/* CatGodML Menu / Radio 胶囊开关组 */}
                {catgodConfig.groups.map((grp) => (
                  <div key={`${grp.kind}:${grp.name}`} style={{ marginBottom: 8 }}>
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        color: 'var(--text-secondary)',
                        marginBottom: 4,
                      }}
                    >
                      {grp.name} ({grp.kind === 'radio' ? '单选' : '多选'})
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                      {grp.items.map((item) => (
                        <button
                          key={item.blockId}
                          className={`btn btn-xs ${item.enabled ? 'btn-primary' : ''}`}
                          style={{
                            borderRadius: 999,
                            fontSize: 11,
                            padding: '3px 9px',
                          }}
                          onClick={() => {
                            if (grp.kind === 'menu') {
                              const nextBlocks = activePreset.blocks.map((b) =>
                                b.id === item.blockId ? { ...b, enabled: !item.enabled } : b,
                              );
                              void onSavePreset({ ...activePreset, blocks: nextBlocks });
                            } else {
                              const siblingIds = new Set(grp.items.map((x) => x.blockId));
                              const targetNext = !item.enabled;
                              const nextBlocks = activePreset.blocks.map((b) => {
                                if (!siblingIds.has(b.id)) return b;
                                return {
                                  ...b,
                                  enabled: b.id === item.blockId ? targetNext : false,
                                };
                              });
                              void onSavePreset({ ...activePreset, blocks: nextBlocks });
                            }
                          }}
                        >
                          {item.enabled ? '✓ ' : ''}
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="section-box">
              <div className="section-title">
                <span>Prompt 积木排序 ({activePreset.blocks.length})</span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button className="btn btn-xs" onClick={() => presetInputRef.current?.click()}>
                    <Upload size={11} /> 导入预设
                  </button>
                  <button
                    className="btn btn-xs"
                    onClick={() =>
                      void onSavePreset({
                        ...activePreset,
                        blocks: [
                          ...activePreset.blocks,
                          {
                            id: `blk-${Math.random().toString(36).slice(2, 8)}`,
                            name: '自定义提示块',
                            kind: 'custom',
                            role: 'system',
                            enabled: true,
                            content: '',
                          },
                        ],
                      })
                    }
                  >
                    <Plus size={11} /> 加块
                  </button>
                </div>
                <input
                  ref={presetInputRef}
                  type="file"
                  accept=".json"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      const txt = await f.text();
                      await onImportPreset(JSON.parse(txt) as Record<string, unknown>, f.name.replace(/\.json$/i, ''));
                    }
                    e.target.value = '';
                  }}
                />
              </div>

              {activePreset.blocks.map((blk, idx) => (
                <div
                  key={blk.id}
                  style={{
                    border: '1px solid var(--border-secondary)',
                    borderRadius: 6,
                    padding: 8,
                    marginBottom: 6,
                    background: 'var(--bg-secondary)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600 }}>
                      <input
                        type="checkbox"
                        checked={blk.enabled}
                        onChange={(e) => void updateBlock(idx, { enabled: e.target.checked })}
                      />
                      {blk.name}
                    </label>
                    <div style={{ display: 'flex', gap: 2 }}>
                      <button
                        className="btn-ghost btn-xs"
                        disabled={idx === 0}
                        onClick={() => void moveBlock(idx, -1)}
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        className="btn-ghost btn-xs"
                        disabled={idx === activePreset.blocks.length - 1}
                        onClick={() => void moveBlock(idx, 1)}
                      >
                        <ArrowDown size={12} />
                      </button>
                    </div>
                  </div>
                  {(blk.kind === 'main' ||
                    blk.kind === 'post_history_instructions' ||
                    blk.kind === 'assistant_prefill' ||
                    blk.kind === 'custom' ||
                    blk.content.trim().length > 0) && (
                    <textarea
                      rows={2}
                      style={{ width: '100%', marginTop: 6, fontSize: 11.5 }}
                      value={blk.content}
                      onChange={(e) => void updateBlock(idx, { content: e.target.value })}
                    />
                  )}
                </div>
              ))}
            </div>

            <div className="section-box">
              <div className="section-title">
                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input
                    type="checkbox"
                    checked={activePreset.authorNote.enabled}
                    onChange={(e) => void updateAuthorNote({ enabled: e.target.checked })}
                  />
                  作者注释 (Author&apos;s Note @D)
                </label>
              </div>
              <textarea
                rows={3}
                style={{ width: '100%', marginBottom: 8 }}
                placeholder="在距离对话末尾指定深度插入文风/剧情导向注释..."
                value={activePreset.authorNote.content}
                onChange={(e) => void updateAuthorNote({ content: e.target.value })}
              />
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
                <div>
                  <label className="field-label">深度 @D</label>
                  <input
                    type="number"
                    min={0}
                    style={{ width: '100%' }}
                    value={activePreset.authorNote.depth}
                    onChange={(e) =>
                      void updateAuthorNote({ depth: Number(e.target.value) || 0 })
                    }
                  />
                </div>
                <div>
                  <label className="field-label">角色 Role</label>
                  <select
                    style={{ width: '100%' }}
                    value={activePreset.authorNote.role}
                    onChange={(e) =>
                      void updateAuthorNote({ role: e.target.value as MessageRole })
                    }
                  >
                    <option value="system">system</option>
                    <option value="user">user</option>
                    <option value="assistant">assistant</option>
                  </select>
                </div>
                <div>
                  <label className="field-label">间隔轮数</label>
                  <input
                    type="number"
                    min={1}
                    style={{ width: '100%' }}
                    value={activePreset.authorNote.interval}
                    onChange={(e) =>
                      void updateAuthorNote({ interval: Math.max(1, Number(e.target.value) || 1) })
                    }
                  />
                </div>
              </div>
            </div>
          </>
        )}

        {/* TAB 3: WORLD INFO / LOREBOOK */}
        {tab === 'lore' && (
          <>
            <div className="section-box">
              <div className="section-title">
                <span>世界书库 (World Info)</span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button className="btn btn-xs" onClick={() => loreInputRef.current?.click()}>
                    <Upload size={11} /> 导入
                  </button>
                  <button
                    className="btn btn-xs"
                    disabled={!activeLorebook || selectedLoreId === '__charbook__'}
                    onClick={async () => {
                      if (!activeLorebook) return;
                      const stJson = await bridgeClient.rpc<Record<string, unknown>>(
                        'lorebook.export',
                        { id: activeLorebook.id },
                      );
                      downloadBlobFile(`${activeLorebook.name}.json`, JSON.stringify(stJson, null, 2));
                    }}
                  >
                    <Download size={11} /> 导出
                  </button>
                </div>
                <input
                  ref={loreInputRef}
                  type="file"
                  accept=".json"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      const txt = await f.text();
                      await onImportLorebook(
                        JSON.parse(txt) as Record<string, unknown>,
                        f.name.replace(/\.json$/i, ''),
                      );
                    }
                    e.target.value = '';
                  }}
                />
              </div>

              <div className="field-group">
                <select
                  style={{ width: '100%' }}
                  value={selectedLoreId}
                  onChange={(e) => {
                    setSelectedLoreId(e.target.value);
                    setSelectedEntryIdx(0);
                  }}
                >
                  {activeCard?.characterBook && (
                    <option value="__charbook__">
                      [角色内嵌] {activeCard.characterBook.name}
                    </option>
                  )}
                  {lorebooks.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.entries.length} 条)
                    </option>
                  ))}
                </select>
              </div>

              {activeLorebook && selectedLoreId !== '__charbook__' && (
                <div style={{ display: 'flex', gap: 10, fontSize: 11.5, marginBottom: 8, flexWrap: 'wrap' }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <input
                      type="checkbox"
                      checked={settings.globalLorebookIds.includes(activeLorebook.id)}
                      onChange={() => void onToggleGlobalLorebook(activeLorebook.id)}
                    />
                    全局启用
                  </label>
                  {activeCard && (
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <input
                        type="checkbox"
                        checked={activeCard.boundLorebookIds.includes(activeLorebook.id)}
                        onChange={() => void onToggleCardLorebook(activeLorebook.id)}
                      />
                      绑定至「{activeCard.name}」
                    </label>
                  )}
                  <button
                    className="btn btn-xs btn-danger"
                    style={{ marginLeft: 'auto' }}
                    onClick={() => void onDeleteLorebook(activeLorebook.id)}
                  >
                    删除此书
                  </button>
                </div>
              )}

              {activeLorebook && (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                      扫描深度 {activeLorebook.scanDepth} · 预算 {activeLorebook.budgetCap}t · 最大递归{' '}
                      {activeLorebook.maxRecursionSteps}
                    </span>
                    <button
                      className="btn btn-xs btn-primary"
                      onClick={async () => {
                        const nextEntry: LorebookEntry = {
                          id: `entry-${Math.random().toString(36).slice(2, 8)}`,
                          uid: activeLorebook.entries.length,
                          title: '新世界书条目',
                          keys: ['关键词'],
                          secondaryKeys: [],
                          selective: false,
                          selectiveLogic: 'AND_ANY',
                          content: '',
                          enabled: true,
                          constant: false,
                          position: 'before_char',
                          depth: 4,
                          role: 'system',
                          order: 100,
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
                        await saveCurrentLorebook({
                          ...activeLorebook,
                          entries: [...activeLorebook.entries, nextEntry],
                        });
                        setSelectedEntryIdx(activeLorebook.entries.length);
                      }}
                    >
                      <Plus size={11} /> 加条目
                    </button>
                  </div>

                  <div style={{ maxHeight: 160, overflowY: 'auto', marginBottom: 8 }}>
                    {activeLorebook.entries.map((entry, idx) => (
                      <div
                        key={entry.id}
                        onClick={() => setSelectedEntryIdx(idx)}
                        style={{
                          padding: '5px 8px',
                          borderRadius: 6,
                          marginBottom: 4,
                          cursor: 'pointer',
                          fontSize: 12,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          border: `1px solid ${idx === selectedEntryIdx ? 'var(--accent)' : 'var(--border-secondary)'}`,
                          background: idx === selectedEntryIdx ? 'var(--accent-soft)' : 'var(--bg-secondary)',
                        }}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {entry.constant ? '🔵 ' : entry.enabled ? '🟢 ' : '⚪ '}
                          {entry.title}
                        </span>
                        <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                          #{entry.order}
                        </span>
                      </div>
                    ))}
                  </div>

                  {activeLorebook.entries[selectedEntryIdx] && (() => {
                    const entry = activeLorebook.entries[selectedEntryIdx];
                    return (
                      <div
                        style={{
                          borderTop: '1px solid var(--border-secondary)',
                          paddingTop: 8,
                        }}
                      >
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 }}>
                          <input
                            style={{ flex: 1 }}
                            value={entry.title}
                            onChange={(e) =>
                              void updateLoreEntry(selectedEntryIdx, { title: e.target.value })
                            }
                          />
                          <label style={{ fontSize: 11.5, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                            <input
                              type="checkbox"
                              checked={entry.enabled}
                              onChange={(e) =>
                                void updateLoreEntry(selectedEntryIdx, { enabled: e.target.checked })
                              }
                            />
                            启用
                          </label>
                          <label style={{ fontSize: 11.5, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                            <input
                              type="checkbox"
                              checked={entry.constant}
                              onChange={(e) =>
                                void updateLoreEntry(selectedEntryIdx, { constant: e.target.checked })
                              }
                            />
                            常驻
                          </label>
                        </div>

                        <div className="field-group">
                          <label className="field-label">主关键词（逗号分隔，支持 /regex/i）</label>
                          <input
                            style={{ width: '100%' }}
                            value={entry.keys.join(', ')}
                            onChange={(e) =>
                              void updateLoreEntry(selectedEntryIdx, {
                                keys: e.target.value
                                  .split(/[,，]/)
                                  .map((k) => k.trim())
                                  .filter(Boolean),
                              })
                            }
                          />
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px', gap: 6, marginBottom: 6 }}>
                          <div>
                            <label className="field-label">次级过滤键</label>
                            <input
                              style={{ width: '100%' }}
                              value={entry.secondaryKeys.join(', ')}
                              onChange={(e) => {
                                const sk = e.target.value
                                  .split(/[,，]/)
                                  .map((k) => k.trim())
                                  .filter(Boolean);
                                void updateLoreEntry(selectedEntryIdx, {
                                  secondaryKeys: sk,
                                  selective: sk.length > 0,
                                });
                              }}
                            />
                          </div>
                          <div>
                            <label className="field-label">过滤逻辑</label>
                            <select
                              style={{ width: '100%' }}
                              value={entry.selectiveLogic}
                              onChange={(e) =>
                                void updateLoreEntry(selectedEntryIdx, {
                                  selectiveLogic: e.target.value as SelectiveLogic,
                                })
                              }
                            >
                              <option value="AND_ANY">AND_ANY</option>
                              <option value="AND_ALL">AND_ALL</option>
                              <option value="NOT_ANY">NOT_ANY</option>
                              <option value="NOT_ALL">NOT_ALL</option>
                            </select>
                          </div>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 68px 68px', gap: 6, marginBottom: 6 }}>
                          <div>
                            <label className="field-label">插入位置</label>
                            <select
                              style={{ width: '100%' }}
                              value={entry.position}
                              onChange={(e) =>
                                void updateLoreEntry(selectedEntryIdx, {
                                  position: e.target.value as LorePlacement,
                                })
                              }
                            >
                              <option value="before_char">角色前</option>
                              <option value="after_char">角色后</option>
                              <option value="before_an">作者注前</option>
                              <option value="after_an">作者注后</option>
                              <option value="at_depth">@D 深度</option>
                            </select>
                          </div>
                          <div>
                            <label className="field-label">@D 深度</label>
                            <input
                              type="number"
                              min={0}
                              style={{ width: '100%' }}
                              value={entry.depth}
                              onChange={(e) =>
                                void updateLoreEntry(selectedEntryIdx, {
                                  depth: Number(e.target.value) || 0,
                                })
                              }
                            />
                          </div>
                          <div>
                            <label className="field-label">Order</label>
                            <input
                              type="number"
                              style={{ width: '100%' }}
                              value={entry.order}
                              onChange={(e) =>
                                void updateLoreEntry(selectedEntryIdx, {
                                  order: Number(e.target.value) || 100,
                                })
                              }
                            />
                          </div>
                        </div>

                        <div style={{ display: 'flex', gap: 10, fontSize: 11, marginBottom: 6 }}>
                          <label>
                            <input
                              type="checkbox"
                              checked={entry.excludeRecursion}
                              onChange={(e) =>
                                void updateLoreEntry(selectedEntryIdx, {
                                  excludeRecursion: e.target.checked,
                                })
                              }
                            />{' '}
                            不参与被递归
                          </label>
                          <label>
                            <input
                              type="checkbox"
                              checked={entry.preventRecursion}
                              onChange={(e) =>
                                void updateLoreEntry(selectedEntryIdx, {
                                  preventRecursion: e.target.checked,
                                })
                              }
                            />{' '}
                            禁止触发下级递归
                          </label>
                        </div>

                        <textarea
                          rows={4}
                          style={{ width: '100%' }}
                          value={entry.content}
                          onChange={(e) =>
                            void updateLoreEntry(selectedEntryIdx, { content: e.target.value })
                          }
                        />
                      </div>
                    );
                  })()}
                </>
              )}
            </div>
          </>
        )}

        {/* TAB 4: REGEX & INTERACTIVE FRONTEND CARDS */}
        {tab === 'regex' && (
          <>
            <div className="section-box">
              <div className="section-title">
                <span>正则脚本 ({currentRegexList.length})</span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <select
                    value={regexScope}
                    onChange={(e) => setRegexScope(e.target.value as 'card' | 'preset' | 'global')}
                    style={{ fontSize: 11, padding: '2px 6px' }}
                  >
                    <option value="card">当前角色卡绑定</option>
                    <option value="preset">当前预设绑定 ({activePreset?.regexScripts?.length || 0})</option>
                    <option value="global">全局脚本</option>
                  </select>
                  <button
                    className="btn btn-xs btn-primary"
                    onClick={() =>
                      void saveRegexList([
                        ...currentRegexList,
                        {
                          id: `rx-${Math.random().toString(36).slice(2, 8)}`,
                          scriptName: '新正则脚本',
                          findRegex: '/<tag>(.*?)<\\/tag>/g',
                          replaceString: '<tavern-card><div>$1</div></tavern-card>',
                          trimStrings: [],
                          placement: ['ai_output' as RegexPlacement],
                          disabled: false,
                          markdownOnly: true,
                          promptOnly: false,
                          runOnEdit: true,
                          minDepth: null,
                          maxDepth: null,
                        },
                      ])
                    }
                  >
                    <Plus size={11} /> 新增
                  </button>
                </div>
              </div>

              {currentRegexList.map((rx, idx) => (
                <div
                  key={rx.id}
                  style={{
                    border: '1px solid var(--border-secondary)',
                    borderRadius: 6,
                    padding: 8,
                    marginBottom: 8,
                    background: 'var(--bg-secondary)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, marginBottom: 6 }}>
                    <input
                      style={{ flex: 1, fontSize: 12, fontWeight: 600 }}
                      value={rx.scriptName}
                      onChange={(e) => {
                        const next = currentRegexList.map((s, i) =>
                          i === idx ? { ...s, scriptName: e.target.value } : s,
                        );
                        void saveRegexList(next);
                      }}
                    />
                    <button
                      className="btn btn-xs btn-danger"
                      onClick={() =>
                        void saveRegexList(currentRegexList.filter((_, i) => i !== idx))
                      }
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>

                  <div style={{ display: 'flex', gap: 10, fontSize: 11, marginBottom: 6, flexWrap: 'wrap' }}>
                    <label>
                      <input
                        type="checkbox"
                        checked={!rx.disabled}
                        onChange={(e) => {
                          const next = currentRegexList.map((s, i) =>
                            i === idx ? { ...s, disabled: !e.target.checked } : s,
                          );
                          void saveRegexList(next);
                        }}
                      />{' '}
                      启用
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={rx.markdownOnly}
                        onChange={(e) => {
                          const next = currentRegexList.map((s, i) =>
                            i === idx
                              ? {
                                  ...s,
                                  markdownOnly: e.target.checked,
                                }
                              : s,
                          );
                          void saveRegexList(next);
                        }}
                      />{' '}
                      仅前端渲染 (Display Only)
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={rx.promptOnly}
                        onChange={(e) => {
                          const next = currentRegexList.map((s, i) =>
                            i === idx
                              ? {
                                  ...s,
                                  promptOnly: e.target.checked,
                                }
                              : s,
                          );
                          void saveRegexList(next);
                        }}
                      />{' '}
                      仅上下文生效 (Prompt Only)
                    </label>
                  </div>

                  <div className="field-group">
                    <label className="field-label">Find Regex</label>
                    <input
                      style={{ width: '100%', fontFamily: 'var(--font-code)', fontSize: 11.5 }}
                      value={rx.findRegex}
                      onChange={(e) => {
                        const next = currentRegexList.map((s, i) =>
                          i === idx ? { ...s, findRegex: e.target.value } : s,
                        );
                        void saveRegexList(next);
                      }}
                    />
                  </div>

                  <div className="field-group">
                    <label className="field-label">
                      Replace With（使用 {'<tavern-card>...</tavern-card>'} 包裹可触发隔离沙盒交互卡片）
                    </label>
                    <textarea
                      rows={3}
                      style={{ width: '100%', fontFamily: 'var(--font-code)', fontSize: 11.5 }}
                      value={rx.replaceString}
                      onChange={(e) => {
                        const next = currentRegexList.map((s, i) =>
                          i === idx ? { ...s, replaceString: e.target.value } : s,
                        );
                        void saveRegexList(next);
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="section-box">
              <div className="section-title">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <CheckCircle2 size={13} /> 正则 & 前端沙盒卡片即时测试
                </span>
              </div>
              <textarea
                rows={2}
                style={{ width: '100%', marginBottom: 6, fontSize: 11.5 }}
                value={regexTestInput}
                onChange={(e) => setRegexTestInput(e.target.value)}
              />
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 4 }}>
                Prompt 阶段输出（深度 1）：<code>{previewPromptRegex || '(已剥离为空)'}</code>
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginBottom: 4 }}>
                Display 阶段渲染预览：
              </div>
              {previewDisplay.segments.map((seg, i) =>
                seg.kind === 'markdown' ? (
                  <div
                    key={i}
                    dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(seg.content) }}
                  />
                ) : (
                  <SandboxedCardFrame
                    key={i}
                    html={seg.content}
                    variables={{}}
                    onSendReply={() => {}}
                    onSetVariable={() => {}}
                  />
                ),
              )}
            </div>
          </>
        )}

        {/* TAB 5: MEMORY SUMMARIES */}
        {tab === 'memory' && (() => {
          const memCfg = normalizeMemoryPluginConfig(settings.memoryPlugin);
          const branchTurns = getActiveBranchUI(activeChat);
          const compressCutoff = Math.max(0, branchTurns.length - memCfg.recentFullFloors);

          return (
            <>
              <div className="section-box">
                <div className="section-title">
                  <span>🧠 滑动窗口记忆摘要 (Memory)</span>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 500 }}>
                    <input
                      type="checkbox"
                      checked={memCfg.enabled}
                      onChange={(e) => void onUpdateMemoryPlugin({ enabled: e.target.checked })}
                    />
                    启用记忆压缩
                  </label>
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginBottom: 10, lineHeight: 1.5 }}>
                  开启后，仅保留最近若干楼层全文，更早楼层自动压缩为简明摘要前情注入上下文，防止长程大世界卡爆 Token。
                </div>
                <div className="field-group">
                  <label className="field-label">保留原文楼层数 (recentFullFloors)</label>
                  <input
                    type="number"
                    min={2}
                    max={60}
                    value={memCfg.recentFullFloors}
                    onChange={(e) => {
                      const v = Number.parseInt(e.target.value, 10);
                      if (Number.isFinite(v)) {
                        void onUpdateMemoryPlugin({ recentFullFloors: Math.max(2, Math.min(60, v)) });
                      }
                    }}
                  />
                </div>
                <div className="field-group" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <label className="field-label" style={{ margin: 0 }}>
                    自动在 @D0 注入 &lt;memory_summary&gt; 摘要生成要求
                  </label>
                  <input
                    type="checkbox"
                    checked={memCfg.autoInjectPrompt}
                    onChange={(e) => void onUpdateMemoryPlugin({ autoInjectPrompt: e.target.checked })}
                  />
                </div>
                <div className="field-group">
                  <label className="field-label">摘要指令模板</label>
                  <textarea
                    rows={3}
                    value={memCfg.summaryPrompt}
                    onChange={(e) => void onUpdateMemoryPlugin({ summaryPrompt: e.target.value })}
                  />
                </div>
              </div>

              <div className="section-box">
                <div className="section-title">
                  <span>楼层记忆预览与微调 ({branchTurns.length} 楼)</span>
                  {memCfg.enabled && compressCutoff > 0 && (
                    <span className="pill-badge">前 {compressCutoff} 楼已压缩</span>
                  )}
                </div>
                {branchTurns.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>当前会话暂无楼层。</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {branchTurns.map((t, idx) => {
                      const n = t.node;
                      const isCompressed = memCfg.enabled && idx < compressCutoff;
                      const draftVal =
                        n.id in memoryDraftByNode
                          ? memoryDraftByNode[n.id]
                          : n.memorySummary ?? '';
                      const fallbackPreview = buildFallbackSummary(n.content, 110);
                      return (
                        <div
                          key={n.id}
                          style={{
                            padding: 8,
                            borderRadius: 6,
                            border: '1px solid var(--border-secondary)',
                            background: 'var(--bg-secondary)',
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              fontSize: 11,
                              marginBottom: 4,
                              color: 'var(--text-secondary)',
                            }}
                          >
                            <span>
                              #{idx + 1} · {n.name} ({n.role})
                            </span>
                            <span className="pill-badge">
                              {isCompressed ? '📦 摘要窗' : '📄 全文窗'}
                            </span>
                          </div>
                          <textarea
                            rows={2}
                            placeholder={`无显式摘要时自动回退：${fallbackPreview}`}
                            value={draftVal}
                            onChange={(e) =>
                              setMemoryDraftByNode((prev) => ({
                                ...prev,
                                [n.id]: e.target.value,
                              }))
                            }
                            style={{ fontSize: 11.5 }}
                          />
                          {activeChat && n.id in memoryDraftByNode && memoryDraftByNode[n.id] !== (n.memorySummary ?? '') && (
                            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
                              <button
                                className="btn btn-xs btn-primary"
                                onClick={async () => {
                                  await onUpdateNodeMemorySummary(
                                    activeChat.id,
                                    n.id,
                                    memoryDraftByNode[n.id],
                                  );
                                  setMemoryDraftByNode((prev) => {
                                    const next = { ...prev };
                                    delete next[n.id];
                                    return next;
                                  });
                                }}
                              >
                                保存摘要
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          );
        })()}
      </div>
    </div>
  );
};
