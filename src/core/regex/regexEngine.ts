import type { RegexPlacement, RegexScript } from '../types.ts';
import { expandMacros, type MacroContext } from '../prompt/macroEngine.ts';

export type RegexPhase = 'user_input' | 'ai_output' | 'world_info' | 'prompt' | 'display';

export interface RegexPipelineOptions {
  phase: RegexPhase;
  scripts: RegexScript[];
  depth?: number; // 0 = newest message, 1 = previous message, ...
  placementHint?: RegexPlacement;
  macroCtx?: MacroContext;
}

export function parseScriptRegex(raw: string): RegExp | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/')) {
    const lastSlash = trimmed.lastIndexOf('/');
    if (lastSlash > 0) {
      const pattern = trimmed.slice(1, lastSlash);
      const flags = trimmed.slice(lastSlash + 1).replace(/[^gimsuy]/g, '');
      try {
        return new RegExp(pattern, flags);
      } catch {
        return null;
      }
    }
  }
  try {
    return new RegExp(trimmed, 'g');
  } catch {
    return null;
  }
}

function shouldRunInPhase(script: RegexScript, opts: RegexPipelineOptions): boolean {
  if (script.disabled) return false;
  const depth = opts.depth ?? 0;
  if (script.minDepth !== null && depth < script.minDepth) return false;
  if (script.maxDepth !== null && depth > script.maxDepth) return false;

  switch (opts.phase) {
    case 'user_input':
      return !script.markdownOnly && !script.promptOnly && script.placement.includes('user_input');
    case 'ai_output':
      return !script.markdownOnly && !script.promptOnly && script.placement.includes('ai_output');
    case 'world_info':
      return !script.markdownOnly && !script.promptOnly && script.placement.includes('world_info');
    case 'prompt':
      if (!script.promptOnly) return false;
      if (opts.placementHint && !script.placement.includes(opts.placementHint)) return false;
      return true;
    case 'display':
      if (!script.markdownOnly) return false;
      if (opts.placementHint && !script.placement.includes(opts.placementHint)) return false;
      return true;
    default:
      return false;
  }
}

export function applyRegexPipeline(text: string, opts: RegexPipelineOptions): string {
  if (!text || opts.scripts.length === 0) return text;
  let current = text;

  for (const script of opts.scripts) {
    if (!shouldRunInPhase(script, opts)) continue;

    let rawPattern = script.findRegex;
    if (script.substituteRegex && opts.macroCtx) {
      rawPattern = expandMacros(rawPattern, opts.macroCtx).text;
    }
    const regex = parseScriptRegex(rawPattern);
    if (!regex) continue;

    let replacement = script.replaceString;
    if (opts.macroCtx) {
      replacement = expandMacros(replacement, opts.macroCtx).text;
    }

    current = current.replace(regex, (...args) => {
      const fullMatch = String(args[0] ?? '');
      let cleanedMatch = fullMatch;
      for (const trimStr of script.trimStrings) {
        if (trimStr) {
          cleanedMatch = cleanedMatch.split(trimStr).join('');
        }
      }

      // Support {{match}} and numbered capture groups $1..$9 and $<name>
      let out = replacement.replace(/\{\{match\}\}/gi, cleanedMatch);
      out = out.replace(/\$(\d+)/g, (_, numStr: string) => {
        const idx = Number.parseInt(numStr, 10);
        if (idx === 0) return cleanedMatch;
        const cap = args[idx];
        return typeof cap === 'string' ? cap : '';
      });
      const lastArg = args[args.length - 1];
      if (lastArg && typeof lastArg === 'object' && !Array.isArray(lastArg)) {
        const namedGroups = lastArg as Record<string, string | undefined>;
        out = out.replace(/\$<([A-Za-z0-9_]+)>/g, (_, groupName: string) => {
          return namedGroups[groupName] ?? '';
        });
      }
      return out;
    });
  }

  return current;
}
