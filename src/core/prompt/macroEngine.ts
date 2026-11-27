export interface MacroContext {
  charName: string;
  userName: string;
  personaDescription?: string;
  charDescription?: string;
  charPersonality?: string;
  scenario?: string;
  mesExamples?: string;
  original?: string;
  lastUserMessage?: string;
  lastCharMessage?: string;
  lastMessage?: string;
  chatVariables?: Record<string, string>;
  globalVariables?: Record<string, string>;
  now?: Date;
  rng?: () => number;
}

export interface MacroExpansionResult {
  text: string;
  chatVariables: Record<string, string>;
  globalVariables: Record<string, string>;
}

function rollDice(expr: string, rng: () => number): string {
  const m = /^\s*(\d+)?\s*d\s*(\d+)\s*([+-]\s*\d+)?\s*$/i.exec(expr);
  if (!m) return '0';
  const count = Math.min(100, Math.max(1, Number.parseInt(m[1] || '1', 10)));
  const sides = Math.min(10000, Math.max(1, Number.parseInt(m[2], 10)));
  const mod = m[3] ? Number.parseInt(m[3].replace(/\s+/g, ''), 10) : 0;
  let sum = mod;
  for (let i = 0; i < count; i++) {
    sum += Math.floor(rng() * sides) + 1;
  }
  return String(sum);
}

export function expandMacros(
  input: string,
  ctx: MacroContext,
): MacroExpansionResult {
  const chatVars: Record<string, string> = { ...(ctx.chatVariables || {}) };
  const globalVars: Record<string, string> = { ...(ctx.globalVariables || {}) };
  if (!input || (!input.includes('{{') && !/<(?:user|char|bot)>/i.test(input))) {
    return { text: input || '', chatVariables: chatVars, globalVariables: globalVars };
  }

  const now = ctx.now ?? new Date();
  const rng = ctx.rng ?? Math.random;

  const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const isoDate = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const isoTime = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;

  let text = input;
  // Strip comments first
  text = text.replace(/\{\{\/\/[\s\S]*?\}\}/g, '');
  // Support legacy SillyTavern <user> / <char> / <bot> macros
  text = text.replace(/<user>/gi, ctx.userName).replace(/<(?:char|bot)>/gi, ctx.charName);

  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    const next = text.replace(/\{\{([^{}]+)\}\}/g, (full, rawInner: string) => {
      const inner = rawInner.trim();
      const lower = inner.toLowerCase();

      if (lower === 'char') {
        changed = true;
        return ctx.charName;
      }
      if (lower === 'user') {
        changed = true;
        return ctx.userName;
      }
      if (lower === 'persona') {
        changed = true;
        return ctx.personaDescription ?? '';
      }
      if (lower === 'description') {
        changed = true;
        return ctx.charDescription ?? '';
      }
      if (lower === 'personality') {
        changed = true;
        return ctx.charPersonality ?? '';
      }
      if (lower === 'scenario') {
        changed = true;
        return ctx.scenario ?? '';
      }
      if (lower === 'mesexamples' || lower === 'mes_examples') {
        changed = true;
        return ctx.mesExamples ?? '';
      }
      if (lower === 'original') {
        changed = true;
        return ctx.original ?? '';
      }
      if (lower === 'lastusermessage') {
        changed = true;
        return ctx.lastUserMessage ?? '';
      }
      if (lower === 'lastcharmessage') {
        changed = true;
        return ctx.lastCharMessage ?? '';
      }
      if (lower === 'lastmessage') {
        changed = true;
        return ctx.lastMessage ?? '';
      }
      if (lower === 'newline') {
        changed = true;
        return '\n';
      }
      if (lower === 'trim') {
        changed = true;
        return '';
      }
      if (lower === 'time') {
        changed = true;
        return now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      }
      if (lower === 'date') {
        changed = true;
        return now.toLocaleDateString();
      }
      if (lower === 'weekday') {
        changed = true;
        return weekdays[now.getDay()];
      }
      if (lower === 'isotime') {
        changed = true;
        return isoTime;
      }
      if (lower === 'isodate') {
        changed = true;
        return isoDate;
      }

      if (lower.startsWith('random::') || lower.startsWith('pick::')) {
        const items = inner.split('::').slice(1);
        if (items.length === 0) return '';
        changed = true;
        return items[Math.floor(rng() * items.length)] ?? '';
      }

      if (lower.startsWith('roll:') || lower.startsWith('roll::')) {
        const expr = inner.replace(/^roll::?/i, '');
        changed = true;
        return rollDice(expr, rng);
      }

      if (lower.startsWith('getvar::')) {
        const key = inner.slice('getvar::'.length).trim();
        changed = true;
        return chatVars[key] ?? '';
      }

      if (lower.startsWith('setvar::')) {
        const rest = inner.slice('setvar::'.length);
        const sep = rest.indexOf('::');
        if (sep >= 0) {
          const key = rest.slice(0, sep).trim();
          const val = rest.slice(sep + 2);
          chatVars[key] = val;
          changed = true;
          return '';
        }
      }

      if (lower.startsWith('addvar::')) {
        const rest = inner.slice('addvar::'.length);
        const sep = rest.indexOf('::');
        if (sep >= 0) {
          const key = rest.slice(0, sep).trim();
          const deltaRaw = rest.slice(sep + 2).trim();
          const curNum = Number(chatVars[key] ?? 0);
          const deltaNum = Number(deltaRaw);
          if (Number.isFinite(curNum) && Number.isFinite(deltaNum)) {
            chatVars[key] = String(curNum + deltaNum);
          } else {
            chatVars[key] = `${chatVars[key] ?? ''}${deltaRaw}`;
          }
          changed = true;
          return '';
        }
      }

      if (lower.startsWith('incvar::')) {
        const key = inner.slice('incvar::'.length).trim();
        const cur = Number(chatVars[key] ?? 0);
        chatVars[key] = String((Number.isFinite(cur) ? cur : 0) + 1);
        changed = true;
        return chatVars[key];
      }

      if (lower.startsWith('decvar::')) {
        const key = inner.slice('decvar::'.length).trim();
        const cur = Number(chatVars[key] ?? 0);
        chatVars[key] = String((Number.isFinite(cur) ? cur : 0) - 1);
        changed = true;
        return chatVars[key];
      }

      if (lower.startsWith('getglobalvar::')) {
        const key = inner.slice('getglobalvar::'.length).trim();
        changed = true;
        return globalVars[key] ?? '';
      }

      if (lower.startsWith('setglobalvar::')) {
        const rest = inner.slice('setglobalvar::'.length);
        const sep = rest.indexOf('::');
        if (sep >= 0) {
          const key = rest.slice(0, sep).trim();
          const val = rest.slice(sep + 2);
          globalVars[key] = val;
          changed = true;
          return '';
        }
      }

      return full;
    });

    text = next;
    if (!changed) break;
  }

  if (input.includes('{{trim}}')) {
    text = text.trim();
  }

  return { text, chatVariables: chatVars, globalVariables: globalVars };
}
