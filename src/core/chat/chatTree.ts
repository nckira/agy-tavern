import { randomUUID } from 'node:crypto';
import type {
  CharacterCard,
  ChatNode,
  ChatSession,
  LoreTimedState,
  MessageRole,
  TimelineTurn,
} from '../types.ts';
import { expandMacros } from '../prompt/macroEngine.ts';
import {
  applyMvuUpdatesFromText,
  deepClone,
  deepMergeMvuObjects,
  extractStructuredState,
  isPlainObject,
  serializeStructuredToFlat,
  type MvuState,
} from '../mvu/mvuEngine.ts';

function resolveCardInitVariables(card: CharacterCard): MvuState | undefined {
  if (isPlainObject(card.initVariables)) {
    return extractStructuredState({}, card.initVariables);
  }
  const extInit = card.extensions?.mvu_init;
  if (isPlainObject(extInit)) {
    return extractStructuredState({}, extInit);
  }
  return undefined;
}

export function createChatFromCard(
  card: CharacterCard,
  personaId: string,
  userName: string,
  globalVariables: Record<string, string> = {},
): ChatSession {
  const now = Date.now();
  const greetings = [card.firstMes, ...card.alternateGreetings].filter((g, idx) =>
    idx === 0 ? true : g.trim().length > 0,
  );
  if (greetings.length === 0) greetings.push(`你好，我是 ${card.name}。`);

  const baseStructured = resolveCardInitVariables(card);
  const baseFlatVars = baseStructured ? serializeStructuredToFlat(baseStructured, {}) : {};

  const nodes: Record<string, ChatNode> = {};
  const rootIds: string[] = [];

  for (let gIdx = 0; gIdx < greetings.length; gIdx++) {
    const rawGreeting = greetings[gIdx];
    const patchMap = isPlainObject(card.extensions?.greeting_patches)
      ? (card.extensions!.greeting_patches as Record<string, unknown>)
      : undefined;
    const rawPatchForIdx = patchMap && isPlainObject(patchMap[String(gIdx)])
      ? (patchMap[String(gIdx)] as Record<string, unknown>)
      : undefined;
    const patchStruct = rawPatchForIdx
      ? (isPlainObject(rawPatchForIdx.stat_data) ? rawPatchForIdx : { stat_data: rawPatchForIdx })
      : undefined;

    const mergedInitStruct = patchStruct
      ? extractStructuredState({}, deepMergeMvuObjects(baseStructured || {}, patchStruct))
      : baseStructured;
    const effectiveBaseFlat = mergedInitStruct
      ? serializeStructuredToFlat(mergedInitStruct, {})
      : baseFlatVars;

    const expanded = expandMacros(rawGreeting, {
      charName: card.name,
      userName,
      charDescription: card.description,
      charPersonality: card.personality,
      scenario: card.scenario,
      chatVariables: { ...effectiveBaseFlat },
      globalVariables,
    });
    const seedStructured = mergedInitStruct
      ? deepClone(mergedInitStruct)
      : Object.keys(expanded.chatVariables).length > 0
        ? extractStructuredState(expanded.chatVariables)
        : {};
    const mvuRes = applyMvuUpdatesFromText(expanded.text, seedStructured);
    const hasMvuTag = /<(?:UpdateVariable|JSONPatch)\b/i.test(expanded.text);
    const cleanedGreetingText = hasMvuTag ? mvuRes.cleanedText : expanded.text;
    const nodeStructured =
      mvuRes.patches.length > 0
        ? mvuRes.nextState
        : Object.keys(seedStructured).length > 0
          ? seedStructured
          : undefined;
    const nodeVariablesSnapshot = nodeStructured
      ? serializeStructuredToFlat(nodeStructured, expanded.chatVariables)
      : expanded.chatVariables;

    const nodeId = randomUUID();
    nodes[nodeId] = {
      id: nodeId,
      parentId: null,
      childrenIds: [],
      activeChildId: null,
      role: 'assistant',
      name: card.name,
      content: cleanedGreetingText,
      variablesSnapshot: nodeVariablesSnapshot,
      ...(nodeStructured ? { structuredVariables: nodeStructured } : {}),
      loreTimedState: { stickyUntilTurn: {}, cooldownUntilTurn: {} },
      createdAt: now,
      updatedAt: now,
    };
    rootIds.push(nodeId);
  }

  return {
    id: randomUUID(),
    characterId: card.id,
    personaId,
    title: `${card.name} — ${new Date(now).toLocaleDateString()}`,
    rootIds,
    activeRootId: rootIds[0],
    nodes,
    createdAt: now,
    updatedAt: now,
  };
}

export function getActiveBranch(session: ChatSession): TimelineTurn[] {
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

export function getActiveLeafNode(session: ChatSession): ChatNode | null {
  const branch = getActiveBranch(session);
  return branch.length > 0 ? branch[branch.length - 1].node : null;
}

export function appendMessage(
  session: ChatSession,
  parentId: string | null,
  nodeData: {
    role: MessageRole;
    name: string;
    content: string;
    reasoning?: string;
    variablesSnapshot?: Record<string, string>;
    structuredVariables?: Record<string, unknown>;
    loreTimedState?: LoreTimedState;
    modelInfo?: ChatNode['modelInfo'];
  },
): { session: ChatSession; node: ChatNode } {
  const now = Date.now();
  const id = randomUUID();
  const parentNode = parentId ? session.nodes[parentId] : undefined;
  const inheritedVars =
    nodeData.variablesSnapshot ??
    (parentNode ? { ...parentNode.variablesSnapshot } : {});
  const inheritedStructured =
    nodeData.structuredVariables !== undefined
      ? deepClone(nodeData.structuredVariables)
      : nodeData.variablesSnapshot !== undefined
        ? extractStructuredState(nodeData.variablesSnapshot)
        : parentNode?.structuredVariables !== undefined
          ? deepClone(parentNode.structuredVariables)
          : undefined;
  const inheritedLore =
    nodeData.loreTimedState ?? parentNode?.loreTimedState;

  const newNode: ChatNode = {
    id,
    parentId,
    childrenIds: [],
    activeChildId: null,
    role: nodeData.role,
    name: nodeData.name,
    content: nodeData.content,
    reasoning: nodeData.reasoning,
    variablesSnapshot: inheritedVars,
    ...(inheritedStructured ? { structuredVariables: inheritedStructured } : {}),
    loreTimedState: inheritedLore,
    modelInfo: nodeData.modelInfo,
    createdAt: now,
    updatedAt: now,
  };

  const nextNodes: Record<string, ChatNode> = {
    ...session.nodes,
    [id]: newNode,
  };

  let nextRootIds = session.rootIds;
  let nextActiveRootId = session.activeRootId;

  if (parentId === null) {
    nextRootIds = [...session.rootIds, id];
    nextActiveRootId = id;
  } else if (parentNode) {
    nextNodes[parentId] = {
      ...parentNode,
      childrenIds: [...parentNode.childrenIds, id],
      activeChildId: id,
      updatedAt: now,
    };
  }

  return {
    node: newNode,
    session: {
      ...session,
      rootIds: nextRootIds,
      activeRootId: nextActiveRootId,
      nodes: nextNodes,
      updatedAt: now,
    },
  };
}

export function switchSwipe(
  session: ChatSession,
  nodeId: string,
  target: 'prev' | 'next' | string,
): ChatSession {
  const node = session.nodes[nodeId];
  if (!node) return session;

  const siblings =
    node.parentId === null
      ? session.rootIds
      : session.nodes[node.parentId]?.childrenIds ?? [];
  if (siblings.length === 0) return session;

  let targetId: string;
  if (target === 'prev' || target === 'next') {
    const idx = siblings.indexOf(nodeId);
    const delta = target === 'next' ? 1 : -1;
    const nextIdx = (idx + delta + siblings.length) % siblings.length;
    targetId = siblings[nextIdx];
  } else {
    if (!siblings.includes(target)) return session;
    targetId = target;
  }

  const now = Date.now();
  if (node.parentId === null) {
    return {
      ...session,
      activeRootId: targetId,
      updatedAt: now,
    };
  }

  const parent = session.nodes[node.parentId];
  if (!parent) return session;
  return {
    ...session,
    nodes: {
      ...session.nodes,
      [parent.id]: {
        ...parent,
        activeChildId: targetId,
        updatedAt: now,
      },
    },
    updatedAt: now,
  };
}

export function activateNodePath(session: ChatSession, targetNodeId: string): ChatSession {
  if (!session.nodes[targetNodeId]) return session;
  const nextNodes: Record<string, ChatNode> = { ...session.nodes };
  let cur: ChatNode | undefined = nextNodes[targetNodeId];
  let rootId = session.activeRootId;
  const visited = new Set<string>();

  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    if (cur.parentId === null) {
      rootId = cur.id;
      break;
    }
    const parent: ChatNode | undefined = nextNodes[cur.parentId];
    if (!parent) break;
    nextNodes[parent.id] = {
      ...parent,
      activeChildId: cur.id,
    };
    cur = parent;
  }

  return {
    ...session,
    activeRootId: rootId,
    nodes: nextNodes,
    updatedAt: Date.now(),
  };
}

export function editMessageInPlace(
  session: ChatSession,
  nodeId: string,
  newContent: string,
  newVariables?: Record<string, string>,
  newStructuredVariables?: Record<string, unknown>,
): ChatSession {
  const node = session.nodes[nodeId];
  if (!node) return session;
  const now = Date.now();
  const nextStructured =
    newStructuredVariables !== undefined
      ? deepClone(newStructuredVariables)
      : newVariables !== undefined
        ? extractStructuredState(newVariables)
        : node.structuredVariables !== undefined
          ? deepClone(node.structuredVariables)
          : undefined;
  return {
    ...session,
    nodes: {
      ...session.nodes,
      [nodeId]: {
        ...node,
        content: newContent,
        variablesSnapshot: newVariables ?? node.variablesSnapshot,
        ...(nextStructured !== undefined ? { structuredVariables: nextStructured } : {}),
        updatedAt: now,
      },
    },
    updatedAt: now,
  };
}

export function forkBranchFromEdit(
  session: ChatSession,
  nodeId: string,
  newContent: string,
): { session: ChatSession; node: ChatNode } {
  const existing = session.nodes[nodeId];
  if (!existing) {
    throw new Error(`Chat node ${nodeId} not found`);
  }
  return appendMessage(session, existing.parentId, {
    role: existing.role,
    name: existing.name,
    content: newContent,
    variablesSnapshot: { ...existing.variablesSnapshot },
    structuredVariables:
      existing.structuredVariables !== undefined ? deepClone(existing.structuredVariables) : undefined,
    loreTimedState: existing.loreTimedState,
    modelInfo: existing.modelInfo,
  });
}

export function deleteNodeSubtree(session: ChatSession, nodeId: string): ChatSession {
  const target = session.nodes[nodeId];
  if (!target) return session;

  const toDelete = new Set<string>();
  const collect = (id: string) => {
    if (toDelete.has(id)) return;
    toDelete.add(id);
    const n = session.nodes[id];
    if (n) {
      for (const c of n.childrenIds) collect(c);
    }
  };
  collect(nodeId);

  const nextNodes: Record<string, ChatNode> = {};
  for (const [id, n] of Object.entries(session.nodes)) {
    if (!toDelete.has(id)) nextNodes[id] = n;
  }

  const nextRoots = session.rootIds.filter((id) => !toDelete.has(id));
  let nextActiveRoot = session.activeRootId;
  if (toDelete.has(nextActiveRoot)) {
    nextActiveRoot = nextRoots[0] || '';
  }

  if (target.parentId && nextNodes[target.parentId]) {
    const parent = nextNodes[target.parentId];
    const remainingChildren = parent.childrenIds.filter((c) => !toDelete.has(c));
    nextNodes[parent.id] = {
      ...parent,
      childrenIds: remainingChildren,
      activeChildId:
        parent.activeChildId && !toDelete.has(parent.activeChildId)
          ? parent.activeChildId
          : remainingChildren[0] ?? null,
    };
  }

  return {
    ...session,
    rootIds: nextRoots,
    activeRootId: nextActiveRoot,
    nodes: nextNodes,
    updatedAt: Date.now(),
  };
}

export function exportSillyTavernJsonl(session: ChatSession, characterName: string, userName: string): string {
  const header = {
    user_name: userName,
    character_name: characterName,
    create_date: new Date(session.createdAt).toISOString(),
    chat_metadata: {
      agy_tavern_session_id: session.id,
    },
  };
  const lines = [JSON.stringify(header)];
  const branch = getActiveBranch(session);

  for (const turn of branch) {
    const siblings = turn.siblingIds.map((id) => session.nodes[id]).filter(Boolean);
    const swipes = siblings.map((s) => s.content);
    const swipeInfo = siblings.map((s) => ({
      send_date: new Date(s.createdAt).toISOString(),
      gen_started: new Date(s.createdAt).toISOString(),
      gen_finished: new Date(s.updatedAt).toISOString(),
      extra: {
        model: s.modelInfo?.model,
        variables: s.variablesSnapshot,
      },
    }));

    lines.push(
      JSON.stringify({
        name: turn.node.name,
        is_user: turn.node.role === 'user',
        is_system: turn.node.role === 'system',
        send_date: new Date(turn.node.createdAt).toISOString(),
        mes: turn.node.content,
        swipes: swipes.length > 1 ? swipes : undefined,
        swipe_id: swipes.length > 1 ? turn.swipeIndex : undefined,
        swipe_info: swipes.length > 1 ? swipeInfo : undefined,
        variables: turn.node.variablesSnapshot,
      }),
    );
  }

  return lines.join('\n') + '\n';
}

export function importSillyTavernJsonl(
  jsonlText: string,
  characterId: string,
  personaId: string,
  fallbackTitle = 'Imported Chat',
): ChatSession {
  const rawLines = jsonlText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (rawLines.length === 0) {
    throw new Error('Empty JSONL file');
  }

  const parsed = rawLines.map((l) => JSON.parse(l) as Record<string, unknown>);
  let startIdx = 0;
  let title = fallbackTitle;
  const first = parsed[0];
  if ('chat_metadata' in first || ('character_name' in first && !('mes' in first))) {
    startIdx = 1;
    if (typeof first.character_name === 'string') {
      title = `${first.character_name} (Imported)`;
    }
  }

  const now = Date.now();
  const nodes: Record<string, ChatNode> = {};
  const rootIds: string[] = [];
  let activeRootId = '';
  let activeParentId: string | null = null;

  for (let i = startIdx; i < parsed.length; i++) {
    const row = parsed[i];
    const isUser = Boolean(row.is_user);
    const isSystem = Boolean(row.is_system);
    const role: MessageRole = isUser ? 'user' : isSystem ? 'system' : 'assistant';
    const name = typeof row.name === 'string' ? row.name : isUser ? 'User' : 'Character';
    const mes = typeof row.mes === 'string' ? row.mes : '';
    const swipes = Array.isArray(row.swipes)
      ? row.swipes.filter((s): s is string => typeof s === 'string')
      : [mes];
    const swipeId =
      typeof row.swipe_id === 'number' && row.swipe_id >= 0 && row.swipe_id < swipes.length
        ? row.swipe_id
        : 0;
    const vars =
      row.variables && typeof row.variables === 'object'
        ? (row.variables as Record<string, string>)
        : {};

    const createdAt =
      typeof row.send_date === 'string' && !Number.isNaN(Date.parse(row.send_date))
        ? Date.parse(row.send_date)
        : now + i;

    const siblingIds: string[] = [];
    for (let sIdx = 0; sIdx < swipes.length; sIdx++) {
      const id = randomUUID();
      nodes[id] = {
        id,
        parentId: activeParentId,
        childrenIds: [],
        activeChildId: null,
        role,
        name,
        content: swipes[sIdx] ?? '',
        variablesSnapshot: { ...vars },
        createdAt,
        updatedAt: createdAt,
      };
      siblingIds.push(id);
    }

    const chosenId = siblingIds[swipeId] || siblingIds[0];
    if (activeParentId === null) {
      rootIds.push(...siblingIds);
      activeRootId = chosenId;
    } else if (nodes[activeParentId]) {
      nodes[activeParentId] = {
        ...nodes[activeParentId],
        childrenIds: [...nodes[activeParentId].childrenIds, ...siblingIds],
        activeChildId: chosenId,
      };
    }
    activeParentId = chosenId;
  }

  return {
    id: randomUUID(),
    characterId,
    personaId,
    title,
    rootIds,
    activeRootId,
    nodes,
    createdAt: now,
    updatedAt: now,
  };
}
