import React, { useRef, useState } from 'react';
import {
  Download,
  FolderOpen,
  GitBranch,
  MessageSquarePlus,
  Pencil,
  Plus,
  Trash2,
  Upload,
  UserCircle2,
  Wand2,
  X,
} from 'lucide-react';
import { CARDMAKER_WORKSHOP_ID } from '../../core/cards/cardTemplates.ts';
import type { CharacterCard, ChatNode, ChatSession, UserPersona } from '../../core/types.ts';
import { bridgeClient } from '../bridge/mcpBridge.ts';
import { CardAvatar } from './CardAvatar.tsx';
import { downloadBlobFile, getActiveBranchUI } from '../utils/clientHelpers.ts';

interface LeftSidebarProps {
  cards: CharacterCard[];
  activeCardId: string;
  personas: UserPersona[];
  activePersonaId: string;
  chats: ChatSession[];
  activeChatId: string;
  onSelectCard: (cardId: string) => void;
  onImportCardFile: (file: File) => Promise<unknown>;
  onNewCard: () => void;
  onEditCard: (card: CharacterCard) => void;
  onSendCardToWorkshop?: (card: CharacterCard) => void;
  onDeleteCard: (cardId: string) => void;
  onSelectPersona: (personaId: string) => void;
  onSavePersona: (persona: Partial<UserPersona> & { name: string }) => Promise<void>;
  onDeletePersona: (personaId: string) => Promise<void>;
  onSelectChat: (chatId: string) => void;
  onNewChat: () => void;
  onDeleteChat: (chatId: string) => void;
  onImportJsonl: (file: File) => Promise<void>;
  onActivateNode: (nodeId: string) => Promise<void>;
}

export const LeftSidebar: React.FC<LeftSidebarProps> = ({
  cards,
  activeCardId,
  personas,
  activePersonaId,
  chats,
  activeChatId,
  onSelectCard,
  onImportCardFile,
  onNewCard,
  onEditCard,
  onSendCardToWorkshop,
  onDeleteCard,
  onSelectPersona,
  onSavePersona,
  onDeletePersona,
  onSelectChat,
  onNewChat,
  onDeleteChat,
  onImportJsonl,
  onActivateNode,
}) => {
  const cardInputRef = useRef<HTMLInputElement | null>(null);
  const jsonlInputRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [editingPersona, setEditingPersona] = useState<UserPersona | null>(null);
  const [showDagModal, setShowDagModal] = useState(false);
  const [exportedBanner, setExportedBanner] = useState<{ filePath: string; filename: string } | null>(null);

  const handleDiskExport = async (cardId: string) => {
    const res = await bridgeClient.rpc<{ filePath: string; filename: string }>('card.exportToDisk', {
      cardId,
      format: 'png',
    });
    setExportedBanner({ filePath: res.filePath, filename: res.filename });
  };

  const activeChat = chats.find((c) => c.id === activeChatId) || null;
  const activeBranchIds = new Set(getActiveBranchUI(activeChat).map((t) => t.node.id));

  const renderDagNodes = (parentId: string | null, depth: number): React.ReactNode => {
    if (!activeChat) return null;
    const ids =
      parentId === null
        ? activeChat.rootIds
        : activeChat.nodes[parentId]?.childrenIds || [];
    if (ids.length === 0) return null;

    return ids.map((id, idx) => {
      const node: ChatNode | undefined = activeChat.nodes[id];
      if (!node) return null;
      const isActive = activeBranchIds.has(id);
      return (
        <div key={id} style={{ marginLeft: depth > 0 ? 16 : 0, marginTop: 6 }}>
          <div
            onClick={() => {
              void onActivateNode(id);
              setShowDagModal(false);
            }}
            style={{
              padding: '6px 10px',
              borderRadius: 6,
              border: `1px solid ${isActive ? 'var(--accent)' : 'var(--border-secondary)'}`,
              background: isActive ? 'var(--accent-soft)' : 'var(--bg-primary)',
              cursor: 'pointer',
              fontSize: 12,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <strong>
                {node.role === 'user' ? '🧑 ' : '🎭 '}
                {node.name} {ids.length > 1 ? `[分支 ${idx + 1}/${ids.length}]` : ''}
              </strong>
              <span style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>
                {isActive ? '当前激活路径' : '点击切换'}
              </span>
            </div>
            <div
              style={{
                color: 'var(--text-secondary)',
                marginTop: 2,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {node.content.slice(0, 90)}
            </div>
          </div>
          {renderDagNodes(id, depth + 1)}
        </div>
      );
    });
  };

  return (
    <div
      className={`pane-left ${dragOver ? 'dropzone-active' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer.files?.[0];
        if (file) void onImportCardFile(file);
      }}
    >
      <div className="scroll-area">
        {/* Character Cards */}
        <div className="section-box">
          <div className="section-title">
            <span>角色卡 ({cards.length})</span>
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                className="btn btn-xs"
                title="导入 SillyTavern .png / .json 角色卡"
                onClick={() => cardInputRef.current?.click()}
              >
                <Upload size={12} /> 导入
              </button>
              <button className="btn btn-xs btn-primary" onClick={onNewCard}>
                <Plus size={12} /> 新建
              </button>
            </div>
          </div>
          <input
            ref={cardInputRef}
            type="file"
            accept=".png,.json,image/png,application/json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onImportCardFile(f);
              e.target.value = '';
            }}
          />

          <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 8 }}>
            支持直接拖拽 V2/V3 角色卡 .png 或 .json 到此处导入；点卡片右侧 🪄 可送回工坊让主理人继续深化
          </div>

          {exportedBanner && (
            <div
              style={{
                padding: '7px 9px',
                borderRadius: 7,
                background: 'rgba(52, 211, 153, 0.12)',
                border: '1px solid rgba(52, 211, 153, 0.38)',
                fontSize: 11.5,
                marginBottom: 8,
                wordBreak: 'break-all',
              }}
            >
              <div style={{ fontWeight: 600, color: 'var(--success)', marginBottom: 4 }}>
                ✅ 已导出：{exportedBanner.filename}
              </div>
              <div style={{ color: 'var(--text-secondary)', fontSize: 11, marginBottom: 6 }}>
                路径：{exportedBanner.filePath}
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-xs"
                  onClick={() =>
                    void bridgeClient.rpc('card.revealFile', { filePath: exportedBanner.filePath })
                  }
                >
                  <FolderOpen size={11} /> 打开所在文件夹
                </button>
                <button
                  type="button"
                  className="btn-ghost btn-xs"
                  onClick={() => setExportedBanner(null)}
                >
                  关闭
                </button>
              </div>
            </div>
          )}

          {cards.map((card) => {
            const active = card.id === activeCardId;
            return (
              <div
                key={card.id}
                className={`card-tile ${active ? 'active' : ''}`}
                onClick={() => onSelectCard(card.id)}
              >
                <CardAvatar
                  className="card-avatar"
                  filename={card.avatarFile}
                  alt={card.name}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    style={{
                      fontWeight: 600,
                      fontSize: 13,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {card.name}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                    {card.tags.slice(0, 2).join(' · ') || 'V2/V3 角色卡'}
                  </div>
                </div>
                <div
                  style={{ display: 'flex', flexDirection: 'column', gap: 2 }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    className="btn-ghost btn-xs"
                    title="在全能写卡台打开编辑"
                    onClick={() => onEditCard(card)}
                  >
                    <Pencil size={12} />
                  </button>
                  {card.id !== CARDMAKER_WORKSHOP_ID && onSendCardToWorkshop && (
                    <button
                      className="btn-ghost btn-xs"
                      title="送回织梦工坊让零奈/莉莉丝/诺艾尔继续深化或改写"
                      onClick={() => onSendCardToWorkshop(card)}
                    >
                      <Wand2 size={12} />
                    </button>
                  )}
                  <button
                    className="btn-ghost btn-xs"
                    title="导出 V2+V3 PNG 到本地 Downloads/AgyTavern导出的角色卡"
                    onClick={() => void handleDiskExport(card.id)}
                  >
                    <Download size={12} />
                  </button>
                  {cards.length > 1 && (
                    <button
                      className="btn-ghost btn-xs"
                      title="删除角色卡"
                      onClick={() => onDeleteCard(card.id)}
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Persona Switcher */}
        <div className="section-box">
          <div className="section-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <UserCircle2 size={13} /> 用户人设 (Persona)
            </span>
            <button
              className="btn btn-xs"
              onClick={() =>
                setEditingPersona({
                  id: '',
                  name: '新人设',
                  description: '',
                  position: 'before_char',
                  depth: 4,
                  role: 'system',
                  updatedAt: Date.now(),
                })
              }
            >
              <Plus size={12} /> 新增
            </button>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <select
              style={{ flex: 1, minWidth: 0 }}
              value={activePersonaId}
              onChange={(e) => onSelectPersona(e.target.value)}
            >
              {personas.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {personas.find((p) => p.id === activePersonaId) && (
              <button
                className="btn btn-xs"
                title="编辑当前人设"
                onClick={() =>
                  setEditingPersona(personas.find((p) => p.id === activePersonaId) || null)
                }
              >
                <Pencil size={12} />
              </button>
            )}
          </div>
        </div>

        {/* Chat Sessions & DAG */}
        <div className="section-box">
          <div className="section-title">
            <span>对话存档 ({chats.length})</span>
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                className="btn btn-xs"
                title="查看并跳转 DAG 分支时间线树"
                disabled={!activeChat}
                onClick={() => setShowDagModal(true)}
              >
                <GitBranch size={12} /> 分支树
              </button>
              <button className="btn btn-xs btn-primary" onClick={onNewChat}>
                <MessageSquarePlus size={12} /> 新开
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
            <button
              className="btn btn-xs"
              style={{ flex: 1 }}
              onClick={() => jsonlInputRef.current?.click()}
            >
              <Upload size={11} /> 导入 .jsonl
            </button>
            <button
              className="btn btn-xs"
              style={{ flex: 1 }}
              disabled={!activeChat}
              onClick={async () => {
                if (!activeChat) return;
                const res = await bridgeClient.rpc<{ filename: string; jsonl: string }>(
                  'chat.exportJsonl',
                  { chatId: activeChat.id },
                );
                downloadBlobFile(res.filename, res.jsonl, 'application/jsonl');
              }}
            >
              <Download size={11} /> 导出 .jsonl
            </button>
            <input
              ref={jsonlInputRef}
              type="file"
              accept=".jsonl,.txt"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void onImportJsonl(f);
                e.target.value = '';
              }}
            />
          </div>

          {chats.map((c) => {
            const isActive = c.id === activeChatId;
            const nodeCount = Object.keys(c.nodes).length;
            return (
              <div
                key={c.id}
                onClick={() => onSelectChat(c.id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  padding: '6px 8px',
                  borderRadius: 6,
                  marginBottom: 4,
                  cursor: 'pointer',
                  border: `1px solid ${isActive ? 'var(--accent)' : 'var(--border-secondary)'}`,
                  background: isActive ? 'var(--accent-soft)' : 'transparent',
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      fontSize: 12,
                      fontWeight: isActive ? 600 : 400,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {c.title}
                  </div>
                  <div style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                    {nodeCount} 个树节点
                  </div>
                </div>
                {chats.length > 1 && (
                  <button
                    className="btn-ghost btn-xs"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteChat(c.id);
                    }}
                  >
                    <Trash2 size={11} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Persona Edit Modal */}
      {editingPersona && (
        <div className="modal-backdrop" onClick={() => setEditingPersona(null)}>
          <div className="modal-card" style={{ width: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <span>{editingPersona.id ? '编辑用户人设' : '新建用户人设'}</span>
              <button className="btn-ghost" onClick={() => setEditingPersona(null)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              <div className="field-group">
                <label className="field-label">人设名称 ({'{{user}}'})</label>
                <input
                  style={{ width: '100%' }}
                  value={editingPersona.name}
                  onChange={(e) => setEditingPersona({ ...editingPersona, name: e.target.value })}
                />
              </div>
              <div className="field-group">
                <label className="field-label">人设详情 ({'{{persona}}'})</label>
                <textarea
                  rows={4}
                  style={{ width: '100%' }}
                  value={editingPersona.description}
                  onChange={(e) =>
                    setEditingPersona({ ...editingPersona, description: e.target.value })
                  }
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div className="field-group">
                  <label className="field-label">注入位置</label>
                  <select
                    style={{ width: '100%' }}
                    value={editingPersona.position}
                    onChange={(e) =>
                      setEditingPersona({
                        ...editingPersona,
                        position: e.target.value as UserPersona['position'],
                      })
                    }
                  >
                    <option value="before_char">角色设定前 (Prompt Block)</option>
                    <option value="after_char">跟随 Prompt Block 顺序</option>
                    <option value="at_depth">指定深度 (@D)</option>
                  </select>
                </div>
                <div className="field-group">
                  <label className="field-label">深度 @D (仅指定深度时)</label>
                  <input
                    type="number"
                    min={0}
                    style={{ width: '100%' }}
                    value={editingPersona.depth}
                    onChange={(e) =>
                      setEditingPersona({
                        ...editingPersona,
                        depth: Number(e.target.value) || 0,
                      })
                    }
                  />
                </div>
              </div>
            </div>
            <div className="modal-foot">
              {editingPersona.id && personas.length > 1 && (
                <button
                  className="btn btn-danger"
                  style={{ marginRight: 'auto' }}
                  onClick={async () => {
                    await onDeletePersona(editingPersona.id);
                    setEditingPersona(null);
                  }}
                >
                  删除
                </button>
              )}
              <button className="btn" onClick={() => setEditingPersona(null)}>
                取消
              </button>
              <button
                className="btn btn-primary"
                onClick={async () => {
                  await onSavePersona(editingPersona);
                  setEditingPersona(null);
                }}
              >
                保存人设
              </button>
            </div>
          </div>
        </div>
      )}

      {/* DAG Branch Tree Modal */}
      {showDagModal && activeChat && (
        <div className="modal-backdrop" onClick={() => setShowDagModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <span>🌿 对话时间线 DAG 分支树 ({Object.keys(activeChat.nodes).length} 节点)</span>
              <button className="btn-ghost" onClick={() => setShowDagModal(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">{renderDagNodes(null, 0)}</div>
          </div>
        </div>
      )}
    </div>
  );
};
