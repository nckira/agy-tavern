import React from 'react';
import { X } from 'lucide-react';
import type { PromptPreviewResult } from '../../core/types.ts';

interface PromptXRayModalProps {
  preview: PromptPreviewResult | null;
  loading: boolean;
  onClose: () => void;
}

export const PromptXRayModal: React.FC<PromptXRayModalProps> = ({
  preview,
  loading,
  onClose,
}) => {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <span>🔬 Prompt X-Ray — 实时上下文组装与世界书触发诊断</span>
          <button className="btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          {loading && <div style={{ padding: 20 }}>正在运行 Prompt Assembler 预演...</div>}
          {!loading && preview && (
            <>
              <div className="section-box">
                <div className="section-title">
                  <span>Token 预算分配</span>
                  <span>
                    {preview.totalTokens} / {preview.maxContextTokens} tokens（历史保留{' '}
                    {preview.historyIncludedCount}/{preview.historyTotalCount} 条）
                  </span>
                </div>
                <div
                  style={{
                    height: 10,
                    borderRadius: 999,
                    background: 'var(--bg-tertiary)',
                    overflow: 'hidden',
                    marginBottom: 10,
                  }}
                >
                  <div
                    style={{
                      width: `${Math.min(100, (preview.totalTokens / Math.max(1, preview.maxContextTokens)) * 100)}%`,
                      height: '100%',
                      background: 'var(--accent)',
                    }}
                  />
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {preview.tokenBreakdown.map((item, idx) => (
                    <span key={idx} className="pill-badge">
                      {item.label}: <strong>{item.tokens}t</strong>
                    </span>
                  ))}
                </div>
              </div>

              <div className="section-box">
                <div className="section-title">
                  <span>触发的世界书条目 ({preview.triggeredLore.length})</span>
                </div>
                {preview.triggeredLore.length === 0 ? (
                  <div style={{ color: 'var(--text-tertiary)', fontSize: 12 }}>
                    当前上下文未触发任何世界书条目。
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {preview.triggeredLore.map((tr, i) => (
                      <div
                        key={i}
                        style={{
                          padding: '6px 8px',
                          borderRadius: 6,
                          background: 'var(--bg-secondary)',
                          border: '1px solid var(--border-secondary)',
                          fontSize: 12,
                        }}
                      >
                        <strong>{tr.entryTitle}</strong>{' '}
                        <span style={{ color: 'var(--text-secondary)' }}>
                          ({tr.lorebookName}) · 命中键 <code>{tr.matchedKey}</code> · 递归层级 L
                          {tr.recursionStep} · 位置 {tr.position}
                          {tr.position === 'at_depth' ? `@D${tr.depth}(${tr.role})` : ''} ·{' '}
                          {tr.tokens}t
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="section-box">
                <div className="section-title">
                  <span>最终发送给模型的消息序列 ({preview.messages.length})</span>
                </div>
                {preview.messages.map((m, idx) => (
                  <div
                    key={idx}
                    style={{
                      marginBottom: 8,
                      padding: 8,
                      borderRadius: 6,
                      background: 'var(--bg-secondary)',
                      border: '1px solid var(--border-secondary)',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 11,
                        color: 'var(--text-secondary)',
                        marginBottom: 4,
                      }}
                    >
                      <strong>role: {m.role.toUpperCase()}</strong>
                      <span>{m.source || 'message'}</span>
                    </div>
                    <pre
                      style={{
                        margin: 0,
                        whiteSpace: 'pre-wrap',
                        fontFamily: 'var(--font-code)',
                        fontSize: 11.5,
                      }}
                    >
                      {m.content}
                    </pre>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
