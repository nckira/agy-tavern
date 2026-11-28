import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Dices,
  GitFork,
  MessageSquarePlus,
  Microscope,
  PanelLeft,
  PanelRight,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Square,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { CARDMAKER_WORKSHOP_ID } from '../../core/cards/cardTemplates.ts';
import type {
  CharacterCard,
  ChatSession,
  ConnectionProfile,
  RegexScript,
  UserPersona,
} from '../../core/types.ts';
import { extractStructuredState, serializeStructuredToFlat } from '../../core/mvu/mvuEngine.ts';
import { CardAvatar } from './CardAvatar.tsx';
import {
  extractRenderedSegments,
  getActiveBranchUI,
  renderSafeMarkdown,
  rollDiceClient,
} from '../utils/clientHelpers.ts';
import { SandboxedCardFrame, type SandboxedCardMessage } from './SandboxedCardFrame.tsx';
import {
  CharacterSpriteFloat,
  DEFAULT_STAGE_CONFIG,
  StageBackdrop,
  type StageConfig,
} from './VisualStageLayer.tsx';

interface ChatCanvasProps {
  card: CharacterCard | null;
  persona: UserPersona;
  chat: ChatSession | null;
  connections: ConnectionProfile[];
  activeConnectionId: string;
  globalVariables: Record<string, string>;
  effectiveScripts: RegexScript[];
  theme?: 'dark' | 'light';
  stageConfig?: StageConfig;
  proseBeautifierScripts?: Array<{ name: string; content: string }>;
  proxyBaseUrl?: string;
  proxyToken?: string;
  isGenerating: boolean;
  streamingText: string;
  streamingThinking: string;
  generationError: string | null;
  composerText: string;
  showLeft: boolean;
  showRight: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onComposerChange: (val: string) => void;
  onSelectConnection: (connId: string) => void;
  onToggleDirectorDelivery?: (mode: 'stream' | 'tool') => Promise<void>;
  onSendMessage: (overrideText?: string) => Promise<void>;
  onAbortGeneration: () => Promise<void>;
  onRegenerateNode: (nodeId: string) => Promise<void>;
  onSwipe: (nodeId: string, dir: 'prev' | 'next') => Promise<void>;
  onEditNode: (nodeId: string, content: string, mode: 'inplace' | 'fork') => Promise<void>;
  onDeleteNode: (nodeId: string) => Promise<void>;
  onSetChatVariable: (key: string, value: string, remove?: boolean) => Promise<void>;
  onMutateVariables?: (scope: string, nextVars: Record<string, unknown>) => Promise<void> | void;
  onRunSlash?: (script: string) => Promise<string | void>;
  onCreateCardFromDraft?: (
    draft: Record<string, unknown>,
    switchToCard: boolean,
  ) => Promise<{ id: string; name: string; switched?: boolean }>;
  onRecaptureHostReply?: () => Promise<void>;
  onOpenMvuDrawer?: () => void;
  onNewChat: () => Promise<void>;
  onOpenXRay: () => void;
  allCards?: CharacterCard[];
  onLoadCardIntoWorkshop?: (targetCard: CharacterCard) => Promise<void>;
  onImportFileIntoWorkshop?: (file: File) => Promise<void>;
}

export const ChatCanvas: React.FC<ChatCanvasProps> = ({
  card,
  persona,
  chat,
  connections,
  activeConnectionId,
  globalVariables,
  effectiveScripts,
  theme = 'dark',
  stageConfig = DEFAULT_STAGE_CONFIG,
  proseBeautifierScripts,
  proxyBaseUrl,
  proxyToken,
  isGenerating,
  streamingText,
  streamingThinking,
  generationError,
  composerText,
  showLeft,
  showRight,
  onToggleLeft,
  onToggleRight,
  onComposerChange,
  onSelectConnection,
  onToggleDirectorDelivery,
  onSendMessage,
  onAbortGeneration,
  onRegenerateNode,
  onSwipe,
  onEditNode,
  onDeleteNode,
  onSetChatVariable,
  onMutateVariables,
  onRunSlash,
  onCreateCardFromDraft,
  onRecaptureHostReply,
  onOpenMvuDrawer,
  onNewChat,
  onOpenXRay,
  allCards = [],
  onLoadCardIntoWorkshop,
  onImportFileIntoWorkshop,
}) => {
  const workshopFileInputRef = useRef<HTMLInputElement | null>(null);
  const nonWorkshopCards = allCards.filter((c) => c.id !== CARDMAKER_WORKSHOP_ID);
  const [selectedReloadCardId, setSelectedReloadCardId] = useState<string>('');
  const [workshopReloadToast, setWorkshopReloadToast] = useState<string>('');
  const feedRef = useRef<HTMLDivElement | null>(null);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [addingVar, setAddingVar] = useState(false);
  const [newVarKey, setNewVarKey] = useState('');
  const [newVarVal, setNewVarVal] = useState('');
  const [showVarStrip, setShowVarStrip] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('agy_tavern_show_var_strip') === '1';
    } catch {
      return false;
    }
  });

  const toggleVarStrip = (next: boolean) => {
    setShowVarStrip(next);
    try {
      window.localStorage.setItem('agy_tavern_show_var_strip', next ? '1' : '0');
    } catch {
      // ignore storage quota errors
    }
  };

  const timeline = getActiveBranchUI(chat);
  const latestNode = timeline[timeline.length - 1]?.node;
  const activeConn = connections.find((c) => c.id === activeConnectionId) || connections[0];
  const isHostBridge = activeConn?.driver === 'agy-host-bridge';
  const activeVars = latestNode?.variablesSnapshot || {};
  const activeStructuredVars = extractStructuredState(
    activeVars,
    latestNode?.structuredVariables,
  );
  const mvuMirrorMap =
    Object.keys(activeStructuredVars).length > 0
      ? serializeStructuredToFlat(activeStructuredVars, {})
      : {};
  const standaloneFlatVars = Object.entries(activeVars).filter(
    ([k]) =>
      k !== '__mvu_stat_data__' &&
      k !== 'stat_data' &&
      !(k in mvuMirrorMap) &&
      !k.startsWith('stat_data.'),
  );
  const sandboxMessages: SandboxedCardMessage[] = timeline.map((t, i) => ({
    message_id: i,
    name: t.node.name,
    role: t.node.role,
    message: t.node.content,
  }));

  useEffect(() => {
    const el = feedRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [timeline.length, streamingText]);

  return (
    <div className="pane-center">
      <StageBackdrop config={stageConfig} />
      {/* Chat Header */}
      <div className="chat-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <button
            className="btn-ghost btn-xs desktop-only-toggle"
            title={showLeft ? '隐藏左侧边栏' : '展开左侧边栏'}
            onClick={onToggleLeft}
          >
            <PanelLeft size={15} />
          </button>
          {card && (
            <CardAvatar
              className="msg-avatar"
              filename={card.avatarFile}
              alt={card.name}
            />
          )}
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>
              {card?.name || '未选择角色'}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
              扮演身份：{persona.name} · {timeline.length} 轮对话
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Cpu size={13} color="var(--text-secondary)" />
            <select
              style={{ maxWidth: 220, padding: '4px 8px', fontSize: 12 }}
              value={activeConnectionId}
              onChange={(e) => onSelectConnection(e.target.value)}
              title="随时切换外部/本地 API 或 Antigravity 原生模型"
            >
              {connections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.driver === 'agy-host-bridge' ? '⚡ ' : ''}
                  {c.name}
                </option>
              ))}
            </select>
            {isHostBridge &&
              (activeConn?.agyBridgeMode ?? 'director-hook') === 'director-hook' &&
              onToggleDirectorDelivery && (
                <button
                  className="btn btn-xs"
                  disabled={isGenerating}
                  onClick={() =>
                    void onToggleDirectorDelivery(
                      activeConn?.agyDirectorDelivery === 'tool' ? 'stream' : 'tool',
                    )
                  }
                  title={
                    activeConn?.agyDirectorDelivery === 'tool'
                      ? '当前：Tool Call 交稿（tavern_commit_turn，适合高尺度）；点击切换为纯文本真流式'
                      : '当前：纯文本真流式（实时打字机）；点击切换为 Tool Call 交稿'
                  }
                >
                  {activeConn?.agyDirectorDelivery === 'tool' ? '🛡️ Tool交稿' : '⚡ 流式'}
                </button>
              )}
          </div>

          <button
            className="btn btn-xs"
            disabled={!card || isGenerating}
            onClick={() => void onNewChat()}
            title="开启一段全新的对话存档（旧存档仍保留在左侧列表）"
          >
            <MessageSquarePlus size={13} /> 新开存档
          </button>

          <button className="btn btn-xs" onClick={onOpenXRay} title="查看 Prompt 组装详情与世界书触发链">
            <Microscope size={13} /> Prompt X-Ray
          </button>

          <button
            className="btn-ghost btn-xs desktop-only-toggle"
            title={showRight ? '隐藏右侧控制台' : '展开右侧控制台'}
            onClick={onToggleRight}
          >
            <PanelRight size={15} />
          </button>
        </div>
      </div>

      {/* Workshop Card Reload & External Import Strip */}
      {card?.id === CARDMAKER_WORKSHOP_ID && (onLoadCardIntoWorkshop || onImportFileIntoWorkshop) && (
        <div
          style={{
            position: 'relative',
            zIndex: 1,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            padding: '7px 14px',
            background: 'var(--accent-soft)',
            borderBottom: '1px solid var(--border-primary)',
            fontSize: 12,
          }}
        >
          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Wand2 size={13} /> 老卡/外部卡回炉深化：
          </strong>

          {nonWorkshopCards.length > 0 && onLoadCardIntoWorkshop && (
            <>
              <select
                style={{ fontSize: 12, padding: '3px 7px', maxWidth: 200 }}
                value={selectedReloadCardId || nonWorkshopCards[0]?.id || ''}
                onChange={(e) => setSelectedReloadCardId(e.target.value)}
              >
                {nonWorkshopCards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-xs btn-primary"
                onClick={async () => {
                  const target =
                    nonWorkshopCards.find((c) => c.id === selectedReloadCardId) ||
                    nonWorkshopCards[0];
                  if (!target) return;
                  await onLoadCardIntoWorkshop(target);
                  setWorkshopReloadToast(`✅ 已把《${target.name}》全稿灌入工坊蓝图，直接发消息让主理人改吧！`);
                  setTimeout(() => setWorkshopReloadToast(''), 4500);
                }}
              >
                📥 载入选中卡继续写
              </button>
            </>
          )}

          {onImportFileIntoWorkshop && (
            <>
              <input
                ref={workshopFileInputRef}
                type="file"
                accept=".png,.json,image/png,application/json"
                style={{ display: 'none' }}
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (!f) return;
                  await onImportFileIntoWorkshop(f);
                  setWorkshopReloadToast(`✅ 已导入外部卡「${f.name}」并灌入工坊蓝图！`);
                  setTimeout(() => setWorkshopReloadToast(''), 4500);
                }}
              />
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => workshopFileInputRef.current?.click()}
              >
                <Upload size={12} /> 📂 导入别处下载的 .png / .json 卡进工坊
              </button>
            </>
          )}

          {workshopReloadToast && (
            <span style={{ color: 'var(--success)', fontWeight: 600 }}>{workshopReloadToast}</span>
          )}
        </div>
      )}

      {/* Message Feed */}
      <div className="chat-feed" ref={feedRef}>
        {timeline.map((turn, idx) => {
          const { node, swipeIndex, swipeTotal } = turn;
          const isEditing = editingNodeId === node.id;
          const depth = timeline.length - 1 - idx;
          const isLatestAssistant = idx === timeline.length - 1 && node.role === 'assistant';

          const { segments, inlineThinking } = extractRenderedSegments(node.content, {
            depth,
            role: node.role,
            scripts: effectiveScripts,
            macroCtx: {
              charName: card?.name || 'Character',
              userName: persona.name,
              personaDescription: persona.description,
              charDescription: card?.description,
              charPersonality: card?.personality,
              scenario: card?.scenario,
              chatVariables: node.variablesSnapshot,
              globalVariables,
            },
          });

          const combinedThinking = [node.reasoning, inlineThinking].filter(Boolean).join('\n');

          return (
            <div key={node.id} className={`msg-card ${node.role === 'user' ? 'user' : ''}`}>
              <div className="msg-header">
                <div className="msg-author">
                  <span>{node.role === 'user' ? `🧑 ${node.name}` : `🎭 ${node.name}`}</span>
                  {node.modelInfo?.model && (
                    <span className="msg-meta-tag">({node.modelInfo.model})</span>
                  )}
                </div>

                <div className="msg-actions">
                  {!isEditing && (
                    <button
                      className="btn-ghost btn-xs"
                      title="编辑此楼层（支持原位保存或分支分叉）"
                      onClick={() => {
                        setEditingNodeId(node.id);
                        setEditingText(node.content);
                      }}
                    >
                      <Pencil size={12} />
                    </button>
                  )}
                  {node.role === 'assistant' && idx > 0 && !isGenerating && (
                    <button
                      className="btn-ghost btn-xs"
                      title="从此层重新生成一条 Swipe 分支"
                      onClick={() => void onRegenerateNode(node.id)}
                    >
                      <RotateCcw size={12} />
                    </button>
                  )}
                  {timeline.length > 1 && !isGenerating && (
                    <button
                      className="btn-ghost btn-xs"
                      title="删除此节点及其后续分支"
                      onClick={() => void onDeleteNode(node.id)}
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>
              </div>

              {isEditing ? (
                <div>
                  <textarea
                    rows={5}
                    style={{ width: '100%', marginBottom: 8 }}
                    value={editingText}
                    onChange={(e) => setEditingText(e.target.value)}
                  />
                  <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                    <button className="btn btn-xs" onClick={() => setEditingNodeId(null)}>
                      <X size={12} /> 取消
                    </button>
                    <button
                      className="btn btn-xs"
                      title="创建一个平行时间线分支，保留原回复"
                      onClick={async () => {
                        await onEditNode(node.id, editingText, 'fork');
                        setEditingNodeId(null);
                      }}
                    >
                      <GitFork size={12} /> 派生新分支 (Fork)
                    </button>
                    <button
                      className="btn btn-xs btn-primary"
                      onClick={async () => {
                        await onEditNode(node.id, editingText, 'inplace');
                        setEditingNodeId(null);
                      }}
                    >
                      <Check size={12} /> 保存原节点
                    </button>
                  </div>
                </div>
              ) : (
                <div className="msg-body">
                  {combinedThinking && (
                    <details className="think-details">
                      <summary>💭 思维推理过程</summary>
                      <pre style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>{combinedThinking}</pre>
                    </details>
                  )}
                  {segments.map((seg, sIdx) =>
                    seg.kind === 'markdown' ? (
                      proseBeautifierScripts &&
                      proseBeautifierScripts.length > 0 &&
                      node.role === 'assistant' &&
                      idx >= timeline.length - 10 ? (
                        <SandboxedCardFrame
                          key={sIdx}
                          html={renderSafeMarkdown(seg.content)}
                          proseBeautifierScripts={proseBeautifierScripts}
                          charName={card?.name}
                          messageId={idx}
                          variables={node.variablesSnapshot}
                          structuredVariables={extractStructuredState(
                            node.variablesSnapshot,
                            node.structuredVariables,
                          )}
                          globalVariables={globalVariables}
                          messages={sandboxMessages}
                          composerText={composerText}
                          theme={theme}
                          proxyBaseUrl={proxyBaseUrl}
                          proxyToken={proxyToken}
                          onSendReply={(text) => void onSendMessage(text)}
                          onComposerAction={(mode, text) => {
                            if (mode === 'send') {
                              void onSendMessage(text);
                            } else if (mode === 'append') {
                              onComposerChange(composerText ? `${composerText}\n${text}` : text);
                            } else {
                              onComposerChange(text);
                            }
                          }}
                          onSetVariable={(k, v) => void onSetChatVariable(k, v)}
                          onMutateVariables={onMutateVariables}
                          onRunSlash={onRunSlash}
                          onCreateCardFromDraft={onCreateCardFromDraft}
                        />
                      ) : (
                        <div
                          key={sIdx}
                          dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(seg.content) }}
                        />
                      )
                    ) : (
                      <SandboxedCardFrame
                        key={sIdx}
                        html={seg.content}
                        variables={node.variablesSnapshot}
                        structuredVariables={extractStructuredState(
                          node.variablesSnapshot,
                          node.structuredVariables,
                        )}
                        globalVariables={globalVariables}
                        messages={sandboxMessages}
                        composerText={composerText}
                        theme={theme}
                        proxyBaseUrl={proxyBaseUrl}
                        proxyToken={proxyToken}
                        onSendReply={(text) => void onSendMessage(text)}
                        onComposerAction={(mode, text) => {
                          if (mode === 'send') {
                            void onSendMessage(text);
                          } else if (mode === 'append') {
                            onComposerChange(composerText ? `${composerText}\n${text}` : text);
                          } else {
                            onComposerChange(text);
                          }
                        }}
                        onSetVariable={(k, v) => void onSetChatVariable(k, v)}
                        onMutateVariables={onMutateVariables}
                        onRunSlash={onRunSlash}
                        onCreateCardFromDraft={onCreateCardFromDraft}
                      />
                    ),
                  )}
                </div>
              )}

              {(swipeTotal > 1 || isLatestAssistant) && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
                  <div className="swipe-bar">
                    <button
                      className="btn-ghost btn-xs"
                      disabled={swipeTotal <= 1 || isGenerating}
                      onClick={() => void onSwipe(node.id, 'prev')}
                      title="上一条分支"
                    >
                      <ChevronLeft size={13} />
                    </button>
                    <span>
                      {swipeIndex + 1} / {swipeTotal}
                    </span>
                    <button
                      className="btn-ghost btn-xs"
                      disabled={swipeTotal <= 1 || isGenerating}
                      onClick={() => void onSwipe(node.id, 'next')}
                      title="下一条分支"
                    >
                      <ChevronRight size={13} />
                    </button>
                  </div>
                  {isLatestAssistant && idx > 0 && !isGenerating && (
                    <button
                      className="btn btn-xs"
                      onClick={() => void onRegenerateNode(node.id)}
                      title="生成一条新的同层 Swipe 回复"
                    >
                      <RotateCcw size={11} /> 新 Swipe
                    </button>
                  )}
                </div>
              )}

              {idx === timeline.length - 1 &&
                node.role === 'user' &&
                isHostBridge &&
                !isGenerating &&
                onRecaptureHostReply && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      marginTop: 8,
                      paddingTop: 8,
                      borderTop: '1px dashed var(--border-subtle, rgba(148,163,184,0.22))',
                      fontSize: 11.5,
                      color: 'var(--text-secondary)',
                      flexWrap: 'wrap',
                    }}
                  >
                    <span>⏳ 宿主模型还在写或刚写完？可重新扫日志抓回回复</span>
                    <button
                      className="btn btn-xs btn-primary"
                      onClick={() => void onRecaptureHostReply()}
                    >
                      <RefreshCw size={11} /> 重新捕捉宿主回复
                    </button>
                  </div>
                )}
            </div>
          );
        })}

        {isGenerating && (
          <div className="msg-card">
            <div className="msg-header">
              <div className="msg-author">
                <span>🎭 {card?.name || 'AI'}</span>
                <span className="pill-badge">正在流式生成...</span>
              </div>
              <button className="btn btn-xs btn-danger" onClick={() => void onAbortGeneration()}>
                <Square size={11} /> 停止
              </button>
            </div>
            <div className="msg-body">
              {streamingThinking && (
                <details className="think-details" open>
                  <summary>💭 正在思考...</summary>
                  <pre style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>{streamingThinking}</pre>
                </details>
              )}
              {streamingText ? (
                <div
                  dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(streamingText) }}
                />
              ) : (
                <span style={{ color: 'var(--text-tertiary)' }}>等待模型首字输出...</span>
              )}
            </div>
          </div>
        )}

        {generationError && (
          <div
            className="msg-card"
            style={{
              borderColor: 'rgba(248, 113, 113, 0.5)',
              color: 'var(--danger)',
              fontSize: 12.5,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <span>⚠️ {generationError}</span>
            {isHostBridge && !isGenerating && onRecaptureHostReply && (
              <button
                className="btn btn-xs btn-primary"
                onClick={() => void onRecaptureHostReply()}
                title="从宿主会话 transcript.jsonl 重新检索并抓回本轮回复"
              >
                🔄 重新捕捉宿主回复
              </button>
            )}
          </div>
        )}
      </div>

      {/* Live Chat Variables Watch Bar (collapsible, hidden by default) */}
      {showVarStrip && (
        <div className="var-strip">
          <span style={{ color: 'var(--text-tertiary)', fontWeight: 600 }}>变量快照:</span>
          {standaloneFlatVars.length === 0 ? (
            <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
              暂无独立扁平变量（MVU 嵌套变量请在「状态树」中查看）
            </span>
          ) : (
            standaloneFlatVars.slice(0, 12).map(([k, v]) => (
              <span key={k} className="var-pill" title={`${k}=${v}`}>
                <strong>{k}</strong>={v.length > 24 ? `${v.slice(0, 24)}…` : v}
                <button
                  className="btn-ghost btn-xs"
                  style={{ padding: '0 2px' }}
                  title="移除变量"
                  onClick={() => void onSetChatVariable(k, '', true)}
                >
                  ×
                </button>
              </span>
            ))
          )}
          {addingVar ? (
            <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
              <input
                placeholder="变量名"
                style={{ width: 80, padding: '2px 5px', fontSize: 11 }}
                value={newVarKey}
                onChange={(e) => setNewVarKey(e.target.value)}
              />
              <input
                placeholder="值"
                style={{ width: 90, padding: '2px 5px', fontSize: 11 }}
                value={newVarVal}
                onChange={(e) => setNewVarVal(e.target.value)}
              />
              <button
                className="btn btn-xs btn-primary"
                onClick={async () => {
                  if (newVarKey.trim()) {
                    await onSetChatVariable(newVarKey.trim(), newVarVal);
                  }
                  setNewVarKey('');
                  setNewVarVal('');
                  setAddingVar(false);
                }}
              >
                保存
              </button>
              <button className="btn btn-xs" onClick={() => setAddingVar(false)}>
                取消
              </button>
            </span>
          ) : (
            <button className="btn btn-xs" onClick={() => setAddingVar(true)}>
              <Plus size={11} /> 变量
            </button>
          )}
          <div style={{ marginLeft: 'auto', display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            {onOpenMvuDrawer && (
              <button
                className="btn btn-xs"
                onClick={onOpenMvuDrawer}
                title="打开 MVU 嵌套状态树检视与编辑抽屉"
              >
                📊 状态树 (MVU)
              </button>
            )}
            <button
              className="btn-ghost btn-xs"
              onClick={() => toggleVarStrip(false)}
              title="收起变量快照栏"
            >
              收起
            </button>
          </div>
        </div>
      )}

      {/* Composer */}
      <div className="composer">
        <div className="composer-row">
          <textarea
            placeholder={`以「${persona.name}」的身份输入对话或行动...（Ctrl + Enter 发送）`}
            value={composerText}
            onChange={(e) => onComposerChange(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !isGenerating) {
                e.preventDefault();
                void onSendMessage();
              }
            }}
          />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {isGenerating ? (
              <button
                className="btn btn-danger"
                style={{ height: 52 }}
                onClick={() => void onAbortGeneration()}
              >
                <Square size={14} /> 停止
              </button>
            ) : (
              <button
                className="btn btn-primary"
                style={{ height: 52 }}
                disabled={!chat || !composerText.trim()}
                onClick={() => void onSendMessage()}
              >
                <Send size={14} /> 发送
              </button>
            )}
          </div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: 'var(--text-tertiary)' }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              className="btn btn-xs"
              onClick={() => {
                const r = rollDiceClient('1d20');
                onComposerChange(`${composerText ? composerText + ' ' : ''}（掷骰 1d20 = ${r}）`);
              }}
            >
              <Dices size={12} /> 1d20
            </button>
            <button
              className="btn btn-xs"
              onClick={() =>
                onComposerChange(`${composerText}${composerText ? '\n' : ''}{{char}}`)
              }
            >
              + {'{{char}}'}
            </button>
            <button
              className="btn btn-xs"
              onClick={() =>
                onComposerChange(`${composerText}${composerText ? '\n' : ''}{{user}}`)
              }
            >
              + {'{{user}}'}
            </button>
            <button
              className="btn btn-xs"
              onClick={() => toggleVarStrip(!showVarStrip)}
              title={showVarStrip ? '隐藏变量快照栏' : '展开扁平变量快照栏'}
            >
              🏷️ 变量栏{standaloneFlatVars.length > 0 ? ` (${standaloneFlatVars.length})` : ''}
            </button>
            {onOpenMvuDrawer && (
              <button
                className="btn btn-xs"
                onClick={onOpenMvuDrawer}
                title="打开 MVU 嵌套状态树检视与编辑抽屉"
              >
                📊 状态树 (MVU)
              </button>
            )}
          </div>
          <span>支持 {'{{macro}}'} / EJS 模板与世界书即时关键词触发</span>
        </div>
      </div>

      <CharacterSpriteFloat
        config={stageConfig}
        card={card}
        latestMessage={latestNode || null}
        structuredVariables={activeStructuredVars}
        flatVariables={activeVars}
      />
    </div>
  );
};
