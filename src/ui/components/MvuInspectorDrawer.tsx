import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Database,
  Edit3,
  FolderTree,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import '../visualStage.css';

export interface MvuInspectorDrawerProps {
  open: boolean;
  onClose: () => void;
  structuredVariables: Record<string, unknown>;
  flatVariables: Record<string, string>;
  onSaveStructuredVariables: (next: Record<string, unknown>) => Promise<void> | void;
  onSetFlatVariable?: (key: string, val: string, remove?: boolean) => Promise<void> | void;
}

type ValueKind = 'auto' | 'string' | 'number' | 'boolean' | 'json';

function cloneDeep<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => cloneDeep(item)) as unknown as T;
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    copy[k] = cloneDeep(v);
  }
  return copy as T;
}

function parsePathSegments(path: string): Array<string | number> {
  const segments: Array<string | number> = [];
  const trimmed = path.trim();
  if (!trimmed) return segments;

  const tokenRe = /([^.[\]]+)|\[(\d+|"[^"]*"|'[^']*')\]/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(trimmed)) !== null) {
    if (match[1] !== undefined) {
      segments.push(match[1]);
    } else if (match[2] !== undefined) {
      const inner = match[2];
      if (/^\d+$/.test(inner)) {
        segments.push(Number.parseInt(inner, 10));
      } else {
        segments.push(inner.slice(1, -1));
      }
    }
  }
  return segments;
}

function setValueAtPath(
  root: Record<string, unknown>,
  segments: Array<string | number>,
  nextValue: unknown,
): Record<string, unknown> {
  if (segments.length === 0) return root;
  const cloned = cloneDeep(root);
  let curr: unknown = cloned;

  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    const nextSeg = segments[i + 1];
    if (Array.isArray(curr) && typeof seg === 'number') {
      if (curr[seg] === undefined || typeof curr[seg] !== 'object' || curr[seg] === null) {
        curr[seg] = typeof nextSeg === 'number' ? [] : {};
      }
      curr = curr[seg];
    } else if (curr && typeof curr === 'object') {
      const obj = curr as Record<string, unknown>;
      const key = String(seg);
      if (obj[key] === undefined || typeof obj[key] !== 'object' || obj[key] === null) {
        obj[key] = typeof nextSeg === 'number' ? [] : {};
      }
      curr = obj[key];
    }
  }

  const last = segments[segments.length - 1];
  if (Array.isArray(curr) && typeof last === 'number') {
    curr[last] = nextValue;
  } else if (curr && typeof curr === 'object') {
    (curr as Record<string, unknown>)[String(last)] = nextValue;
  }
  return cloned;
}

function deleteAtPath(
  root: Record<string, unknown>,
  segments: Array<string | number>,
): Record<string, unknown> {
  if (segments.length === 0) return root;
  const cloned = cloneDeep(root);
  let curr: unknown = cloned;

  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    if (Array.isArray(curr) && typeof seg === 'number') {
      curr = curr[seg];
    } else if (curr && typeof curr === 'object') {
      curr = (curr as Record<string, unknown>)[String(seg)];
    } else {
      return cloned;
    }
  }

  const last = segments[segments.length - 1];
  if (Array.isArray(curr) && typeof last === 'number') {
    curr.splice(last, 1);
  } else if (curr && typeof curr === 'object') {
    delete (curr as Record<string, unknown>)[String(last)];
  }
  return cloned;
}

function parseInputValue(raw: string, kind: ValueKind): unknown {
  const trimmed = raw.trim();
  if (kind === 'string') return raw;
  if (kind === 'number') {
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : 0;
  }
  if (kind === 'boolean') {
    return trimmed === 'true' || trimmed === '1' || trimmed === 'yes';
  }
  if (kind === 'json') {
    return JSON.parse(raw);
  }

  // auto
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return raw;
    }
  }
  return raw;
}

interface ProgressMetric {
  current: number;
  max: number;
  percent: number;
  display: string;
}

function extractProgressMetric(value: unknown): ProgressMetric | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100) {
    return {
      current: value,
      max: 100,
      percent: value,
      display: `${value}/100`,
    };
  }
  if (typeof value === 'string') {
    const m = /^\s*(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*$/.exec(value);
    if (m) {
      const current = Number(m[1]);
      const max = Number(m[2]);
      if (Number.isFinite(current) && Number.isFinite(max) && max > 0) {
        const percent = Math.max(0, Math.min(100, (current / max) * 100));
        return {
          current,
          max,
          percent,
          display: `${current}/${max}`,
        };
      }
    }
  }
  return null;
}

function formatPathStr(segments: Array<string | number>): string {
  return segments
    .map((seg, idx) => {
      if (typeof seg === 'number') return `[${seg}]`;
      return idx === 0 ? seg : `.${seg}`;
    })
    .join('');
}

function isPrimitive(val: unknown): val is string | number | boolean | null | undefined {
  return val === null || (typeof val !== 'object' && typeof val !== 'function');
}

export const MvuInspectorDrawer: React.FC<MvuInspectorDrawerProps> = ({
  open,
  onClose,
  structuredVariables,
  flatVariables,
  onSaveStructuredVariables,
  onSetFlatVariable,
}) => {
  const [activeTab, setActiveTab] = useState<'tree' | 'flat' | 'json'>('tree');
  const [draft, setDraft] = useState<Record<string, unknown>>(() =>
    cloneDeep(structuredVariables || {}),
  );
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [collapsedPaths, setCollapsedPaths] = useState<Set<string>>(new Set());

  // Inline edit state
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const [editingVal, setEditingVal] = useState('');
  const [editingKind, setEditingKind] = useState<ValueKind>('auto');

  // Add new variable state
  const [addPath, setAddPath] = useState('');
  const [addValue, setAddValue] = useState('');
  const [addKind, setAddKind] = useState<ValueKind>('auto');

  // Array chip add state
  const [arrayAddPath, setArrayAddPath] = useState<string | null>(null);
  const [arrayAddInput, setArrayAddInput] = useState('');

  // Raw JSON editor state
  const [rawJsonText, setRawJsonText] = useState('');
  const [rawJsonError, setRawJsonError] = useState<string | null>(null);

  // Flat var add state
  const [flatKeyInput, setFlatKeyInput] = useState('');
  const [flatValInput, setFlatValInput] = useState('');

  useEffect(() => {
    if (open) {
      const fresh = cloneDeep(structuredVariables || {});
      setDraft(fresh);
      setRawJsonText(JSON.stringify(fresh, null, 2));
      setRawJsonError(null);
      setDirty(false);
      setStatusMsg(null);
      setEditingPath(null);
    }
  }, [open, structuredVariables]);

  const flatEntries = useMemo(
    () => Object.entries(flatVariables || {}).filter(([k]) => k !== '__mvu_stat_data__'),
    [flatVariables],
  );

  if (!open) return null;

  const toggleGroup = (pathStr: string) => {
    setCollapsedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(pathStr)) next.delete(pathStr);
      else next.add(pathStr);
      return next;
    });
  };

  const commitDraftUpdate = (nextDraft: Record<string, unknown>) => {
    setDraft(nextDraft);
    setRawJsonText(JSON.stringify(nextDraft, null, 2));
    setDirty(true);
    setStatusMsg(null);
  };

  const handleSaveSnapshot = async () => {
    if (saving) return;
    let payloadToSave = draft;
    if (activeTab === 'json') {
      try {
        const parsed = JSON.parse(rawJsonText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          setRawJsonError('根节点必须是 JSON 对象');
          return;
        }
        payloadToSave = parsed as Record<string, unknown>;
        setDraft(payloadToSave);
        setRawJsonError(null);
      } catch (err) {
        setRawJsonError(err instanceof Error ? err.message : 'JSON 解析失败');
        return;
      }
    }

    setSaving(true);
    setStatusMsg(null);
    try {
      await onSaveStructuredVariables(payloadToSave);
      setDirty(false);
      setStatusMsg('已保存至当前楼层快照');
    } catch (err) {
      setStatusMsg(err instanceof Error ? `保存失败: ${err.message}` : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleAddByPath = (e: React.FormEvent) => {
    e.preventDefault();
    const segments = parsePathSegments(addPath);
    if (segments.length === 0) return;
    try {
      const parsed = parseInputValue(addValue, addKind);
      commitDraftUpdate(setValueAtPath(draft, segments, parsed));
      setAddPath('');
      setAddValue('');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : '值格式无效');
    }
  };

  const startInlineEdit = (pathStr: string, val: unknown) => {
    setEditingPath(pathStr);
    if (typeof val === 'string') {
      setEditingVal(val);
      setEditingKind('string');
    } else if (typeof val === 'number') {
      setEditingVal(String(val));
      setEditingKind('number');
    } else if (typeof val === 'boolean') {
      setEditingVal(String(val));
      setEditingKind('boolean');
    } else {
      setEditingVal(JSON.stringify(val));
      setEditingKind('auto');
    }
  };

  const commitInlineEdit = (segments: Array<string | number>) => {
    try {
      const parsed = parseInputValue(editingVal, editingKind);
      commitDraftUpdate(setValueAtPath(draft, segments, parsed));
      setEditingPath(null);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : '编辑值无效');
    }
  };

  const matchesSearch = (keyLabel: string, val: unknown): boolean => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    if (keyLabel.toLowerCase().includes(q)) return true;
    if (isPrimitive(val)) return String(val).toLowerCase().includes(q);
    if (Array.isArray(val)) {
      return val.some((item, idx) => matchesSearch(`[${idx}]`, item));
    }
    if (val && typeof val === 'object') {
      return Object.entries(val as Record<string, unknown>).some(([k, v]) =>
        matchesSearch(k, v),
      );
    }
    return false;
  };

  const renderTreeNode = (
    keyLabel: string,
    value: unknown,
    segments: Array<string | number>,
  ): React.ReactNode => {
    if (!matchesSearch(keyLabel, value)) return null;

    const pathStr = formatPathStr(segments);
    const isEditing = editingPath === pathStr;

    // Nested object
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const entries = Object.entries(value as Record<string, unknown>);
      const isCollapsed = collapsedPaths.has(pathStr);
      return (
        <div key={pathStr} className="mvu-tree-group">
          <div className="mvu-group-header" onClick={() => toggleGroup(pathStr)}>
            <div className="mvu-group-title">
              {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
              <span className="mvu-key-name">{keyLabel}</span>
              <span className="mvu-count-badge">{entries.length} 项</span>
            </div>
            <div className="mvu-row-actions" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="btn-ghost btn-xs"
                title={`在此分组下新增字段 (${pathStr})`}
                onClick={() => setAddPath(`${pathStr}.`)}
              >
                <Plus size={12} />
              </button>
              <button
                type="button"
                className="btn-ghost btn-xs btn-danger"
                title={`删除分组 ${pathStr}`}
                onClick={() => commitDraftUpdate(deleteAtPath(draft, segments))}
              >
                <Trash2 size={12} />
              </button>
            </div>
          </div>

          {!isCollapsed && (
            <div className="mvu-group-children">
              {entries.length === 0 ? (
                <div className="mvu-empty-sub">空对象</div>
              ) : (
                entries.map(([childKey, childVal]) =>
                  renderTreeNode(childKey, childVal, [...segments, childKey]),
                )
              )}
            </div>
          )}
        </div>
      );
    }

    // Array
    if (Array.isArray(value)) {
      const allPrimitives = value.every((item) => isPrimitive(item));
      const isCollapsed = collapsedPaths.has(pathStr);

      if (allPrimitives) {
        return (
          <div key={pathStr} className="mvu-tree-leaf mvu-array-leaf">
            <div className="mvu-leaf-top">
              <div className="mvu-leaf-key-wrap">
                <span className="mvu-key-name">{keyLabel}</span>
                <span className="mvu-type-badge">arr[{value.length}]</span>
              </div>
              <div className="mvu-row-actions">
                <button
                  type="button"
                  className="btn-ghost btn-xs"
                  title="向数组添加元素"
                  onClick={() => {
                    setArrayAddPath(arrayAddPath === pathStr ? null : pathStr);
                    setArrayAddInput('');
                  }}
                >
                  <Plus size={12} />
                </button>
                <button
                  type="button"
                  className="btn-ghost btn-xs btn-danger"
                  title={`删除数组 ${pathStr}`}
                  onClick={() => commitDraftUpdate(deleteAtPath(draft, segments))}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>

            <div className="mvu-array-badges">
              {value.length === 0 ? (
                <span className="mvu-empty-sub">空数组</span>
              ) : (
                value.map((item, idx) => (
                  <span key={idx} className="mvu-chip">
                    <span>{String(item)}</span>
                    <button
                      type="button"
                      className="mvu-chip-remove"
                      title="移除此项"
                      onClick={() =>
                        commitDraftUpdate(deleteAtPath(draft, [...segments, idx]))
                      }
                    >
                      <X size={10} />
                    </button>
                  </span>
                ))
              )}
            </div>

            {arrayAddPath === pathStr && (
              <div className="mvu-inline-add">
                <input
                  type="text"
                  value={arrayAddInput}
                  onChange={(e) => setArrayAddInput(e.target.value)}
                  placeholder="输入新元素..."
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && arrayAddInput.trim()) {
                      const nextArr = [...value, parseInputValue(arrayAddInput, 'auto')];
                      commitDraftUpdate(setValueAtPath(draft, segments, nextArr));
                      setArrayAddInput('');
                      setArrayAddPath(null);
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  onClick={() => {
                    if (!arrayAddInput.trim()) return;
                    const nextArr = [...value, parseInputValue(arrayAddInput, 'auto')];
                    commitDraftUpdate(setValueAtPath(draft, segments, nextArr));
                    setArrayAddInput('');
                    setArrayAddPath(null);
                  }}
                >
                  添加
                </button>
              </div>
            )}
          </div>
        );
      }

      return (
        <div key={pathStr} className="mvu-tree-group">
          <div className="mvu-group-header" onClick={() => toggleGroup(pathStr)}>
            <div className="mvu-group-title">
              {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
              <span className="mvu-key-name">{keyLabel}</span>
              <span className="mvu-count-badge">[{value.length}]</span>
            </div>
            <div className="mvu-row-actions" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="btn-ghost btn-xs btn-danger"
                onClick={() => commitDraftUpdate(deleteAtPath(draft, segments))}
              >
                <Trash2 size={12} />
              </button>
            </div>
          </div>
          {!isCollapsed && (
            <div className="mvu-group-children">
              {value.map((item, idx) =>
                renderTreeNode(`[${idx}]`, item, [...segments, idx]),
              )}
            </div>
          )}
        </div>
      );
    }

    // Scalar leaf (with optional progress bar)
    const metric = extractProgressMetric(value);

    return (
      <div key={pathStr} className="mvu-tree-leaf">
        <div className="mvu-leaf-top">
          <div className="mvu-leaf-key-wrap">
            <span className="mvu-key-name">{keyLabel}</span>
            <span className="mvu-type-badge">
              {value === null ? 'null' : typeof value === 'boolean' ? 'bool' : typeof value === 'number' ? 'num' : 'str'}
            </span>
          </div>

          {!isEditing ? (
            <div className="mvu-leaf-val-wrap">
              {typeof value === 'boolean' ? (
                <button
                  type="button"
                  className={`mvu-bool-toggle ${value ? 'is-true' : 'is-false'}`}
                  onClick={() => commitDraftUpdate(setValueAtPath(draft, segments, !value))}
                >
                  {String(value)}
                </button>
              ) : (
                <span
                  className="mvu-scalar-val"
                  onDoubleClick={() => startInlineEdit(pathStr, value)}
                  title="双击或点击编辑按钮修改"
                >
                  {String(value ?? 'null')}
                </span>
              )}

              <div className="mvu-row-actions">
                <button
                  type="button"
                  className="btn-ghost btn-xs"
                  title="编辑变量"
                  onClick={() => startInlineEdit(pathStr, value)}
                >
                  <Edit3 size={12} />
                </button>
                <button
                  type="button"
                  className="btn-ghost btn-xs btn-danger"
                  title="删除变量"
                  onClick={() => commitDraftUpdate(deleteAtPath(draft, segments))}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ) : (
            <div className="mvu-inline-edit">
              <select
                value={editingKind}
                onChange={(e) => setEditingKind(e.target.value as ValueKind)}
              >
                <option value="auto">自动</option>
                <option value="string">文本</option>
                <option value="number">数值</option>
                <option value="boolean">布尔</option>
              </select>
              <input
                type="text"
                value={editingVal}
                onChange={(e) => setEditingVal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitInlineEdit(segments);
                  if (e.key === 'Escape') setEditingPath(null);
                }}
                autoFocus
              />
              <button
                type="button"
                className="btn btn-xs btn-primary"
                onClick={() => commitInlineEdit(segments)}
              >
                <Check size={12} />
              </button>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => setEditingPath(null)}
              >
                <X size={12} />
              </button>
            </div>
          )}
        </div>

        {metric && (
          <div className="mvu-progress-wrap" title={`${metric.display} (${Math.round(metric.percent)}%)`}>
            <div className="mvu-progress-bar">
              <div
                className="mvu-progress-fill"
                style={{
                  width: `${metric.percent}%`,
                }}
              />
            </div>
            <span className="mvu-progress-label">{metric.display}</span>
          </div>
        )}
      </div>
    );
  };

  const rootEntries = Object.entries(draft);

  return (
    <div className="mvu-drawer-backdrop" onClick={onClose}>
      <aside
        className="mvu-drawer-panel"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="MVU 状态检视器"
      >
        <div className="mvu-drawer-header">
          <div className="mvu-drawer-title">
            <Database size={16} />
            <span>MVU 状态检视器</span>
            {dirty && <span className="mvu-dirty-dot" title="有未保存更改">未保存</span>}
          </div>
          <button type="button" className="btn-ghost btn-xs" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="mvu-drawer-tabs">
          <button
            type="button"
            className={`mvu-tab ${activeTab === 'tree' ? 'active' : ''}`}
            onClick={() => setActiveTab('tree')}
          >
            <FolderTree size={13} />
            状态树 ({rootEntries.length})
          </button>
          <button
            type="button"
            className={`mvu-tab ${activeTab === 'json' ? 'active' : ''}`}
            onClick={() => {
              setRawJsonText(JSON.stringify(draft, null, 2));
              setRawJsonError(null);
              setActiveTab('json');
            }}
          >
            <Code2 size={13} />
            JSON 源码
          </button>
          <button
            type="button"
            className={`mvu-tab ${activeTab === 'flat' ? 'active' : ''}`}
            onClick={() => setActiveTab('flat')}
          >
            扁平变量 ({flatEntries.length})
          </button>
        </div>

        {activeTab === 'tree' && (
          <div className="mvu-drawer-body">
            <div className="mvu-search-row">
              <div className="mvu-search-input">
                <Search size={13} />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="过滤路径或变量值..."
                />
              </div>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => setCollapsedPaths(new Set())}
              >
                展开全部
              </button>
            </div>

            <form className="mvu-add-bar" onSubmit={handleAddByPath}>
              <input
                type="text"
                value={addPath}
                onChange={(e) => setAddPath(e.target.value)}
                placeholder="路径 (如 stat_data.主角.好感度)"
              />
              <div className="mvu-add-bar-row">
                <select
                  value={addKind}
                  onChange={(e) => setAddKind(e.target.value as ValueKind)}
                >
                  <option value="auto">自动推断</option>
                  <option value="string">字符串</option>
                  <option value="number">数字</option>
                  <option value="boolean">布尔</option>
                  <option value="json">JSON</option>
                </select>
                <input
                  type="text"
                  value={addValue}
                  onChange={(e) => setAddValue(e.target.value)}
                  placeholder="变量值..."
                />
                <button
                  type="submit"
                  className="btn btn-xs btn-primary"
                  disabled={!addPath.trim()}
                >
                  <Plus size={12} />
                  新增/设值
                </button>
              </div>
            </form>

            <div className="mvu-tree-container">
              {rootEntries.length === 0 ? (
                <div className="mvu-empty-box">
                  当前楼层暂无结构化 MVU 状态数据，可使用上方表单新增任意路径变量。
                </div>
              ) : (
                rootEntries.map(([k, v]) => renderTreeNode(k, v, [k]))
              )}
            </div>
          </div>
        )}

        {activeTab === 'json' && (
          <div className="mvu-drawer-body mvu-json-body">
            {rawJsonError && <div className="mvu-error-banner">{rawJsonError}</div>}
            <textarea
              className="mvu-json-textarea"
              value={rawJsonText}
              onChange={(e) => {
                setRawJsonText(e.target.value);
                setDirty(true);
              }}
              spellCheck={false}
            />
          </div>
        )}

        {activeTab === 'flat' && (
          <div className="mvu-drawer-body">
            {onSetFlatVariable && (
              <div className="mvu-add-bar">
                <div className="mvu-add-bar-row">
                  <input
                    type="text"
                    value={flatKeyInput}
                    onChange={(e) => setFlatKeyInput(e.target.value)}
                    placeholder="扁平变量名..."
                  />
                  <input
                    type="text"
                    value={flatValInput}
                    onChange={(e) => setFlatValInput(e.target.value)}
                    placeholder="变量值..."
                  />
                  <button
                    type="button"
                    className="btn btn-xs btn-primary"
                    disabled={!flatKeyInput.trim()}
                    onClick={() => {
                      if (!flatKeyInput.trim()) return;
                      void onSetFlatVariable(flatKeyInput.trim(), flatValInput);
                      setFlatKeyInput('');
                      setFlatValInput('');
                    }}
                  >
                    <Plus size={12} />
                    写入
                  </button>
                </div>
              </div>
            )}

            <div className="mvu-tree-container">
              {flatEntries.length === 0 ? (
                <div className="mvu-empty-box">当前楼层暂无扁平对话变量。</div>
              ) : (
                flatEntries.map(([k, v]) => (
                  <div key={k} className="mvu-tree-leaf">
                    <div className="mvu-leaf-top">
                      <span className="mvu-key-name">{k}</span>
                      <div className="mvu-leaf-val-wrap">
                        <span className="mvu-scalar-val">{v}</span>
                        {onSetFlatVariable && (
                          <button
                            type="button"
                            className="btn-ghost btn-xs btn-danger"
                            onClick={() => void onSetFlatVariable(k, '', true)}
                            title="删除变量"
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        <div className="mvu-drawer-footer">
          <span className="mvu-status-text">{statusMsg || (dirty ? '修改尚未保存到楼层' : '已与当前楼层同步')}</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn btn-xs"
              disabled={!dirty || saving}
              onClick={() => {
                const fresh = cloneDeep(structuredVariables || {});
                setDraft(fresh);
                setRawJsonText(JSON.stringify(fresh, null, 2));
                setDirty(false);
                setRawJsonError(null);
                setStatusMsg('已还原到当前楼层快照');
              }}
            >
              <RotateCcw size={12} />
              还原
            </button>
            <button
              type="button"
              className="btn btn-xs btn-primary"
              disabled={saving || (!dirty && activeTab !== 'json')}
              onClick={() => void handleSaveSnapshot()}
            >
              <Save size={12} />
              {saving ? '保存中…' : '保存快照'}
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
};
