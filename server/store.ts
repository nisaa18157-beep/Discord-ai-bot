import fs from 'node:fs';
import path from 'node:path';
import type {
  CharacterMinecraftRuntime,
  CharacterProfile,
  ChatMessage,
  ChatThread,
  EmotionType,
  MemoryEntry,
  MinecraftWorldEvent,
  ModelDefinition,
  SquadSettings,
  TokenStatus,
} from '../shared/types.ts';
import {
  DEFAULT_CHARACTERS,
  DEFAULT_MEMORIES,
  DEFAULT_MESSAGES,
  DEFAULT_MODELS,
  DEFAULT_SETTINGS,
  DEFAULT_THREADS,
} from './defaults.ts';

interface WorkspaceData {
  characters: CharacterProfile[];
  memories: MemoryEntry[];
  threads: ChatThread[];
  messages: ChatMessage[];
  models: ModelDefinition[];
  settings: SquadSettings;
}

interface SecretsData {
  botTokens: Record<string, string>;
  mcAuthPassword?: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const WORKSPACE_PATH = path.join(DATA_DIR, 'workspace.json');
const SECRETS_PATH = path.join(DATA_DIR, 'secrets.json');

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function atomicWriteJson(filePath: string, data: unknown): void {
  ensureDataDir();
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tempPath, filePath);
}

function readJsonOrDefault<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) {
      return fallback;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch (error) {
    console.error(`[Store] Failed reading ${filePath}, using defaults:`, error);
    return fallback;
  }
}

class PersistentStore {
  private workspace: WorkspaceData;
  private secrets: SecretsData;
  private minecraftEvents: MinecraftWorldEvent[] = [];

  constructor() {
    ensureDataDir();
    const initialWorkspace: WorkspaceData = {
      characters: structuredClone(DEFAULT_CHARACTERS),
      memories: structuredClone(DEFAULT_MEMORIES),
      threads: structuredClone(DEFAULT_THREADS),
      messages: structuredClone(DEFAULT_MESSAGES),
      models: structuredClone(DEFAULT_MODELS),
      settings: structuredClone(DEFAULT_SETTINGS),
    };

    const loaded = readJsonOrDefault<Partial<WorkspaceData>>(WORKSPACE_PATH, {});
    const customModels = Array.isArray(loaded.models)
      ? loaded.models.filter((m) => m.isCustom && !m.id.startsWith('gemini-2.5-'))
      : [];

    this.workspace = {
      characters: Array.isArray(loaded.characters) && loaded.characters.length > 0
        ? loaded.characters
        : initialWorkspace.characters,
      memories: Array.isArray(loaded.memories) ? loaded.memories : initialWorkspace.memories,
      threads: Array.isArray(loaded.threads) && loaded.threads.length > 0
        ? loaded.threads
        : initialWorkspace.threads,
      messages: Array.isArray(loaded.messages) ? loaded.messages : initialWorkspace.messages,
      models: [...structuredClone(DEFAULT_MODELS), ...customModels],
      settings: loaded.settings
        ? { ...initialWorkspace.settings, ...loaded.settings }
        : initialWorkspace.settings,
    };

    const defaultById = new Map(DEFAULT_CHARACTERS.map((c) => [c.id, c]));

    // Reset runtime transient states & migrate deprecated models / voice / Minecraft configs on boot
    this.workspace.characters = this.workspace.characters.map((char) => {
      const def = defaultById.get(char.id);
      const needsModelFix =
        !char.modelConfig?.modelId ||
        char.modelConfig.modelId === 'gemini-2.5-flash' ||
        char.modelConfig.modelId === 'gemini-2.5-flash-lite';

      const baseVoice =
        char.voiceConfig?.geminiVoiceName && char.voiceConfig?.voicePersonaPrompt
          ? char.voiceConfig
          : {
              ...(def?.voiceConfig ?? DEFAULT_CHARACTERS[0].voiceConfig),
              ...char.voiceConfig,
              ttsProvider: char.voiceConfig?.ttsProvider ?? 'edge',
              geminiVoiceName:
                def?.voiceConfig.geminiVoiceName ??
                char.voiceConfig?.geminiVoiceName ??
                'Puck',
              voicePersonaPrompt:
                def?.voiceConfig.voicePersonaPrompt ??
                char.voiceConfig?.voicePersonaPrompt ??
                'Cute retro computer assistant voice',
            };

      const upgradedVoice = baseVoice.retroStyle
        ? baseVoice
        : {
            ...baseVoice,
            retroStyle: def?.voiceConfig.retroStyle ?? 'kinito',
            robotMix: def?.voiceConfig.robotMix ?? 55,
            rate: def?.voiceConfig.rate ?? baseVoice.rate ?? 0,
            pitch: def?.voiceConfig.pitch ?? baseVoice.pitch ?? 0,
          };

      const defaultMc = def?.minecraftConfig ?? {
        enabled: true,
        username: char.name.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 16) || 'SquadBot',
        skinModel: 'classic' as const,
        skinUrl: '',
        skinFilename: null,
        autonomyRole: 'explorer' as const,
        customDiscordMcStatus: `Minecraft · hanging out with the squad`,
      };

      return {
        ...char,
        modelConfig: {
          ...char.modelConfig,
          modelId: needsModelFix ? 'gemini-4-hydrogen' : char.modelConfig.modelId,
        },
        voiceConfig: upgradedVoice,
        minecraftConfig: {
          ...defaultMc,
          ...(char.minecraftConfig ?? {}),
        },
        minecraftRuntime: {
          status: 'offline',
          position: null,
          health: 20,
          food: 20,
          currentAction: 'Idle',
          dimension: 'overworld',
          lastError: null,
        },
        discordBinding: {
          ...char.discordBinding,
          runtimeStatus: 'offline',
          voiceChannelId: null,
          voiceChannelName: null,
          lastError: null,
        },
      };
    });

    const loadedSecrets = readJsonOrDefault<Partial<SecretsData>>(SECRETS_PATH, {});
    this.secrets = {
      botTokens:
        loadedSecrets.botTokens && typeof loadedSecrets.botTokens === 'object'
          ? loadedSecrets.botTokens
          : {},
      mcAuthPassword:
        typeof loadedSecrets.mcAuthPassword === 'string'
          ? loadedSecrets.mcAuthPassword
          : '',
    };

    this.saveWorkspace();
    if (!fs.existsSync(SECRETS_PATH)) {
      this.saveSecrets();
    }
  }

  private saveWorkspace(): void {
    atomicWriteJson(WORKSPACE_PATH, this.workspace);
  }

  private saveSecrets(): void {
    atomicWriteJson(SECRETS_PATH, this.secrets);
  }

  getCharacters(): CharacterProfile[] {
    return this.workspace.characters;
  }

  getCharacter(id: string): CharacterProfile | undefined {
    return this.workspace.characters.find((c) => c.id === id);
  }

  createCharacter(char: CharacterProfile): CharacterProfile {
    this.workspace.characters.push(char);
    const dmThread: ChatThread = {
      id: `dm-${char.id}`,
      kind: 'dm',
      title: char.name,
      description: `Private 1-on-1 chat history with ${char.name}.`,
      participantIds: [char.id],
      lastMessageAt: char.createdAt,
      createdAt: char.createdAt,
    };
    this.workspace.threads.push(dmThread);

    const groupThread = this.workspace.threads.find((t) => t.id === 'group-lounge');
    if (groupThread && !groupThread.participantIds.includes(char.id)) {
      groupThread.participantIds.push(char.id);
    }

    this.saveWorkspace();
    return char;
  }

  updateCharacter(id: string, updater: (prev: CharacterProfile) => CharacterProfile): CharacterProfile | null {
    const idx = this.workspace.characters.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    const updated = updater(this.workspace.characters[idx]);
    updated.updatedAt = new Date().toISOString();
    this.workspace.characters[idx] = updated;

    const dmThread = this.workspace.threads.find((t) => t.id === `dm-${id}`);
    if (dmThread) {
      dmThread.title = updated.name;
    }

    this.saveWorkspace();
    return updated;
  }

  updateCharacterRuntime(
    id: string,
    patch: Partial<CharacterProfile['discordBinding']>
  ): CharacterProfile | null {
    const idx = this.workspace.characters.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    this.workspace.characters[idx] = {
      ...this.workspace.characters[idx],
      discordBinding: {
        ...this.workspace.characters[idx].discordBinding,
        ...patch,
      },
    };
    return this.workspace.characters[idx];
  }

  updateCharacterMinecraftRuntime(
    id: string,
    patch: Partial<CharacterMinecraftRuntime>
  ): CharacterProfile | null {
    const idx = this.workspace.characters.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    this.workspace.characters[idx] = {
      ...this.workspace.characters[idx],
      minecraftRuntime: {
        ...this.workspace.characters[idx].minecraftRuntime,
        ...patch,
      },
    };
    return this.workspace.characters[idx];
  }

  addMinecraftEvent(event: MinecraftWorldEvent): MinecraftWorldEvent {
    this.minecraftEvents.unshift(event);
    if (this.minecraftEvents.length > 80) {
      this.minecraftEvents = this.minecraftEvents.slice(0, 80);
    }
    return event;
  }

  getMinecraftEvents(): MinecraftWorldEvent[] {
    return this.minecraftEvents;
  }

  deleteCharacter(id: string): boolean {
    const char = this.getCharacter(id);
    if (!char || char.isCoreFriend) return false;
    this.workspace.characters = this.workspace.characters.filter((c) => c.id !== id);
    this.workspace.memories = this.workspace.memories.filter((m) => m.characterId !== id);
    this.workspace.threads = this.workspace.threads.filter((t) => t.id !== `dm-${id}`);
    this.workspace.messages = this.workspace.messages.filter(
      (m) => m.threadId !== `dm-${id}` && m.speakerId !== id
    );
    const groupThread = this.workspace.threads.find((t) => t.id === 'group-lounge');
    if (groupThread) {
      groupThread.participantIds = groupThread.participantIds.filter((pid) => pid !== id);
    }
    delete this.secrets.botTokens[id];
    this.saveWorkspace();
    this.saveSecrets();
    return true;
  }

  getMemories(characterId?: string): MemoryEntry[] {
    if (!characterId) return this.workspace.memories;
    return this.workspace.memories.filter((m) => m.characterId === characterId);
  }

  addMemory(entry: MemoryEntry): MemoryEntry {
    this.workspace.memories.unshift(entry);
    this.saveWorkspace();
    return entry;
  }

  updateMemory(
    memoryId: string,
    patch: Partial<Pick<MemoryEntry, 'fact' | 'category' | 'importance' | 'pinned'>>
  ): MemoryEntry | null {
    const idx = this.workspace.memories.findIndex((m) => m.id === memoryId);
    if (idx === -1) return null;
    this.workspace.memories[idx] = {
      ...this.workspace.memories[idx],
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.saveWorkspace();
    return this.workspace.memories[idx];
  }

  deleteMemory(memoryId: string): boolean {
    const before = this.workspace.memories.length;
    this.workspace.memories = this.workspace.memories.filter((m) => m.id !== memoryId);
    if (this.workspace.memories.length !== before) {
      this.saveWorkspace();
      return true;
    }
    return false;
  }

  getThreads(): ChatThread[] {
    return this.workspace.threads;
  }

  getThread(threadId: string): ChatThread | undefined {
    return this.workspace.threads.find((t) => t.id === threadId);
  }

  getMessages(threadId?: string, limit = 120): ChatMessage[] {
    const filtered = threadId
      ? this.workspace.messages.filter((m) => m.threadId === threadId)
      : this.workspace.messages;
    return filtered.slice(-limit);
  }

  addMessage(message: ChatMessage): ChatMessage {
    this.workspace.messages.push(message);
    if (this.workspace.messages.length > 800) {
      this.workspace.messages = this.workspace.messages.slice(-800);
    }
    const thread = this.workspace.threads.find((t) => t.id === message.threadId);
    if (thread) {
      thread.lastMessageAt = message.createdAt;
    }
    this.saveWorkspace();
    return message;
  }

  updateMessage(
    messageId: string,
    content: string,
    extra?: { emotion?: EmotionType; deliveryCue?: string; spokenText?: string }
  ): ChatMessage | null {
    const idx = this.workspace.messages.findIndex((m) => m.id === messageId);
    if (idx === -1) return null;
    this.workspace.messages[idx] = {
      ...this.workspace.messages[idx],
      content,
      ...(extra ? extra : {}),
    };
    this.saveWorkspace();
    return this.workspace.messages[idx];
  }

  deleteMessage(messageId: string): boolean {
    const before = this.workspace.messages.length;
    this.workspace.messages = this.workspace.messages.filter((m) => m.id !== messageId);
    if (this.workspace.messages.length !== before) {
      this.saveWorkspace();
      return true;
    }
    return false;
  }

  clearThreadMessages(threadId: string): void {
    this.workspace.messages = this.workspace.messages.filter((m) => m.threadId !== threadId);
    this.saveWorkspace();
  }

  getModels(): ModelDefinition[] {
    return this.workspace.models;
  }

  addCustomModel(model: ModelDefinition): ModelDefinition {
    const existingIdx = this.workspace.models.findIndex((m) => m.id === model.id);
    if (existingIdx !== -1) {
      this.workspace.models[existingIdx] = model;
    } else {
      this.workspace.models.push(model);
    }
    this.saveWorkspace();
    return model;
  }

  removeCustomModel(modelId: string): boolean {
    const target = this.workspace.models.find((m) => m.id === modelId);
    if (!target || !target.isCustom) return false;
    this.workspace.models = this.workspace.models.filter((m) => m.id !== modelId);
    // Reassign any character using the deleted custom model back to gemini-4-hydrogen
    this.workspace.characters = this.workspace.characters.map((char) =>
      char.modelConfig.modelId === modelId
        ? { ...char, modelConfig: { ...char.modelConfig, modelId: 'gemini-4-hydrogen' } }
        : char
    );
    this.saveWorkspace();
    return true;
  }

  getSettings(): SquadSettings {
    return this.workspace.settings;
  }

  updateSettings(patch: Partial<SquadSettings>): SquadSettings {
    this.workspace.settings = {
      ...this.workspace.settings,
      ...patch,
    };
    this.saveWorkspace();
    return this.workspace.settings;
  }

  setBotToken(characterId: string, token: string): void {
    const trimmed = token.trim();
    if (!trimmed) {
      delete this.secrets.botTokens[characterId];
    } else {
      this.secrets.botTokens[characterId] = trimmed;
    }
    this.saveSecrets();
  }

  getBotToken(characterId: string): string | undefined {
    return this.secrets.botTokens[characterId];
  }

  setMcAuthPassword(password: string): void {
    this.secrets.mcAuthPassword = password.trim();
    this.saveSecrets();
  }

  getMcAuthPassword(): string {
    return this.secrets.mcAuthPassword || '';
  }

  hasMcAuthPassword(): boolean {
    return Boolean(this.secrets.mcAuthPassword && this.secrets.mcAuthPassword.length > 0);
  }

  getTokenStatuses(): Record<string, TokenStatus> {
    const result: Record<string, TokenStatus> = {};
    for (const char of this.workspace.characters) {
      const token = this.secrets.botTokens[char.id];
      result[char.id] = {
        hasToken: Boolean(token && token.length > 10),
        maskedTail: token && token.length > 6 ? `••••${token.slice(-6)}` : '',
      };
    }
    return result;
  }

  exportWorkspace(): WorkspaceData & { exportedAt: string } {
    return {
      ...structuredClone(this.workspace),
      characters: this.workspace.characters.map((c) => ({
        ...c,
        discordBinding: {
          ...c.discordBinding,
          runtimeStatus: 'offline',
          voiceChannelId: null,
          voiceChannelName: null,
          lastError: null,
        },
      })),
      exportedAt: new Date().toISOString(),
    };
  }

  importWorkspace(payload: Partial<WorkspaceData>): void {
    if (Array.isArray(payload.characters) && payload.characters.length > 0) {
      this.workspace.characters = payload.characters.map((c) => ({
        ...c,
        discordBinding: {
          ...c.discordBinding,
          runtimeStatus: 'offline',
          voiceChannelId: null,
          voiceChannelName: null,
          lastError: null,
        },
      }));
    }
    if (Array.isArray(payload.memories)) {
      this.workspace.memories = payload.memories;
    }
    if (Array.isArray(payload.threads) && payload.threads.length > 0) {
      this.workspace.threads = payload.threads;
    }
    if (Array.isArray(payload.messages)) {
      this.workspace.messages = payload.messages;
    }
    if (Array.isArray(payload.models) && payload.models.length > 0) {
      this.workspace.models = payload.models;
    }
    if (payload.settings) {
      this.workspace.settings = { ...DEFAULT_SETTINGS, ...payload.settings };
    }
    this.saveWorkspace();
  }
}

export const store = new PersistentStore();
