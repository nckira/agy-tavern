import DOMPurify from 'dompurify';
import { marked } from 'marked';
import type { ChatNode, ChatSession, RegexScript, TimelineTurn } from '../../core/types.ts';
import { applyRegexPipeline } from '../../core/regex/regexEngine.ts';
import { expandMacros, type MacroContext } from '../../core/prompt/macroEngine.ts';

marked.setOptions({
  breaks: true,
  gfm: true,
});

export function getActiveBranchUI(session: ChatSession | null): TimelineTurn[] {
  if (!session) return [];
  const timeline: TimelineTurn[] = [];
  let currentId: string | null = session.activeRootId;
  const visited = new Set<string>();
  while (currentId && session.nodes[currentId] && !visited.has(currentId)) {
    visited.add(currentId);
    const node: ChatNode = session.nodes[currentId];
    const siblingIds =
      node.parentId === null
        ? session.rootIds
        : session.nodes[node.parentId]?.childrenIds ?? [node.id];
    const swipeIndex = Math.max(0, siblingIds.indexOf(node.id));
    timeline.push({
      node,
      swipeIndex,
      swipeTotal: Math.max(1, siblingIds.length),
      siblingIds,
    });
    currentId = node.activeChildId;
  }
  return timeline;
}

function stripInternalStateTags(raw: string): string {
  return raw
    .replace(/<UpdateVariable\b[^>]*>[\s\S]*?(?:<\/UpdateVariable>|$)/gi, '')
    .replace(/<JSONPatch\b[^>]*>[\s\S]*?(?:<\/JSONPatch>|$)/gi, '');
}

export function renderSafeMarkdown(raw: string): string {
  const cleaned = stripInternalStateTags(raw)
    .replace(/<\/?game\b[^>]*>/gi, '')
    .replace(/<!--\s*<\/think>\s*-->/gi, '');
  const html = marked.parse(cleaned, { async: false }) as string;
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
  });
}

export interface RenderedSegment {
  kind: 'markdown' | 'card';
  content: string;
}

export function extractRenderedSegments(
  rawText: string,
  options: {
    depth: number;
    role: 'system' | 'user' | 'assistant';
    scripts: RegexScript[];
    macroCtx: MacroContext;
  },
): { segments: RenderedSegment[]; inlineThinking?: string } {
  let working = stripInternalStateTags(rawText);
  let inlineThinking = '';

  // Extract inline <think>...</think> blocks if model emitted them directly
  working = working.replace(/<think>([\s\S]*?)<\/think>/gi, (_, inner: string) => {
    inlineThinking += (inlineThinking ? '\n' : '') + inner.trim();
    return '';
  });

  const expanded = expandMacros(working, options.macroCtx).text;
  const transformed = applyRegexPipeline(expanded, {
    phase: 'display',
    depth: options.depth,
    placementHint: options.role === 'user' ? 'user_input' : 'ai_output',
    scripts: options.scripts,
    macroCtx: options.macroCtx,
  });

  const segments: RenderedSegment[] = [];
  const cardRegex =
    /<tavern-card>([\s\S]*?)<\/tavern-card>|```(?:html)?[ \t]*\r?\n\s*(<!doctype\s+html[\s\S]*?<\/html>|<html\b[\s\S]*?<\/html>)\s*\r?\n?[ \t]*```/gi;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = cardRegex.exec(transformed)) !== null) {
    const before = transformed.slice(lastIndex, match.index).trim();
    if (before) segments.push({ kind: 'markdown', content: before });
    const cardHtml = (match[1] ?? match[2] ?? '').trim();
    if (cardHtml) segments.push({ kind: 'card', content: cardHtml });
    lastIndex = cardRegex.lastIndex;
  }

  const tail = transformed.slice(lastIndex).trim();
  if (tail) {
    segments.push({ kind: 'markdown', content: tail });
  }

  return {
    segments,
    inlineThinking: inlineThinking || undefined,
  };
}

export function rollDiceClient(expr: string): string {
  const m = /^\s*(\d+)?\s*d\s*(\d+)\s*([+-]\s*\d+)?\s*$/i.exec(expr);
  if (!m) return '0';
  const count = Math.min(100, Math.max(1, Number.parseInt(m[1] || '1', 10)));
  const sides = Math.min(10000, Math.max(1, Number.parseInt(m[2], 10)));
  const mod = m[3] ? Number.parseInt(m[3].replace(/\s+/g, ''), 10) : 0;
  let sum = mod;
  for (let i = 0; i < count; i++) {
    sum += Math.floor(Math.random() * sides) + 1;
  }
  return String(sum);
}

export function downloadBlobFile(filename: string, content: string, mime = 'application/json'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
