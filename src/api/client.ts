import type {
  CharacterProfile,
  CharacterVoiceConfig,
  EmotionType,
  MemoryCategory,
  ModelDefinition,
  PublicAppState,
  SquadSettings,
} from '../../shared/types';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getState: () => requestJson<PublicAppState>('/api/state'),

  createCharacter: (payload: Partial<CharacterProfile>) =>
    requestJson<CharacterProfile>('/api/characters', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateCharacter: (id: string, patch: Partial<CharacterProfile>) =>
    requestJson<CharacterProfile>(`/api/characters/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteCharacter: (id: string) =>
    requestJson<{ deleted: boolean }>(`/api/characters/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  addMemory: (
    characterId: string,
    payload: { fact: string; category: MemoryCategory; importance: number; pinned: boolean }
  ) =>
    requestJson(`/api/characters/${encodeURIComponent(characterId)}/memories`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateMemory: (
    memoryId: string,
    patch: { fact?: string; category?: MemoryCategory; importance?: number; pinned?: boolean }
  ) =>
    requestJson(`/api/memories/${encodeURIComponent(memoryId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteMemory: (memoryId: string) =>
    requestJson(`/api/memories/${encodeURIComponent(memoryId)}`, {
      method: 'DELETE',
    }),

  extractMemories: (characterId: string, threadId: string) =>
    requestJson<{ added: number }>(
      `/api/characters/${encodeURIComponent(characterId)}/memories/extract`,
      {
        method: 'POST',
        body: JSON.stringify({ threadId }),
      }
    ),

  sendChat: (payload: {
    threadId: string;
    content: string;
    targetCharacterId?: string;
    alsoSendToDiscord?: boolean;
  }) =>
    requestJson<{ userMessage: unknown; replies: unknown[]; errors: string[] }>('/api/chat/send', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  triggerCharacterReply: (payload: {
    threadId: string;
    characterId?: string;
    directive?: string;
    alsoSendToDiscord?: boolean;
  }) =>
    requestJson('/api/chat/trigger', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  regenerateMessage: (messageId: string) =>
    requestJson('/api/chat/regenerate', {
      method: 'POST',
      body: JSON.stringify({ messageId }),
    }),

  deleteMessage: (messageId: string) =>
    requestJson(`/api/messages/${encodeURIComponent(messageId)}`, {
      method: 'DELETE',
    }),

  clearThread: (threadId: string) =>
    requestJson(`/api/threads/${encodeURIComponent(threadId)}/clear`, {
      method: 'POST',
    }),

  startSquad: () =>
    requestJson<{
      started: string[];
      errors: Array<{ characterId: string; name: string; error: string }>;
    }>('/api/squad/start', { method: 'POST' }),

  stopSquad: () => requestJson('/api/squad/stop', { method: 'POST' }),

  startBot: (characterId: string) =>
    requestJson(`/api/bots/${encodeURIComponent(characterId)}/start`, { method: 'POST' }),

  stopBot: (characterId: string) =>
    requestJson(`/api/bots/${encodeURIComponent(characterId)}/stop`, { method: 'POST' }),

  syncSquadCommands: () =>
    requestJson<{
      synced: Array<{ characterId: string; name: string; guildsSynced: number }>;
      errors: Array<{ characterId: string; name: string; error: string }>;
    }>('/api/squad/sync-commands', { method: 'POST' }),

  syncBotCommands: (characterId: string) =>
    requestJson<{
      characterName: string;
      guildsSynced: number;
      globalCleared: boolean;
    }>(`/api/bots/${encodeURIComponent(characterId)}/sync-commands`, { method: 'POST' }),

  saveCredentials: (payload: {
    tokens?: Record<string, string>;
    ownerDiscordId?: string;
    primaryGuildId?: string;
    primaryTextChannelId?: string;
    primaryVoiceChannelId?: string;
  }) =>
    requestJson('/api/settings/credentials', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  joinSquadVoice: () =>
    requestJson<{ joined: boolean; channelName?: string; reason?: string }>(
      '/api/squad/join-voice',
      { method: 'POST' }
    ),

  clearBotToken: (characterId: string) =>
    requestJson(`/api/settings/tokens/${encodeURIComponent(characterId)}`, {
      method: 'DELETE',
    }),

  updateSettings: (patch: Partial<SquadSettings>) =>
    requestJson<SquadSettings>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  addCustomModel: (model: Partial<ModelDefinition>) =>
    requestJson<ModelDefinition>('/api/models', {
      method: 'POST',
      body: JSON.stringify(model),
    }),

  deleteCustomModel: (modelId: string) =>
    requestJson(`/api/models/${encodeURIComponent(modelId)}`, {
      method: 'DELETE',
    }),

  fetchTtsPreviewBlob: async (
    characterId: string,
    text?: string,
    options?: {
      emotion?: EmotionType;
      deliveryCue?: string;
      voiceConfig?: Partial<CharacterVoiceConfig>;
    }
  ): Promise<{ blob: Blob; engineUsed: string }> => {
    const res = await fetch('/api/tts/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        characterId,
        text,
        emotion: options?.emotion,
        deliveryCue: options?.deliveryCue,
        voiceConfig: options?.voiceConfig,
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error((err as { error?: string }).error || 'TTS preview failed');
    }
    const engineUsed = res.headers.get('X-TTS-Engine') || 'unknown';
    return { blob: await res.blob(), engineUsed };
  },

  speakInDiscordVoice: (
    characterId: string,
    text: string,
    options?: { emotion?: EmotionType; deliveryCue?: string }
  ) =>
    requestJson('/api/tts/speak-discord', {
      method: 'POST',
      body: JSON.stringify({
        characterId,
        text,
        emotion: options?.emotion,
        deliveryCue: options?.deliveryCue,
      }),
    }),

  setSquadTtsMode: (provider: 'edge' | 'gemini') =>
    requestJson<{ provider: 'edge' | 'gemini'; updatedCount: number }>('/api/squad/tts-mode', {
      method: 'POST',
      body: JSON.stringify({ provider }),
    }),

  uploadCharacterSkin: (
    characterId: string,
    payload: { base64Png: string; skinModel: 'classic' | 'slim' }
  ) =>
    requestJson<{
      filename: string;
      width: number;
      height: number;
      skinUrl: string;
      signedViaMineSkin: boolean;
      warning: string | null;
      appliedInGame: boolean;
    }>(`/api/characters/${encodeURIComponent(characterId)}/skin`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  saveMinecraftSettings: (payload: {
    mcServerHost?: string;
    mcServerPort?: number;
    mcBedrockPort?: number;
    mcVersion?: string;
    mcPlayerGamertag?: string;
    mcAutoApplySkins?: boolean;
    mcAutonomousAi?: boolean;
    mcSyncDiscordStatus?: boolean;
    mcOnlyWhenOwnerOnline?: boolean;
    mcAutoJoinWithOwner?: boolean;
    mcAuthPassword?: string;
    clearMcAuthPassword?: boolean;
  }) =>
    requestJson<{ settings: SquadSettings; hasMcAuthPassword: boolean }>(
      '/api/minecraft/settings',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  startMinecraft: () =>
    requestJson<{
      started: string[];
      errors: Array<{ characterId: string; name: string; error: string }>;
    }>('/api/minecraft/start', { method: 'POST' }),

  stopMinecraft: () => requestJson('/api/minecraft/stop', { method: 'POST' }),

  startMinecraftBot: (characterId: string) =>
    requestJson(`/api/minecraft/bots/${encodeURIComponent(characterId)}/start`, {
      method: 'POST',
    }),

  stopMinecraftBot: (characterId: string) =>
    requestJson(`/api/minecraft/bots/${encodeURIComponent(characterId)}/stop`, {
      method: 'POST',
    }),

  applyMinecraftSkin: (characterId: string) =>
    requestJson<{ applied: boolean; message: string }>(
      `/api/minecraft/bots/${encodeURIComponent(characterId)}/apply-skin`,
      { method: 'POST' }
    ),

  orderMinecraftSquad: (
    order: 'follow' | 'explore' | 'gather' | 'mine' | 'shelter' | 'stay' | 'auto',
    characterId?: string
  ) =>
    requestJson<{ appliedTo: string[] }>('/api/minecraft/order', {
      method: 'POST',
      body: JSON.stringify({ order, characterId }),
    }),

  importWorkspace: (payload: unknown) =>
    requestJson('/api/workspace/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
