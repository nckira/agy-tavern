import { Tiktoken } from 'js-tiktoken/lite';
import cl100kBase from 'js-tiktoken/ranks/cl100k_base';

let encoder: Tiktoken | null = null;

function getEncoder(): Tiktoken | null {
  if (encoder) return encoder;
  try {
    encoder = new Tiktoken(cl100kBase);
    return encoder;
  } catch {
    return null;
  }
}

export function countTokens(text: string): number {
  if (!text) return 0;
  const enc = getEncoder();
  if (enc) {
    try {
      return enc.encode(text).length;
    } catch {
      // Fallback for unpaired surrogates or unexpected special tokens
    }
  }
  // Approximate fallback (~3.5 chars/token for mixed CJK/ASCII)
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x2e80) cjk++;
  }
  const nonCjk = text.length - cjk;
  return Math.ceil(cjk * 1.1 + nonCjk / 3.8);
}

export function countMessageTokens(messages: Array<{ role: string; content: string }>): number {
  let total = 3; // reply priming overhead
  for (const m of messages) {
    total += 4 + countTokens(m.role) + countTokens(m.content);
  }
  return total;
}
