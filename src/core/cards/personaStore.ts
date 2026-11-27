import type { CharacterCard, MessageRole, PersonaPosition, UserPersona } from '../types.ts';

export function createDefaultPersona(): UserPersona {
  return {
    id: 'persona-default',
    name: '旅人 (User)',
    description: '一位游历于星海与未知边界的观测者，善于倾听与推理。',
    position: 'before_char',
    depth: 4,
    role: 'system',
    updatedAt: Date.now(),
  };
}

export function normalizePersona(input: Partial<UserPersona> & { name: string }): UserPersona {
  const position: PersonaPosition =
    input.position === 'after_char' || input.position === 'at_depth' ? input.position : 'before_char';
  const role: MessageRole =
    input.role === 'user' || input.role === 'assistant' ? input.role : 'system';
  return {
    id: input.id || globalThis.crypto.randomUUID(),
    name: input.name.trim() || 'User',
    avatarFile: input.avatarFile,
    description: input.description ?? '',
    position,
    depth: typeof input.depth === 'number' && Number.isFinite(input.depth) ? Math.max(0, input.depth) : 4,
    role,
    updatedAt: Date.now(),
  };
}

export function resolveEffectivePersona(
  personas: UserPersona[],
  activePersonaId: string,
  card?: CharacterCard,
): UserPersona {
  if (card?.boundPersonaId) {
    const bound = personas.find((p) => p.id === card.boundPersonaId);
    if (bound) return bound;
  }
  const active = personas.find((p) => p.id === activePersonaId);
  if (active) return active;
  return personas[0] ?? createDefaultPersona();
}
