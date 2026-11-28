export type PresenceStatus = 'online' | 'idle' | 'dnd';
export type ActivityKind = 'Playing' | 'Listening' | 'Watching' | 'Competing' | 'Custom';
export type ResponseStyle = 'concise' | 'balanced' | 'expressive';
export type RuntimeBotStatus = 'offline' | 'connecting' | 'online' | 'speaking' | 'error';
export type GeminiPrebuiltVoice = 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Zephyr';
export type EmotionType =
  | 'neutral'
  | 'happiness'
  | 'excitement'
  | 'sadness'
  | 'anger'
  | 'fear'
  | 'confusion'
  | 'surprise'
  | 'sarcasm';

export type MemoryCategory =
  | 'user_preference'
  | 'shared_event'
  | 'inside_joke'
  | 'relationship'
  | 'opinion';

export interface CharacterPersonality {
  systemPrompt: string;
  humorStyle: string;
  quirks: string;
  exampleDialogue: string;
  interests: string[];
  autonomousEnabled: boolean;
  chattiness: number; // 1 to 5
}

export interface CharacterMood {
  currentMood: string;
  activityType: ActivityKind;
  activityText: string;
  presenceStatus: PresenceStatus;
}

export interface CharacterModelConfig {
  modelId: string;
  responseStyle: ResponseStyle;
}

export type RetroVoiceStyle = 'kinito' | 'ms-sam' | 'retro-synth' | 'clean';

export interface CharacterVoiceConfig {
  ttsProvider: 'gemini' | 'edge';
  geminiVoiceName: GeminiPrebuiltVoice;
  voicePersonaPrompt: string;
  voiceName: string; // Edge TTS voice tone
  accentLabel: string;
  rate: number; // -30 to +35 (%)
  pitch: number; // -20 to +25 (Hz)
  googleFallbackLang: string;
  retroStyle?: RetroVoiceStyle;
  robotMix?: number; // 0 to 100
}

export interface CharacterDiscordBinding {
  enabled: boolean;
  botUsername: string;
  botUserId: string;
  runtimeStatus: RuntimeBotStatus;
  voiceChannelId: string | null;
  voiceChannelName: string | null;
  lastError: string | null;
}

export type MinecraftAutonomyRole = 'builder' | 'explorer' | 'miner' | 'gatherer';

export interface CharacterMinecraftConfig {
  enabled: boolean;
  username: string;
  skinModel: 'classic' | 'slim';
  skinUrl: string;
  skinFilename: string | null;
  autonomyRole: MinecraftAutonomyRole;
  customDiscordMcStatus: string;
}

export interface CharacterMinecraftRuntime {
  status: 'offline' | 'connecting' | 'online' | 'error';
  position: { x: number; y: number; z: number } | null;
  health: number;
  food: number;
  currentAction: string;
  dimension: string;
  lastError: string | null;
}

export interface MinecraftWorldEvent {
  id: string;
  timestamp: string;
  characterId: string;
  characterName: string;
  kind: 'join' | 'leave' | 'discovery' | 'danger' | 'build' | 'chat' | 'action' | 'error';
  message: string;
}

export interface CharacterProfile {
  id: string;
  name: string;
  tagline: string;
  bio: string;
  avatarColor: string;
  isCoreFriend: boolean;
  personality: CharacterPersonality;
  mood: CharacterMood;
  modelConfig: CharacterModelConfig;
  voiceConfig: CharacterVoiceConfig;
  discordBinding: CharacterDiscordBinding;
  minecraftConfig: CharacterMinecraftConfig;
  minecraftRuntime: CharacterMinecraftRuntime;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryEntry {
  id: string;
  characterId: string;
  fact: string;
  category: MemoryCategory;
  importance: number; // 1-5
  source: 'auto' | 'manual';
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ChatThread {
  id: string;
  kind: 'group' | 'dm';
  title: string;
  description: string;
  participantIds: string[];
  lastMessageAt: string;
  createdAt: string;
}

export interface ChatMessage {
  id: string;
  threadId: string;
  speakerId: string; // 'user' or characterId
  speakerName: string;
  speakerType: 'user' | 'character' | 'system';
  source: 'dashboard' | 'discord' | 'autonomous';
  content: string;
  emotion?: EmotionType;
  deliveryCue?: string;
  spokenText?: string;
  moodAtTime?: string;
  spokenInVoice?: boolean;
  createdAt: string;
}

export interface ModelDefinition {
  id: string;
  label: string;
  provider: 'gemini';
  tier: 'free-friendly' | 'standard' | 'custom';
  rpmLimit: number;
  rpdLimit: number;
  description: string;
  isCustom?: boolean;
}

export interface SquadSettings {
  ownerDiscordId: string;
  primaryGuildId: string;
  primaryTextChannelId: string;
  primaryVoiceChannelId: string;
  squadAutoStart: boolean;
  autoJoinVoice: boolean;
  speakDiscordTextReplies: boolean;
  listenInVoice: boolean;
  voiceListenerCharacterId: string;
  autonomousEnabled: boolean;
  autonomousIntervalMinutes: number;
  maxAiToAiTurns: number;
  minReplyCooldownSec: number;
  mcServerHost: string;
  mcServerPort: number;
  mcBedrockPort: number;
  mcVersion: string;
  mcPlayerGamertag: string;
  mcAutoApplySkins: boolean;
  mcAutonomousAi: boolean;
  mcSyncDiscordStatus: boolean;
  mcOnlyWhenOwnerOnline: boolean;
  mcAutoJoinWithOwner: boolean;
}

export interface QuotaEvent {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  message: string;
  modelId?: string;
  characterId?: string;
}

export interface QuotaTelemetry {
  geminiKeyConfigured: boolean;
  rpmUsed: number;
  rpmLimit: number;
  rpdUsed: number;
  rpdLimit: number;
  activeBackoffUntil: string | null;
  backoffReason: string | null;
  queueDepth: number;
  last429At: string | null;
  lastError: string | null;
  recentEvents: QuotaEvent[];
}

export interface TokenStatus {
  hasToken: boolean;
  maskedTail: string;
}

export interface TTSVoiceOption {
  voiceName: string;
  label: string;
  accentLabel: string;
  genderLabel: string;
  googleLang: string;
}

export interface VoiceQueueState {
  currentlySpeakingCharacterId: string | null;
  currentlySpeakingName: string | null;
  currentlySpeakingEmotion?: EmotionType | null;
  listeningBotName?: string | null;
  isListening?: boolean;
  pendingCount: number;
  lastSpokenAt: string | null;
}

export interface PublicAppState {
  characters: CharacterProfile[];
  memories: MemoryEntry[];
  threads: ChatThread[];
  messages: ChatMessage[];
  models: ModelDefinition[];
  settings: SquadSettings;
  tokenStatus: Record<string, TokenStatus>;
  hasMcAuthPassword: boolean;
  quota: QuotaTelemetry;
  voiceQueue: VoiceQueueState;
  squadActive: boolean;
  minecraftActive: boolean;
  mcWatchStatus: 'off' | 'waiting' | 'active';
  minecraftEvents: MinecraftWorldEvent[];
  ttsVoices: TTSVoiceOption[];
}
