export interface StScriptSendOptions {
  trigger?: boolean;
}

export interface StScriptHostCallbacks {
  onSend?: (text: string, options?: StScriptSendOptions) => Promise<string | void> | string | void;
  onSendAs?: (name: string, text: string) => Promise<string | void> | string | void;
  onSys?: (text: string) => Promise<string | void> | string | void;
  onEcho?: (text: string) => Promise<void> | void;
  onTrigger?: () => Promise<string | void> | string | void;
  onGen?: (text?: string) => Promise<string | void> | string | void;

  getVar?: (key: string) => Promise<string | undefined> | string | undefined;
  setVar?: (key: string, value: string) => Promise<void> | void;
  delVar?: (key: string) => Promise<void> | void;
  variables?: Record<string, string>;

  getGlobalVar?: (key: string) => Promise<string | undefined> | string | undefined;
  setGlobalVar?: (key: string, value: string) => Promise<void> | void;
  globalVariables?: Record<string, string>;

  rng?: () => number;
}

export interface StScriptCommandTrace {
  command: string;
  raw: string;
  output: string;
}

export interface StScriptRunResult {
  output: string;
  pipe: string;
  variables: Record<string, string>;
  globalVariables: Record<string, string>;
  echoes: string[];
  traces: StScriptCommandTrace[];
}

interface ParsedToken {
  value: string;
  hasUnquotedEquals: boolean;
}

interface ParsedCommand {
  command: string;
  raw: string;
  named: Record<string, string>;
  positional: string[];
}

/**
 * Splits an STscript pipeline on unquoted, unescaped `|` characters.
 */
function splitPipeline(script: string): string[] {
  const segments: string[] = [];
  let buf = '';
  let quote: '"' | "'" | '`' | null = null;
  let escaped = false;

  for (let i = 0; i < script.length; i += 1) {
    const ch = script[i];
    if (escaped) {
      buf += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      buf += ch;
      escaped = true;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      }
      buf += ch;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === '|') {
      const trimmed = buf.trim();
      if (trimmed) segments.push(trimmed);
      buf = '';
      continue;
    }
    buf += ch;
  }

  const tail = buf.trim();
  if (tail) segments.push(tail);
  return segments;
}

/**
 * Tokenizes a single STscript command segment, preserving quoted spans and
 * distinguishing unquoted `key=value` named arguments from positional text.
 */
function tokenizeCommand(rawSegment: string): ParsedToken[] {
  const tokens: ParsedToken[] = [];
  let i = 0;
  const len = rawSegment.length;

  while (i < len) {
    while (i < len && /\s/.test(rawSegment[i])) i += 1;
    if (i >= len) break;

    let value = '';
    let quote: '"' | "'" | '`' | null = null;
    let escaped = false;
    let hasUnquotedEquals = false;
    let seenQuote = false;

    while (i < len) {
      const ch = rawSegment[i];
      if (escaped) {
        value += ch;
        escaped = false;
        i += 1;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        i += 1;
        continue;
      }
      if (quote !== null) {
        if (ch === quote) {
          quote = null;
        } else {
          value += ch;
        }
        i += 1;
        continue;
      }
      if (/\s/.test(ch)) {
        break;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        seenQuote = true;
        i += 1;
        continue;
      }
      if (ch === '=' && !seenQuote && !hasUnquotedEquals) {
        hasUnquotedEquals = true;
      }
      value += ch;
      i += 1;
    }

    if (escaped) {
      value += '\\';
    }
    tokens.push({ value, hasUnquotedEquals });
  }

  return tokens;
}

function parseCommand(rawSegment: string): ParsedCommand {
  const tokens = tokenizeCommand(rawSegment);
  const head = tokens[0]?.value ?? '';
  const command = head.replace(/^\/+/, '').toLowerCase();
  const named: Record<string, string> = {};
  const positional: string[] = [];

  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.hasUnquotedEquals) {
      const eqIdx = tok.value.indexOf('=');
      const key = tok.value.slice(0, eqIdx);
      if (/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(key)) {
        named[key] = tok.value.slice(eqIdx + 1);
        continue;
      }
    }
    positional.push(tok.value);
  }

  return { command, raw: rawSegment, named, positional };
}

function replacePipeToken(text: string, pipeValue: string): string {
  if (!text.includes('{{')) return text;
  return text.replace(/\{\{\s*pipe\s*\}\}/gi, () => pipeValue);
}

function hydrateParsedCommand(parsed: ParsedCommand, pipeValue: string): ParsedCommand {
  const named: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed.named)) {
    named[replacePipeToken(k, pipeValue)] = replacePipeToken(v, pipeValue);
  }
  const positional = parsed.positional.map((arg) => replacePipeToken(arg, pipeValue));
  return {
    command: parsed.command,
    raw: parsed.raw,
    named,
    positional,
  };
}

function extractKeyAndValue(cmd: ParsedCommand): { key: string; value: string } {
  if (cmd.named.key !== undefined) {
    const value =
      cmd.named.value !== undefined ? cmd.named.value : cmd.positional.join(' ');
    return { key: cmd.named.key, value };
  }
  const key = cmd.positional[0] ?? '';
  const value = cmd.positional.slice(1).join(' ');
  return { key, value };
}

function rollDiceExpr(expr: string, rng: () => number): string {
  const trimmed = expr.trim();
  const bareInt = /^\d+$/.exec(trimmed);
  const normalized = bareInt ? `1d${bareInt[0]}` : trimmed;
  const match = /^\s*(\d+)?\s*d\s*(\d+)\s*([+-]\s*\d+)?\s*$/i.exec(normalized);
  if (!match) return '0';
  const count = Math.min(100, Math.max(1, Number.parseInt(match[1] || '1', 10)));
  const sides = Math.min(10000, Math.max(1, Number.parseInt(match[2], 10)));
  const mod = match[3] ? Number.parseInt(match[3].replace(/\s+/g, ''), 10) : 0;
  let total = mod;
  for (let i = 0; i < count; i += 1) {
    total += Math.floor(rng() * sides) + 1;
  }
  return String(total);
}

/**
 * Executes an STscript pipeline against host callbacks and variable stores.
 */
export async function executeStScript(
  script: string,
  host: StScriptHostCallbacks = {},
): Promise<StScriptRunResult> {
  const localVars: Record<string, string> = { ...(host.variables ?? {}) };
  const localGlobalVars: Record<string, string> = { ...(host.globalVariables ?? {}) };
  const echoes: string[] = [];
  const traces: StScriptCommandTrace[] = [];
  const rng = host.rng ?? Math.random;

  const readVar = async (key: string): Promise<string> => {
    if (!key) return '';
    if (host.getVar) {
      const val = await host.getVar(key);
      if (val !== undefined) {
        localVars[key] = String(val);
        return String(val);
      }
    }
    return localVars[key] ?? '';
  };

  const writeVar = async (key: string, value: string): Promise<void> => {
    if (!key) return;
    localVars[key] = value;
    if (host.setVar) {
      await host.setVar(key, value);
    }
  };

  const removeVar = async (key: string): Promise<void> => {
    if (!key) return;
    delete localVars[key];
    if (host.delVar) {
      await host.delVar(key);
    }
  };

  const readGlobalVar = async (key: string): Promise<string> => {
    if (!key) return '';
    if (host.getGlobalVar) {
      const val = await host.getGlobalVar(key);
      if (val !== undefined) {
        localGlobalVars[key] = String(val);
        return String(val);
      }
    }
    return localGlobalVars[key] ?? '';
  };

  const writeGlobalVar = async (key: string, value: string): Promise<void> => {
    if (!key) return;
    localGlobalVars[key] = value;
    if (host.setGlobalVar) {
      await host.setGlobalVar(key, value);
    }
  };

  const rawSegments = splitPipeline(script || '');
  const parsedSegments = rawSegments.map(parseCommand);
  let pipe = '';

  for (let i = 0; i < parsedSegments.length; i += 1) {
    const cmd = hydrateParsedCommand(parsedSegments[i], pipe);
    const textArg = cmd.positional.join(' ');
    let nextPipe = pipe;

    switch (cmd.command) {
      case 'send': {
        const nextParsed = parsedSegments[i + 1];
        const canMergeNext =
          nextParsed &&
          (nextParsed.command === 'trigger' ||
            (nextParsed.command === 'gen' && nextParsed.positional.length === 0));

        if (canMergeNext) {
          const res = host.onSend ? await host.onSend(textArg, { trigger: true }) : undefined;
          nextPipe = typeof res === 'string' ? res : textArg;
          traces.push({ command: 'send', raw: cmd.raw, output: nextPipe });
          traces.push({
            command: nextParsed.command,
            raw: nextParsed.raw,
            output: nextPipe,
          });
          i += 1;
        } else {
          const res = host.onSend ? await host.onSend(textArg, { trigger: false }) : undefined;
          nextPipe = typeof res === 'string' ? res : textArg;
          traces.push({ command: 'send', raw: cmd.raw, output: nextPipe });
        }
        break;
      }

      case 'trigger': {
        const res = host.onTrigger ? await host.onTrigger() : undefined;
        nextPipe = typeof res === 'string' ? res : pipe;
        traces.push({ command: 'trigger', raw: cmd.raw, output: nextPipe });
        break;
      }

      case 'gen': {
        const genText = textArg.trim() ? textArg : undefined;
        const res = host.onGen ? await host.onGen(genText) : undefined;
        nextPipe = typeof res === 'string' ? res : (genText ?? pipe);
        traces.push({ command: 'gen', raw: cmd.raw, output: nextPipe });
        break;
      }

      case 'sendas': {
        const senderName = cmd.named.name ?? '';
        const res = host.onSendAs ? await host.onSendAs(senderName, textArg) : undefined;
        nextPipe = typeof res === 'string' ? res : textArg;
        traces.push({ command: 'sendas', raw: cmd.raw, output: nextPipe });
        break;
      }

      case 'sys': {
        const res = host.onSys ? await host.onSys(textArg) : undefined;
        nextPipe = typeof res === 'string' ? res : textArg;
        traces.push({ command: 'sys', raw: cmd.raw, output: nextPipe });
        break;
      }

      case 'echo': {
        echoes.push(textArg);
        if (host.onEcho) {
          await host.onEcho(textArg);
        }
        nextPipe = textArg;
        traces.push({ command: 'echo', raw: cmd.raw, output: nextPipe });
        break;
      }

      case 'setvar': {
        const { key, value } = extractKeyAndValue(cmd);
        await writeVar(key, value);
        nextPipe = value;
        traces.push({ command: 'setvar', raw: cmd.raw, output: nextPipe });
        break;
      }

      case 'getvar': {
        const key = cmd.named.key ?? cmd.positional[0] ?? '';
        nextPipe = await readVar(key);
        traces.push({ command: 'getvar', raw: cmd.raw, output: nextPipe });
        break;
      }

      case 'addvar': {
        const { key, value: deltaRaw } = extractKeyAndValue(cmd);
        const curRaw = await readVar(key);
        const curTrim = curRaw.trim();
        const deltaTrim = deltaRaw.trim();
        const curNum = curTrim === '' ? 0 : Number(curTrim);
        const deltaNum = deltaTrim === '' ? Number.NaN : Number(deltaTrim);
        const nextVal =
          Number.isFinite(curNum) && Number.isFinite(deltaNum)
            ? String(curNum + deltaNum)
            : `${curRaw}${deltaRaw}`;
        await writeVar(key, nextVal);
        nextPipe = nextVal;
        traces.push({ command: 'addvar', raw: cmd.raw, output: nextPipe });
        break;
      }

      case 'incvar': {
        const key = cmd.named.key ?? cmd.positional[0] ?? '';
        const cur = Number(await readVar(key));
        const nextVal = String((Number.isFinite(cur) ? cur : 0) + 1);
        await writeVar(key, nextVal);
        nextPipe = nextVal;
        traces.push({ command: 'incvar', raw: cmd.raw, output: nextPipe });
        break;
      }

      case 'decvar': {
        const key = cmd.named.key ?? cmd.positional[0] ?? '';
        const cur = Number(await readVar(key));
        const nextVal = String((Number.isFinite(cur) ? cur : 0) - 1);
        await writeVar(key, nextVal);
        nextPipe = nextVal;
        traces.push({ command: 'decvar', raw: cmd.raw, output: nextPipe });
        break;
      }

      case 'delvar': {
        const key = cmd.named.key ?? cmd.positional[0] ?? '';
        await removeVar(key);
        nextPipe = '';
        traces.push({ command: 'delvar', raw: cmd.raw, output: nextPipe });
        break;
      }

      case 'setglobalvar': {
        const { key, value } = extractKeyAndValue(cmd);
        await writeGlobalVar(key, value);
        nextPipe = value;
        traces.push({ command: 'setglobalvar', raw: cmd.raw, output: nextPipe });
        break;
      }

      case 'getglobalvar': {
        const key = cmd.named.key ?? cmd.positional[0] ?? '';
        nextPipe = await readGlobalVar(key);
        traces.push({ command: 'getglobalvar', raw: cmd.raw, output: nextPipe });
        break;
      }

      case 'roll': {
        const diceExpr = textArg || cmd.named.dice || '1d6';
        nextPipe = rollDiceExpr(diceExpr, rng);
        traces.push({ command: 'roll', raw: cmd.raw, output: nextPipe });
        break;
      }

      case 'pass': {
        nextPipe = textArg;
        traces.push({ command: 'pass', raw: cmd.raw, output: nextPipe });
        break;
      }

      default: {
        traces.push({ command: cmd.command, raw: cmd.raw, output: pipe });
        break;
      }
    }

    pipe = nextPipe;
  }

  return {
    output: pipe,
    pipe,
    variables: localVars,
    globalVariables: localGlobalVars,
    echoes,
    traces,
  };
}
