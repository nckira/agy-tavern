import React, { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Compass,
  GitBranch,
  GitFork,
  Layers,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { ChatNode, ChatSession } from '../../core/types.ts';
import '../visualStage.css';

export interface BranchTreeModalProps {
  open: boolean;
  chat: ChatSession | null;
  onClose: () => void;
  onActivateNode: (nodeId: string) => Promise<void> | void;
  onDeleteSubtree?: (nodeId: string) => Promise<void> | void;
}

interface TreeStats {
  totalNodes: number;
  forkPoints: number;
  maxDepth: number;
  activeLength: number;
  activeLeafId: string | null;
}

function formatPreview(rawContent: string, maxLen = 60): string {
  const stripped = rawContent
    .replace(/<UpdateVariable>[\s\S]*?<\/UpdateVariable>/gi, '')
    .replace(/<JSONPatch>[\s\S]*?<\/JSONPatch>/gi, '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return '(空消息)';
  if (stripped.length <= maxLen) return stripped;
  return `${stripped.slice(0, maxLen)}…`;
}

function summarizeVariables(snapshot: Record<string, string> | undefined): {
  total: number;
  hasMvu: boolean;
  samples: Array<{ key: string; value: string }>;
} {
  if (!snapshot) return { total: 0, hasMvu: false, samples: [] };
  const entries = Object.entries(snapshot);
  const hasMvu = '__mvu_stat_data__' in snapshot;
  const visible = entries.filter(([k]) => k !== '__mvu_stat_data__');

  let mvuTopKeys: Array<{ key: string; value: string }> = [];
  if (hasMvu) {
    try {
      const parsed = JSON.parse(snapshot.__mvu_stat_data__);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rootObj =
          parsed.stat_data && typeof parsed.stat_data === 'object' && !Array.isArray(parsed.stat_data)
            ? (parsed.stat_data as Record<string, unknown>)
            : (parsed as Record<string, unknown>);
        mvuTopKeys = Object.entries(rootObj)
          .slice(0, 2)
          .map(([k, v]) => ({
            key: k,
            value: typeof v === 'object' && v !== null ? '{…}' : String(v),
          }));
      }
    } catch {
      // ignore invalid JSON mirror
    }
  }

  const flatSamples = visible.slice(0, 2).map(([k, v]) => ({
    key: k,
    value: v.length > 14 ? `${v.slice(0, 14)}…` : v,
  }));

  return {
    total: visible.length,
    hasMvu,
    samples: flatSamples.length > 0 ? flatSamples : mvuTopKeys,
  };
}

function getRoleLabel(role: ChatNode['role']): string {
  switch (role) {
    case 'assistant':
      return 'AI';
    case 'user':
      return '玩家';
    case 'system':
      return '系统';
    default:
      return role;
  }
}

export const BranchTreeModal: React.FC<BranchTreeModalProps> = ({
  open,
  chat,
  onClose,
  onActivateNode,
  onDeleteSubtree,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyForks, setOnlyForks] = useState(false);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyNodeId, setBusyNodeId] = useState<string | null>(null);

  const treeMeta = useMemo(() => {
    const activeNodeIds = new Set<string>();
    const depthMap = new Map<string, number>();
    const subtreeMatchIds = new Set<string>();
    const stats: TreeStats = {
      totalNodes: 0,
      forkPoints: 0,
      maxDepth: 0,
      activeLength: 0,
      activeLeafId: null,
    };

    if (!chat) {
      return { activeNodeIds, depthMap, subtreeMatchIds, stats };
    }

    // Trace active worldline
    let currId: string | null = chat.activeRootId;
    const activeVisited = new Set<string>();
    while (currId && chat.nodes[currId] && !activeVisited.has(currId)) {
      activeVisited.add(currId);
      activeNodeIds.add(currId);
      stats.activeLeafId = currId;
      currId = chat.nodes[currId].activeChildId;
    }
    stats.activeLength = activeNodeIds.size;

    const allNodes = Object.values(chat.nodes);
    stats.totalNodes = allNodes.length;
    if (chat.rootIds.length > 1) {
      stats.forkPoints += 1;
    }

    const q = searchQuery.trim().toLowerCase();

    const walk = (nodeId: string, depth: number, visited: Set<string>): boolean => {
      if (visited.has(nodeId)) return false;
      const node = chat.nodes[nodeId];
      if (!node) return false;
      visited.add(nodeId);

      depthMap.set(nodeId, depth);
      if (depth > stats.maxDepth) stats.maxDepth = depth;

      const validChildren = node.childrenIds.filter((cid) => Boolean(chat.nodes[cid]));
      if (validChildren.length > 1) {
        stats.forkPoints += 1;
      }

      const selfTextMatch =
        !q ||
        node.name.toLowerCase().includes(q) ||
        node.content.toLowerCase().includes(q) ||
        Object.entries(node.variablesSnapshot || {}).some(
          ([k, v]) => k.toLowerCase().includes(q) || v.toLowerCase().includes(q),
        );

      const isForkRelated =
        !onlyForks ||
        validChildren.length > 1 ||
        (node.parentId === null && chat.rootIds.length > 1) ||
        (node.parentId !== null && (chat.nodes[node.parentId]?.childrenIds.length ?? 0) > 1);

      let anyChildMatched = false;
      for (const childId of validChildren) {
        if (walk(childId, depth + 1, visited)) {
          anyChildMatched = true;
        }
      }

      const matched = (selfTextMatch && isForkRelated) || anyChildMatched;
      if (matched) {
        subtreeMatchIds.add(nodeId);
      }
      return matched;
    };

    const globalVisited = new Set<string>();
    for (const rootId of chat.rootIds) {
      walk(rootId, 1, globalVisited);
    }

    return { activeNodeIds, depthMap, subtreeMatchIds, stats };
  }, [chat, searchQuery, onlyForks]);

  if (!open) return null;

  const toggleCollapse = (nodeId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };

  const handleActivate = async (nodeId: string) => {
    if (busyNodeId) return;
    setBusyNodeId(nodeId);
    try {
      await onActivateNode(nodeId);
    } finally {
      setBusyNodeId(null);
    }
  };

  const handleDelete = async (nodeId: string) => {
    if (!onDeleteSubtree || busyNodeId) return;
    if (confirmDeleteId !== nodeId) {
      setConfirmDeleteId(nodeId);
      return;
    }
    setBusyNodeId(nodeId);
    try {
      await onDeleteSubtree(nodeId);
      setConfirmDeleteId(null);
    } finally {
      setBusyNodeId(null);
    }
  };

  const renderNodeBranch = (nodeId: string, ancestorTrail: Set<string>): React.ReactNode => {
    if (!chat || ancestorTrail.has(nodeId)) return null;
    const node = chat.nodes[nodeId];
    if (!node) return null;
    if ((searchQuery.trim() || onlyForks) && !treeMeta.subtreeMatchIds.has(nodeId)) {
      return null;
    }

    const nextTrail = new Set(ancestorTrail);
    nextTrail.add(nodeId);

    const siblingIds =
      node.parentId === null
        ? chat.rootIds
        : chat.nodes[node.parentId]?.childrenIds ?? [node.id];
    const swipeIndex = Math.max(0, siblingIds.indexOf(node.id));
    const swipeTotal = Math.max(1, siblingIds.length);
    const validChildren = node.childrenIds.filter((cid) => Boolean(chat.nodes[cid]));
    const isActiveLine = treeMeta.activeNodeIds.has(node.id);
    const isActiveLeaf = treeMeta.stats.activeLeafId === node.id;
    const isCollapsed = collapsedIds.has(node.id);
    const depth = treeMeta.depthMap.get(node.id) ?? 1;
    const varSummary = summarizeVariables(node.variablesSnapshot);
    const canDelete =
      Boolean(onDeleteSubtree) && (node.parentId !== null || chat.rootIds.length > 1);
    const isBusy = busyNodeId === node.id;

    return (
      <div key={node.id} className="branch-node-wrap">
        <div
          className={[
            'branch-node-card',
            `role-${node.role}`,
            isActiveLine ? 'active-line' : '',
            isActiveLeaf ? 'active-leaf' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          onClick={() => void handleActivate(node.id)}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              void handleActivate(node.id);
            }
          }}
        >
          <div className="branch-node-top">
            <div className="branch-node-identity">
              {validChildren.length > 0 ? (
                <button
                  type="button"
                  className="btn-ghost btn-xs branch-collapse-btn"
                  title={isCollapsed ? '展开子分支' : '折叠子分支'}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleCollapse(node.id);
                  }}
                >
                  {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                </button>
              ) : (
                <span className="branch-leaf-dot" />
              )}

              <span className={`branch-role-badge role-${node.role}`}>
                {getRoleLabel(node.role)}
              </span>
              <span className="branch-speaker-name">{node.name || getRoleLabel(node.role)}</span>
              <span className="branch-depth-tag">#{depth}</span>

              {swipeTotal > 1 && (
                <span className="branch-swipe-badge" title="Swipe 同级候选节点">
                  Swipe {swipeIndex + 1}/{swipeTotal}
                </span>
              )}

              {validChildren.length > 1 && (
                <span className="branch-fork-badge" title="此节点下方产生多条分叉">
                  <GitFork size={11} />
                  {validChildren.length} 分叉
                </span>
              )}

              {isActiveLeaf && (
                <span className="branch-active-badge leaf">
                  <Sparkles size={11} />
                  当前终点
                </span>
              )}
              {isActiveLine && !isActiveLeaf && (
                <span className="branch-active-badge">
                  <Check size={11} />
                  当前世界线
                </span>
              )}
            </div>

            <div className="branch-node-actions" onClick={(e) => e.stopPropagation()}>
              <span className="branch-time-tag" title={new Date(node.createdAt).toLocaleString()}>
                <Clock size={11} />
                {new Date(node.createdAt).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>

              <button
                type="button"
                className={`btn btn-xs ${isActiveLine ? '' : 'btn-primary'}`}
                disabled={isBusy}
                onClick={() => void handleActivate(node.id)}
                title="穿越并激活到此节点的分支线"
              >
                <Compass size={11} />
                {isBusy ? '切换中…' : isActiveLine ? '定位' : '穿越至此'}
              </button>

              {canDelete && (
                <button
                  type="button"
                  className={`btn btn-xs btn-danger ${
                    confirmDeleteId === node.id ? 'branch-confirm-del' : ''
                  }`}
                  disabled={isBusy}
                  onClick={() => void handleDelete(node.id)}
                  onMouseLeave={() => {
                    if (confirmDeleteId === node.id) setConfirmDeleteId(null);
                  }}
                  title="删除此节点及其整棵子树"
                >
                  <Trash2 size={11} />
                  {confirmDeleteId === node.id ? '确认删除?' : '删枝'}
                </button>
              )}
            </div>
          </div>

          <div className="branch-node-preview">{formatPreview(node.content, 60)}</div>

          {(varSummary.total > 0 || varSummary.hasMvu || node.modelInfo?.model) && (
            <div className="branch-node-footer">
              {(varSummary.total > 0 || varSummary.hasMvu) && (
                <div className="branch-var-badges">
                  <span className="branch-var-pill mvu">
                    <Layers size={10} />
                    变量快照 {varSummary.total}
                    {varSummary.hasMvu ? ' + MVU' : ''}
                  </span>
                  {varSummary.samples.map((s) => (
                    <span key={s.key} className="branch-var-pill">
                      {s.key}={s.value}
                    </span>
                  ))}
                </div>
              )}
              {node.modelInfo?.model && (
                <span className="branch-model-tag">{node.modelInfo.model}</span>
              )}
            </div>
          )}
        </div>

        {validChildren.length > 0 && !isCollapsed && (
          <div className="branch-children">
            {validChildren.map((childId) => renderNodeBranch(childId, nextTrail))}
          </div>
        )}

        {validChildren.length > 0 && isCollapsed && (
          <button
            type="button"
            className="branch-collapsed-hint"
            onClick={() => toggleCollapse(node.id)}
          >
            已折叠 {validChildren.length} 个直接子节点 — 点击展开
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card branch-tree-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="对话分支图谱"
      >
        <div className="modal-head">
          <div className="branch-modal-title">
            <GitBranch size={17} />
            <span>世界线 DAG 分支树图谱</span>
            {chat && <span className="pill-badge">{chat.title}</span>}
          </div>
          <button type="button" className="btn-ghost" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="branch-toolbar">
          <div className="branch-search-box">
            <Search size={13} />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索发言人、消息内容或变量快照..."
            />
            {searchQuery && (
              <button
                type="button"
                className="btn-ghost btn-xs"
                onClick={() => setSearchQuery('')}
              >
                <X size={12} />
              </button>
            )}
          </div>

          <div className="branch-toolbar-actions">
            <button
              type="button"
              className={`btn btn-xs ${onlyForks ? 'btn-primary' : ''}`}
              onClick={() => setOnlyForks((v) => !v)}
            >
              <GitFork size={12} />
              仅看分叉点
            </button>
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => setCollapsedIds(new Set())}
            >
              全部展开
            </button>
          </div>
        </div>

        {chat && (
          <div className="branch-stats-bar">
            <span>总节点: <strong>{treeMeta.stats.totalNodes}</strong></span>
            <span>分叉点: <strong>{treeMeta.stats.forkPoints}</strong></span>
            <span>最大深度: <strong>{treeMeta.stats.maxDepth}</strong></span>
            <span>当前世界线长度: <strong>{treeMeta.stats.activeLength}</strong></span>
            <span className="branch-stats-tip">点击任意节点即可一键穿越切换时间线</span>
          </div>
        )}

        <div className="modal-body branch-tree-canvas">
          {!chat || chat.rootIds.length === 0 ? (
            <div className="branch-empty">当前尚无对话节点，发送第一条消息后即可查看分支树。</div>
          ) : (
            <div className="branch-roots">
              {chat.rootIds.map((rootId) => renderNodeBranch(rootId, new Set()))}
            </div>
          )}
        </div>

        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
};
