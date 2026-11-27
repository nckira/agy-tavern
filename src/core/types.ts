export type MessageRole = 'system' | 'user' | 'assistant';

export type LorePlacement =
  | 'before_char'
  | 'after_char'
  | 'before_an'
  | 'after_an'
  | 'at_depth';

export type SelectiveLogic = 'AND_ANY' | 'AND_ALL' | 'NOT_ANY' | 'NOT_ALL';

export interface LorebookEntry {
  id: string;
  uid: number;
  title: string;
  keys: string[];
  secondaryKeys: string[];
  selective: boolean;
  selectiveLogic: SelectiveLogic;
  content: string;
  enabled: boolean;
  constant: boolean;
  caseSensitive?: boolean;
  matchWholeWords?: boolean;
  position: LorePlacement;
  depth: number;
  role: MessageRole;
  order: number;
  probability: number;
  useProbability: boolean;
  excludeRecursion: boolean;
  preventRecursion: boolean;
  delayUntilRecursion: number;
  sticky: number;
  cooldown: number;
  delay: number;
  group: string;
  groupWeight: number;
}

export interface Lorebook {
  id: string;
  name: string;
  description?: string;
  scanDepth: number;
  budgetCap: number;
  maxRecursionSteps: number;
  caseSensitive: boolean;
  matchWholeWords: boolean;
  entries: LorebookEntry[];
  updatedAt: number;
}

export type RegexPlacement = 'user_input' | 'ai_output' | 'world_info';

export interface RegexScript {
  id: string;
  scriptName: string;
  findRegex: string;
  replaceString: string;
  trimStrings: string[];
  placement: RegexPlacement[];
  disabled: boolean;
  markdownOnly: boolean; // display_only
  promptOnly: boolean; // context_only
  runOnEdit: boolean;
  substituteRegex?: 0 | 1 | 2;
  minDepth: number | null;
  maxDepth: number | null;
}

export interface CharacterDepthPrompt {
  prompt: string;
  depth: number;
  role: MessageRole;
}

export interface CharacterCard {
  id: string;
  name: string;
  avatarFile?: string;
  description: string;
  personality: string;
  scenario: string;
  firstMes: string;
  alternateGreetings: string[];
  mesExample: string;
  creatorNotes: string;
  systemPrompt: string;
  postHistoryInstructions: string;
  tags: string[];
  creator: string;
  characterVersion: string;
  specVersion: 'v2' | 'v3';
  characterBook?: Lorebook;
  boundLorebookIds: string[];
  boundPersonaId?: string;
  depthPrompt: CharacterDepthPrompt;
  regexScripts: RegexScript[];
  initVariables?: Record<string, unknown>;
  extensions?: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export type PersonaPosition = 'before_char' | 'after_char' | 'at_depth';

export interface UserPersona {
  id: string;
  name: string;
  avatarFile?: string;
  description: string;
  position: PersonaPosition;
  depth: number;
  role: MessageRole;
  updatedAt: number;
}

export type PromptBlockKind =
  | 'main'
  | 'world_info_before'
  | 'persona'
  | 'char_description'
  | 'char_personality'
  | 'scenario'
  | 'world_info_after'
  | 'examples'
  | 'chat_history'
  | 'post_history_instructions'
  | 'assistant_prefill'
  | 'custom';

export interface PromptBlock {
  id: string;
  name: string;
  kind: PromptBlockKind;
  role: MessageRole;
  enabled: boolean;
  content: string;
  injectionPosition?: 0 | 1;
  injectionDepth?: number;
  injectionOrder?: number;
}

export interface AuthorNoteConfig {
  enabled: boolean;
  content: string;
  depth: number;
  role: MessageRole;
  interval: number;
}

export interface GenerationParams {
  maxContextTokens: number;
  maxResponseTokens: number;
  temperature: number;
  topP: number;
  minP: number;
  frequencyPenalty: number;
  presencePenalty: number;
  stream: boolean;
  stopStrings: string[];
}

export interface CatGodOracleState {
  mode: 'theater' | 'chat';
  autoReturn: boolean;
  deepThink: boolean;
  noteText: string;
  noteAutoClear: boolean;
}

export interface PromptPreset {
  id: string;
  name: string;
  blocks: PromptBlock[];
  authorNote: AuthorNoteConfig;
  params: GenerationParams;
  regexScripts?: RegexScript[];
  spreset?: {
    enabled: boolean;
    toolCalling: boolean;
  };
  updatedAt: number;
}

export interface LoreTimedState {
  // key = `${lorebookId}:${entryId}`
  stickyUntilTurn: Record<string, number>;
  cooldownUntilTurn: Record<string, number>;
}

export interface ChatNode {
  id: string;
  parentId: string | null;
  childrenIds: string[];
  activeChildId: string | null;
  role: MessageRole;
  name: string;
  content: string;
  reasoning?: string;
  memorySummary?: string;
  variablesSnapshot: Record<string, string>;
  structuredVariables?: Record<string, unknown>;
  loreTimedState?: LoreTimedState;
  modelInfo?: {
    profileName?: string;
    model?: string;
    tokenCount?: number;
  };
  createdAt: number;
  updatedAt: number;
}

export interface AgyBridgePendingTurn {
  turnToken: string;
  userNodeId: string;
  bridgeMode?: 'director-hook' | 'reuse' | 'new';
  preferredConversationId?: string;
  triggeredLoreIds: string[];
  isIncremental: boolean;
  createdAt: number;
}

export interface AgyBridgeSyncState {
  hostConversationId: string;
  syncedLeafNodeId: string;
  syncedLoreIds: string[];
  pendingTurn?: AgyBridgePendingTurn;
}

export interface ChatSession {
  id: string;
  characterId: string;
  personaId: string;
  title: string;
  rootIds: string[];
  activeRootId: string;
  nodes: Record<string, ChatNode>;
  authorNoteOverride?: Partial<AuthorNoteConfig>;
  agyBridgeState?: AgyBridgeSyncState;
  createdAt: number;
  updatedAt: number;
}

export interface TimelineTurn {
  node: ChatNode;
  swipeIndex: number; // 0-based
  swipeTotal: number;
  siblingIds: string[];
}

export type LLMDriverKind =
  | 'openai-compatible'
  | 'gemini-api'
  | 'anthropic'
  | 'agy-host-bridge'
  | 'agy-python-sdk';

export type AgyDirectorDelivery = 'stream' | 'tool';

export const BUILTIN_CONNECTION_IDS = [
  'conn-openai-default',
  'conn-deepseek',
  'conn-ollama',
  'conn-gemini',
  'conn-anthropic',
  'conn-agy-host',
] as const;

export function isBuiltinConnectionId(id: string): boolean {
  return (BUILTIN_CONNECTION_IDS as readonly string[]).includes(id);
}

export interface ConnectionProfile {
  id: string;
  name: string;
  driver: LLMDriverKind;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyMasked?: string;
  agyBridgeMode?: 'director-hook' | 'reuse' | 'new';
  agyDirectorDelivery?: AgyDirectorDelivery;
  customHeaders?: Record<string, string>;
  updatedAt: number;
}

export interface ActivationTrace {
  lorebookId: string;
  lorebookName: string;
  entryId: string;
  entryTitle: string;
  matchedKey: string;
  recursionStep: number;
  tokens: number;
  position: LorePlacement;
  depth: number;
  role: MessageRole;
}

export interface TokenBreakdownItem {
  label: string;
  kind: string;
  tokens: number;
}

export interface AssembledMessage {
  role: MessageRole;
  content: string;
  source?: string;
}

export interface PromptPreviewResult {
  messages: AssembledMessage[];
  totalTokens: number;
  maxContextTokens: number;
  maxResponseTokens: number;
  historyIncludedCount: number;
  historyTotalCount: number;
  tokenBreakdown: TokenBreakdownItem[];
  triggeredLore: ActivationTrace[];
  mutatedVariables: Record<string, string>;
  mutatedGlobalVariables: Record<string, string>;
  mutatedStructuredVariables?: Record<string, unknown>;
  updatedLoreTimedState: LoreTimedState;
  finalPrefill: string;
}

export interface MemoryPluginConfig {
  enabled: boolean;
  recentFullFloors: number;
  autoInjectPrompt: boolean;
  summaryPrompt: string;
}

export interface AppSettings {
  activeCardId: string;
  activePersonaId: string;
  activePresetId: string;
  activeConnectionId: string;
  activeChatIdByCard: Record<string, string>;
  globalVariables: Record<string, string>;
  globalLorebookIds: string[];
  themeOverride?: 'auto' | 'dark' | 'light';
  catgodOracle?: CatGodOracleState;
  stageConfig?: Record<string, unknown>;
  memoryPlugin?: MemoryPluginConfig;
}

export interface RuntimeCapabilities {
  loopbackApiBase: string;
  agyPythonSdkAvailable: boolean;
  agyPythonSdkReason?: string;
  surfaceMode: 'mcp-app' | 'standalone';
  dataDir: string;
}
