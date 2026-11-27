import type { ChatNode, MemoryPluginConfig, MessageRole } from '../types.ts';

export const DEFAULT_MEMORY_PLUGIN_CONFIG: MemoryPluginConfig = {
  enabled: false,
  recentFullFloors: 10,
  autoInjectPrompt: true,
  summaryPrompt:
    '[记忆摘要指令] 请在每次回复的最末尾（所有剧情与状态更新标签之后）附带一行极简客观摘要，使用 <memory_summary>...</memory_summary> 包裹（1-2句话概括本轮关键行动、地点变更与重要状态/关系变化，供长期记忆压缩使用）。',
};

export function normalizeMemoryPluginConfig(
  raw?: Partial<MemoryPluginConfig> | null,
): MemoryPluginConfig {
  const floorsRaw =
    typeof raw?.recentFullFloors === 'number' && Number.isFinite(raw.recentFullFloors)
      ? Math.floor(raw.recentFullFloors)
      : DEFAULT_MEMORY_PLUGIN_CONFIG.recentFullFloors;

  return {
    enabled: Boolean(raw?.enabled),
    recentFullFloors: Math.max(2, Math.min(60, floorsRaw)),
    autoInjectPrompt:
      typeof raw?.autoInjectPrompt === 'boolean'
        ? raw.autoInjectPrompt
        : DEFAULT_MEMORY_PLUGIN_CONFIG.autoInjectPrompt,
    summaryPrompt:
      typeof raw?.summaryPrompt === 'string' && raw.summaryPrompt.trim()
        ? raw.summaryPrompt
        : DEFAULT_MEMORY_PLUGIN_CONFIG.summaryPrompt,
  };
}

const MEMORY_SUMMARY_RE = /<memory_summary\b[^>]*>([\s\S]*?)<\/memory_summary>/gi;
const COMPAT_SUMMARY_RES: Array<{ tag: string; re: RegExp }> = [
  { tag: 'wave_summary', re: /<wave_summary\b[^>]*>([\s\S]*?)<\/wave_summary>/gi },
  { tag: 'summary', re: /<summary\b[^>]*>([\s\S]*?)<\/summary>/gi },
];

export interface ExtractedMemorySummary {
  summary: string;
  strippedText: string;
  matchedTag: string | null;
}

export function stripMemorySummaryTags(text: string): string {
  if (!text) return '';
  return text.replace(MEMORY_SUMMARY_RE, '').replace(/\n{3,}/g, '\n\n').trim();
}

export function extractMemorySummary(text: string): ExtractedMemorySummary {
  if (!text) return { summary: '', strippedText: '', matchedTag: null };

  let lastOwn = '';
  for (const m of text.matchAll(MEMORY_SUMMARY_RE)) {
    const inner = (m[1] ?? '').trim();
    if (inner) lastOwn = inner;
  }
  if (lastOwn) {
    return {
      summary: lastOwn,
      strippedText: stripMemorySummaryTags(text),
      matchedTag: 'memory_summary',
    };
  }

  // Strip `<details>...</details>` before checking `<summary>` so collapsible HTML blocks are never hijacked
  const withoutDetails = text.replace(/<details\b[^>]*>[\s\S]*?<\/details>/gi, '');
  for (const { tag, re } of COMPAT_SUMMARY_RES) {
    const target = tag === 'summary' ? withoutDetails : text;
    let lastCompat = '';
    for (const m of target.matchAll(re)) {
      const inner = (m[1] ?? '').trim();
      if (inner) lastCompat = inner;
    }
    if (lastCompat) {
      return {
        summary: lastCompat,
        strippedText: text,
        matchedTag: tag,
      };
    }
  }

  return { summary: '', strippedText: text, matchedTag: null };
}

export function buildFallbackSummary(text: string, maxChars = 180): string {
  const cleaned = String(text ?? '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(
      /<(?:thinking|thought|cot|UpdateVariable|JSONPatch|memory_summary)\b[^>]*>[\s\S]*?<\/(?:thinking|thought|cot|UpdateVariable|JSONPatch|memory_summary)>/gi,
      '',
    )
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '(暂无摘要)';
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned;
}

export interface CompressedHistoryResult {
  history: Array<{ role: MessageRole; content: string }>;
  summarizedCount: number;
  fullCount: number;
}

export function compressHistoryWithMemory(
  nodes: ChatNode[],
  config: MemoryPluginConfig,
  opts: { charName: string; userName: string },
): CompressedHistoryResult {
  const recentLimit = Math.max(1, Math.floor(config.recentFullFloors || 10));

  if (!config.enabled || nodes.length <= recentLimit) {
    return {
      history: nodes.map((n) => ({
        role: n.role,
        content: n.role === 'assistant' ? stripMemorySummaryTags(n.content) : n.content,
      })),
      summarizedCount: 0,
      fullCount: nodes.length,
    };
  }

  const splitAt = nodes.length - recentLimit;
  const older = nodes.slice(0, splitAt);
  const recent = nodes.slice(splitAt);

  const summaryLines = older.map((n, idx) => {
    const speaker = n.role === 'user' ? opts.userName : n.role === 'assistant' ? opts.charName : 'System';
    const rawSummary = n.memorySummary?.trim() || buildFallbackSummary(n.content, 160);
    return `#${idx + 1} [${speaker}] ${rawSummary}`;
  });

  const history: Array<{ role: MessageRole; content: string }> = [
    {
      role: 'system',
      content: `[前情记忆摘要 / Earlier Story Summaries (${older.length} floors)]\n${summaryLines.join('\n')}`,
    },
    ...recent.map((n) => ({
      role: n.role,
      content: n.role === 'assistant' ? stripMemorySummaryTags(n.content) : n.content,
    })),
  ];

  return {
    history,
    summarizedCount: older.length,
    fullCount: recent.length,
  };
}
