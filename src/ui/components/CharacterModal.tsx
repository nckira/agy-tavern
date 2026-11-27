import React, { useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import type { CharacterCard, MessageRole } from '../../core/types.ts';

interface CharacterModalProps {
  initialCard: CharacterCard | null;
  onSave: (card: CharacterCard) => Promise<void>;
  onClose: () => void;
}

export const CharacterModal: React.FC<CharacterModalProps> = ({
  initialCard,
  onSave,
  onClose,
}) => {
  const now = Date.now();
  const [card, setCard] = useState<CharacterCard>(
    initialCard || {
      id: `card-${Math.random().toString(36).slice(2, 10)}`,
      name: '新角色',
      description: '',
      personality: '',
      scenario: '',
      firstMes: '你好，{{user}}。',
      alternateGreetings: [],
      mesExample: '',
      creatorNotes: '',
      systemPrompt: '',
      postHistoryInstructions: '',
      tags: [],
      creator: 'User',
      characterVersion: '1.0',
      specVersion: 'v3',
      boundLorebookIds: [],
      depthPrompt: { prompt: '', depth: 4, role: 'system' },
      regexScripts: [],
      createdAt: now,
      updatedAt: now,
    },
  );
  const [tagsText, setTagsText] = useState((initialCard?.tags || []).join(', '));
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({
        ...card,
        tags: tagsText
          .split(/[,，]/)
          .map((t) => t.trim())
          .filter(Boolean),
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <span>{initialCard ? `编辑角色卡：${initialCard.name}` : '创建新角色卡 (V2/V3)'}</span>
          <button className="btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div className="field-group">
              <label className="field-label">角色名称 ({'{{char}}'})</label>
              <input
                style={{ width: '100%' }}
                value={card.name}
                onChange={(e) => setCard({ ...card, name: e.target.value })}
              />
            </div>
            <div className="field-group">
              <label className="field-label">标签（逗号分隔）</label>
              <input
                style={{ width: '100%' }}
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
              />
            </div>
          </div>

          <div className="field-group">
            <label className="field-label">角色设定 (Description)</label>
            <textarea
              rows={4}
              style={{ width: '100%' }}
              value={card.description}
              onChange={(e) => setCard({ ...card, description: e.target.value })}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div className="field-group">
              <label className="field-label">性格摘要 (Personality)</label>
              <textarea
                rows={3}
                style={{ width: '100%' }}
                value={card.personality}
                onChange={(e) => setCard({ ...card, personality: e.target.value })}
              />
            </div>
            <div className="field-group">
              <label className="field-label">场景背景 (Scenario)</label>
              <textarea
                rows={3}
                style={{ width: '100%' }}
                value={card.scenario}
                onChange={(e) => setCard({ ...card, scenario: e.target.value })}
              />
            </div>
          </div>

          <div className="field-group">
            <label className="field-label">主开场白 (First Message)</label>
            <textarea
              rows={4}
              style={{ width: '100%' }}
              value={card.firstMes}
              onChange={(e) => setCard({ ...card, firstMes: e.target.value })}
            />
          </div>

          <div className="field-group">
            <div className="section-title">
              <span>备选开场白 ({card.alternateGreetings.length})</span>
              <button
                className="btn btn-xs"
                onClick={() =>
                  setCard({ ...card, alternateGreetings: [...card.alternateGreetings, ''] })
                }
              >
                <Plus size={12} /> 添加开场白
              </button>
            </div>
            {card.alternateGreetings.map((g, idx) => (
              <div key={idx} style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                <textarea
                  rows={2}
                  style={{ flex: 1 }}
                  value={g}
                  onChange={(e) => {
                    const next = [...card.alternateGreetings];
                    next[idx] = e.target.value;
                    setCard({ ...card, alternateGreetings: next });
                  }}
                />
                <button
                  className="btn btn-xs btn-danger"
                  onClick={() =>
                    setCard({
                      ...card,
                      alternateGreetings: card.alternateGreetings.filter((_, i) => i !== idx),
                    })
                  }
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>

          <div className="field-group">
            <label className="field-label">对话示例 (Example Dialogues，使用 {'<START>'} 分段)</label>
            <textarea
              rows={3}
              style={{ width: '100%' }}
              value={card.mesExample}
              onChange={(e) => setCard({ ...card, mesExample: e.target.value })}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div className="field-group">
              <label className="field-label">覆盖主系统提示词 (可选，支持 {'{{original}}'})</label>
              <textarea
                rows={2}
                style={{ width: '100%' }}
                value={card.systemPrompt}
                onChange={(e) => setCard({ ...card, systemPrompt: e.target.value })}
              />
            </div>
            <div className="field-group">
              <label className="field-label">历史后指令 (Post-History Instructions)</label>
              <textarea
                rows={2}
                style={{ width: '100%' }}
                value={card.postHistoryInstructions}
                onChange={(e) =>
                  setCard({ ...card, postHistoryInstructions: e.target.value })
                }
              />
            </div>
          </div>

          <div className="section-box">
            <div className="section-title">角色深度提示词 (Character Depth Prompt @D)</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 90px 110px', gap: 8 }}>
              <input
                placeholder="例如：[状态提醒] ..."
                value={card.depthPrompt.prompt}
                onChange={(e) =>
                  setCard({
                    ...card,
                    depthPrompt: { ...card.depthPrompt, prompt: e.target.value },
                  })
                }
              />
              <input
                type="number"
                min={0}
                value={card.depthPrompt.depth}
                onChange={(e) =>
                  setCard({
                    ...card,
                    depthPrompt: { ...card.depthPrompt, depth: Number(e.target.value) || 0 },
                  })
                }
              />
              <select
                value={card.depthPrompt.role}
                onChange={(e) =>
                  setCard({
                    ...card,
                    depthPrompt: { ...card.depthPrompt, role: e.target.value as MessageRole },
                  })
                }
              >
                <option value="system">system</option>
                <option value="user">user</option>
                <option value="assistant">assistant</option>
              </select>
            </div>
          </div>
        </div>

        <div className="modal-foot">
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={saving} onClick={handleSave}>
            {saving ? '保存中...' : '保存角色卡'}
          </button>
        </div>
      </div>
    </div>
  );
};
