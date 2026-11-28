import React, { useEffect, useRef } from 'react';
import { EditorState, Compartment, RangeSetBuilder } from '@codemirror/state';
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightSpecialChars,
  drawSelection,
  Decoration,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  syntaxHighlighting,
  HighlightStyle,
  bracketMatching,
  foldGutter,
  foldKeymap,
} from '@codemirror/language';
import { tags } from '@lezer/highlight';
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import { linter, lintGutter, type Diagnostic } from '@codemirror/lint';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { markdown } from '@codemirror/lang-markdown';
import { html } from '@codemirror/lang-html';
import { json, jsonParseLinter } from '@codemirror/lang-json';
import { javascript } from '@codemirror/lang-javascript';
import { css } from '@codemirror/lang-css';

export type TavernEditorMode = 'tavern-prose' | 'html-ui' | 'json' | 'javascript' | 'css';

export interface TavernCodeEditorProps {
  value: string;
  onChange: (next: string) => void;
  mode?: TavernEditorMode;
  theme?: 'dark' | 'light';
  minHeight?: number;
  maxHeight?: number;
  placeholder?: string;
  readOnly?: boolean;
  showLineNumbers?: boolean;
  /** Defined MVU paths (e.g. ["stat_data.角色.好感度", ...]) for autocomplete & broken-ref lint */
  definedVariablePaths?: string[];
}

const darkHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: '#c084fc', fontWeight: '600' },
  { tag: [tags.name, tags.deleted, tags.character, tags.macroName], color: '#e2e8f0' },
  { tag: [tags.propertyName], color: '#38bdf8' },
  { tag: [tags.function(tags.variableName), tags.labelName], color: '#60a5fa' },
  { tag: [tags.color, tags.constant(tags.name), tags.standard(tags.name)], color: '#fbbf24' },
  { tag: [tags.definition(tags.name), tags.separator], color: '#cbd5e1' },
  { tag: [tags.typeName, tags.className, tags.number, tags.changed, tags.annotation], color: '#f472b6' },
  { tag: [tags.operator, tags.operatorKeyword, tags.url, tags.escape, tags.regexp], color: '#34d399' },
  { tag: [tags.meta, tags.comment], color: '#64748b', fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '700', color: '#f8fafc' },
  { tag: tags.emphasis, fontStyle: 'italic', color: '#e0e7ff' },
  { tag: tags.heading, fontWeight: '700', color: '#38bdf8' },
  { tag: [tags.atom, tags.bool, tags.special(tags.variableName)], color: '#fb923c' },
  { tag: [tags.processingInstruction, tags.string, tags.inserted], color: '#a7f3d0' },
  { tag: tags.tagName, color: '#fb7185', fontWeight: '600' },
  { tag: tags.attributeName, color: '#fde047' },
]);

const lightHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: '#7c3aed', fontWeight: '600' },
  { tag: [tags.propertyName], color: '#0284c7' },
  { tag: [tags.function(tags.variableName), tags.labelName], color: '#2563eb' },
  { tag: [tags.typeName, tags.className, tags.number], color: '#db2777' },
  { tag: [tags.operator, tags.regexp], color: '#059669' },
  { tag: [tags.meta, tags.comment], color: '#64748b', fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '700', color: '#0f172a' },
  { tag: tags.heading, fontWeight: '700', color: '#0369a1' },
  { tag: [tags.atom, tags.bool], color: '#ea580c' },
  { tag: [tags.string, tags.inserted], color: '#047857' },
  { tag: tags.tagName, color: '#e11d48', fontWeight: '600' },
  { tag: tags.attributeName, color: '#b45309' },
]);

const macroDeco = Decoration.mark({ class: 'cm-st-macro' });
const ejsTagDeco = Decoration.mark({ class: 'cm-st-ejs' });
const mvuTagDeco = Decoration.mark({ class: 'cm-st-mvu-tag' });
const startMarkerDeco = Decoration.mark({ class: 'cm-st-start-marker' });

function buildTavernDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const matches: Array<{ from: number; to: number; deco: Decoration }> = [];

  for (const { from, to } of view.visibleRanges) {
    const slice = view.state.doc.sliceString(from, to);

    const pushRe = (re: RegExp, deco: Decoration) => {
      let m: RegExpExecArray | null;
      while ((m = re.exec(slice)) !== null) {
        matches.push({ from: from + m.index, to: from + m.index + m[0].length, deco });
      }
    };

    pushRe(/\{\{[^{}\n]{1,120}\}\}/g, macroDeco);
    pushRe(/<%[\s\S]*?%>/g, ejsTagDeco);
    pushRe(/<\/?(?:UpdateVariable|JSONPatch|tavern-card|[a-zA-Z0-9_-]+-hud)(?:\s+[^>]*)?\/?>/gi, mvuTagDeco);
    pushRe(/<START>/g, startMarkerDeco);
  }

  matches.sort((a, b) => (a.from !== b.from ? a.from - b.from : a.to - b.to));
  let lastEnd = -1;
  for (const item of matches) {
    if (item.from >= lastEnd && item.to > item.from) {
      builder.add(item.from, item.to, item.deco);
      lastEnd = item.to;
    }
  }
  return builder.finish();
}

const tavernOverlayPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildTavernDecorations(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = buildTavernDecorations(update.view);
      }
    }
  },
  {
    decorations: (v) => v.decorations,
  },
);

function createTavernCompletionSource(definedPathsRef: React.MutableRefObject<string[]>) {
  return (context: CompletionContext): CompletionResult | null => {
    const paths = definedPathsRef.current || [];

    // 1. {{ macro completion
    const macroMatch = context.matchBefore(/\{\{[a-zA-Z0-9_:]*/);
    if (macroMatch) {
      const varMacros = paths.slice(0, 25).map((p) => {
        const short = p.replace(/^stat_data\./, '');
        return {
          label: `{{getvar::${short}}}`,
          type: 'variable',
          detail: 'MVU 变量宏读取',
        };
      });
      return {
        from: macroMatch.from,
        options: [
          { label: '{{char}}', type: 'keyword', detail: '当前角色名' },
          { label: '{{user}}', type: 'keyword', detail: '当前用户名 / Persona' },
          { label: '{{roll:1d20}}', type: 'function', detail: '掷骰检定宏' },
          { label: '{{random::选项A::选项B}}', type: 'function', detail: '随机抽取宏' },
          { label: '{{getvar::好感度}}', type: 'variable', detail: '读取聊天变量' },
          { label: '{{setvar::好感度::50}}', type: 'variable', detail: '写入聊天变量' },
          ...varMacros,
        ],
      };
    }

    // 2. stat_data.* path completion
    const statMatch = context.matchBefore(/stat_data\.[A-Za-z0-9_\u4e00-\u9fa5.]*/);
    if (statMatch) {
      return {
        from: statMatch.from,
        options: [
          ...paths.map((p) => ({
            label: p,
            type: 'property',
            detail: 'mvu_init 已定义路径',
          })),
          ...(paths.length === 0
            ? [
                { label: 'stat_data.角色.好感度', type: 'property', detail: '示例数值路径' },
                { label: 'stat_data.角色.当前情绪', type: 'property', detail: '示例状态路径' },
              ]
            : []),
        ],
      };
    }

    // 3. EJS / MVU tag snippets
    const tagMatch = context.matchBefore(/<[A-Za-z%_-]*/);
    if (tagMatch && tagMatch.text.length >= 2) {
      return {
        from: tagMatch.from,
        options: [
          {
            label: '<UpdateVariable>',
            type: 'keyword',
            apply: "<UpdateVariable>\n_.set('stat_data.角色.好感度', 40);\n</UpdateVariable>",
            detail: 'MVU 增量更新块',
          },
          {
            label: '<% if (...) %>',
            type: 'keyword',
            apply: "<% if (Number(_.get(stat_data, '角色.好感度', 0)) >= 60) { %>\n[隐藏阶段解锁]\n<% } %>",
            detail: 'EJS 条件世界书模板',
          },
          {
            label: '<status-hud />',
            type: 'keyword',
            apply: '<status-hud />',
            detail: '前端状态栏占位标签',
          },
          {
            label: '<tavern-card>',
            type: 'keyword',
            apply: '<tavern-card>\n<style>\n</style>\n<div></div>\n<script>\n</script>\n</tavern-card>',
            detail: '酒馆沙盒前端根容器',
          },
          {
            label: '<START>',
            type: 'keyword',
            apply: '<START>\n{{user}}: \n{{char}}: ',
            detail: '对话样本分隔符',
          },
        ],
      };
    }

    return null;
  };
}

function createTavernLinter(
  modeRef: React.MutableRefObject<TavernEditorMode>,
  definedPathsRef: React.MutableRefObject<string[]>,
) {
  const jsonLintFn = jsonParseLinter();
  return linter((view): Diagnostic[] => {
    const currentMode = modeRef.current;
    if (currentMode === 'json') {
      return jsonLintFn(view);
    }

    const docText = view.state.doc.toString();
    const diags: Diagnostic[] = [];

    // Check unclosed EJS <% ... %>
    const openEjs = (docText.match(/<%/g) || []).length;
    const closeEjs = (docText.match(/%>/g) || []).length;
    if (openEjs !== closeEjs) {
      const lastOpen = docText.lastIndexOf('<%');
      diags.push({
        from: Math.max(0, lastOpen),
        to: Math.min(docText.length, Math.max(0, lastOpen) + 2),
        severity: 'error',
        message: `EJS 标签未闭合：检测到 ${openEjs} 个 "<%" 但只有 ${closeEjs} 个 "%>"`,
      });
    }

    // Check unclosed <UpdateVariable>
    const openMvu = (docText.match(/<UpdateVariable>/gi) || []).length;
    const closeMvu = (docText.match(/<\/UpdateVariable>/gi) || []).length;
    if (openMvu !== closeMvu) {
      const idx = docText.search(/<UpdateVariable>/i);
      diags.push({
        from: Math.max(0, idx),
        to: Math.min(docText.length, Math.max(0, idx) + 16),
        severity: 'error',
        message: '<UpdateVariable> 标签未配对闭合 </UpdateVariable>',
      });
    }

    // Broken MVU stat_data.* path warning when mvu_init has defined paths
    const defs = definedPathsRef.current || [];
    if (defs.length > 0 && (currentMode === 'tavern-prose' || currentMode === 'html-ui')) {
      const shortDefs = defs.map((d) => d.replace(/^stat_data\./, ''));
      const defSet = new Set(shortDefs);
      const re = /\bstat_data\.([A-Za-z0-9_\u4e00-\u9fa5.]+)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(docText)) !== null) {
        const sp = m[1].replace(/^\.+|\.+$/g, '');
        if (!sp || sp === 'draft') continue;
        let matched = defSet.has(sp);
        if (!matched) {
          for (const d of defSet) {
            if (d.startsWith(`${sp}.`) || sp.startsWith(`${d}.`)) {
              matched = true;
              break;
            }
          }
        }
        if (!matched) {
          diags.push({
            from: m.index,
            to: m.index + m[0].length,
            severity: 'warning',
            message: `断链预警：mvu_init 中未找到路径 "stat_data.${sp}"`,
          });
        }
      }
    }

    return diags;
  });
}

function getLanguageExtension(mode: TavernEditorMode) {
  switch (mode) {
    case 'html-ui':
      return [html(), tavernOverlayPlugin];
    case 'json':
      return [json()];
    case 'javascript':
      return [javascript()];
    case 'css':
      return [css()];
    case 'tavern-prose':
    default:
      return [markdown(), tavernOverlayPlugin];
  }
}

function buildEditorTheme(theme: 'dark' | 'light', minHeight: number, maxHeight?: number) {
  const isDark = theme !== 'light';
  return EditorView.theme(
    {
      '&': {
        fontSize: '12.5px',
        backgroundColor: isDark ? 'rgba(12, 16, 28, 0.85)' : '#ffffff',
        color: isDark ? '#e2e8f0' : '#0f172a',
        border: `1px solid ${isDark ? 'rgba(148, 163, 184, 0.22)' : 'rgba(100, 116, 139, 0.28)'}`,
        borderRadius: '8px',
        overflow: 'hidden',
      },
      '&.cm-focused': {
        outline: 'none',
        borderColor: isDark ? '#38bdf8' : '#0284c7',
        boxShadow: isDark
          ? '0 0 0 1px rgba(56, 189, 248, 0.35)'
          : '0 0 0 1px rgba(2, 132, 199, 0.28)',
      },
      '.cm-scroller': {
        fontFamily:
          "'JetBrains Mono', 'Cascadia Code', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
        lineHeight: '1.6',
        minHeight: `${minHeight}px`,
        ...(maxHeight ? { maxHeight: `${maxHeight}px`, overflowY: 'auto' } : {}),
      },
      '.cm-content': {
        padding: '8px 10px',
        caretColor: isDark ? '#38bdf8' : '#0284c7',
      },
      '.cm-gutters': {
        backgroundColor: isDark ? 'rgba(15, 23, 42, 0.72)' : '#f8fafc',
        color: isDark ? '#64748b' : '#94a3b8',
        borderRight: `1px solid ${isDark ? 'rgba(148, 163, 184, 0.14)' : '#e2e8f0'}`,
        fontSize: '11px',
      },
      '.cm-activeLine': {
        backgroundColor: isDark ? 'rgba(56, 189, 248, 0.06)' : 'rgba(2, 132, 199, 0.05)',
      },
      '.cm-activeLineGutter': {
        backgroundColor: isDark ? 'rgba(56, 189, 248, 0.12)' : 'rgba(2, 132, 199, 0.1)',
        color: isDark ? '#bae6fd' : '#0369a1',
      },
      '.cm-selectionBackground, ::selection': {
        backgroundColor: isDark ? 'rgba(99, 102, 241, 0.32) !important' : 'rgba(99, 102, 241, 0.2) !important',
      },
      '.cm-st-macro': {
        color: isDark ? '#fbbf24' : '#b45309',
        backgroundColor: isDark ? 'rgba(251, 191, 36, 0.12)' : 'rgba(251, 191, 36, 0.18)',
        borderRadius: '4px',
        padding: '0 2px',
        fontWeight: '600',
      },
      '.cm-st-ejs': {
        color: isDark ? '#67e8f9' : '#0e7490',
        backgroundColor: isDark ? 'rgba(6, 182, 212, 0.12)' : 'rgba(6, 182, 212, 0.12)',
        borderRadius: '3px',
      },
      '.cm-st-mvu-tag': {
        color: isDark ? '#34d399' : '#047857',
        backgroundColor: isDark ? 'rgba(16, 185, 129, 0.14)' : 'rgba(16, 185, 129, 0.14)',
        borderRadius: '4px',
        fontWeight: '700',
      },
      '.cm-st-start-marker': {
        color: isDark ? '#f472b6' : '#be185d',
        fontWeight: '700',
      },
      '.cm-tooltip': {
        backgroundColor: isDark ? '#0f172a' : '#ffffff',
        border: `1px solid ${isDark ? 'rgba(148,163,184,0.3)' : '#cbd5e1'}`,
        color: isDark ? '#f1f5f9' : '#0f172a',
        borderRadius: '7px',
        fontSize: '12px',
      },
    },
    { dark: isDark },
  );
}

export const TavernCodeEditor: React.FC<TavernCodeEditorProps> = ({
  value,
  onChange,
  mode = 'tavern-prose',
  theme = 'dark',
  minHeight = 130,
  maxHeight = 420,
  readOnly = false,
  showLineNumbers = true,
  definedVariablePaths = [],
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const modeRef = useRef<TavernEditorMode>(mode);
  const definedPathsRef = useRef<string[]>(definedVariablePaths);

  onChangeRef.current = onChange;
  modeRef.current = mode;
  definedPathsRef.current = definedVariablePaths;

  const langComp = useRef(new Compartment());
  const themeComp = useRef(new Compartment());
  const readOnlyComp = useRef(new Compartment());
  const gutterComp = useRef(new Compartment());

  useEffect(() => {
    if (!hostRef.current) return;

    const state = EditorState.create({
      doc: value,
      extensions: [
        gutterComp.current.of(showLineNumbers ? [lineNumbers(), foldGutter(), lintGutter()] : []),
        highlightSpecialChars(),
        history(),
        drawSelection(),
        EditorState.allowMultipleSelections.of(true),
        bracketMatching(),
        closeBrackets(),
        autocompletion({
          override: [createTavernCompletionSource(definedPathsRef)],
          activateOnTyping: true,
        }),
        highlightActiveLine(),
        highlightSelectionMatches(),
        EditorView.lineWrapping,
        keymap.of([
          indentWithTab,
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...foldKeymap,
        ]),
        langComp.current.of(getLanguageExtension(mode)),
        themeComp.current.of([
          buildEditorTheme(theme, minHeight, maxHeight),
          syntaxHighlighting(theme === 'light' ? lightHighlightStyle : darkHighlightStyle),
        ]),
        readOnlyComp.current.of(EditorState.readOnly.of(readOnly)),
        createTavernLinter(modeRef, definedPathsRef),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const txt = update.state.doc.toString();
            onChangeRef.current(txt);
          }
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent: hostRef.current,
    });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync external value changes without resetting cursor when typing
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentText = view.state.doc.toString();
    if (currentText !== value) {
      view.dispatch({
        changes: { from: 0, to: currentText.length, insert: value },
      });
    }
  }, [value]);

  // Reconfigure mode / theme / readonly / lineNumbers dynamically
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        langComp.current.reconfigure(getLanguageExtension(mode)),
        themeComp.current.reconfigure([
          buildEditorTheme(theme, minHeight, maxHeight),
          syntaxHighlighting(theme === 'light' ? lightHighlightStyle : darkHighlightStyle),
        ]),
        readOnlyComp.current.reconfigure(EditorState.readOnly.of(readOnly)),
        gutterComp.current.reconfigure(
          showLineNumbers ? [lineNumbers(), foldGutter(), lintGutter()] : [],
        ),
      ],
    });
  }, [mode, theme, minHeight, maxHeight, readOnly, showLineNumbers]);

  return <div ref={hostRef} className="tavern-cm-wrapper" />;
};
