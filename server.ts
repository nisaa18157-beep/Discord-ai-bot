import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import type {
  CharacterProfile,
  EmotionType,
  MemoryCategory,
  ModelDefinition,
  PublicAppState,
} from './shared/types.ts';
import { conversationEngine } from './server/conversationEngine.ts';
import { GEMINI_VOICE_OPTIONS, TTS_VOICE_OPTIONS } from './server/defaults.ts';
import { discordSquadManager } from './server/discordSquadManager.ts';
import { eventBus } from './server/eventBus.ts';
import { geminiRateManager } from './server/geminiRateManager.ts';
import {
  minecraftSquadManager,
  validateMinecraftServerAddress,
  type MinecraftOrder,
} from './server/minecraftSquadManager.ts';
import { resolveSafeSkinPath, saveCharacterSkinPng } from './server/skinManager.ts';
import { store } from './server/store.ts';
import { synthesizeSpeechBuffer, voiceTurnQueue } from './server/ttsService.ts';

function getPublicState(): PublicAppState {
  return {
    characters: store.getCharacters(),
    memories: store.getMemories(),
    threads: store.getThreads(),
    messages: store.getMessages(undefined, 250),
    models: store.getModels(),
    settings: store.getSettings(),
    tokenStatus: store.getTokenStatuses(),
    hasMcAuthPassword: store.hasMcAuthPassword(),
    quota: geminiRateManager.getTelemetry(),
    voiceQueue: voiceTurnQueue.getState(),
    squadActive: discordSquadManager.isSquadActive(),
    minecraftActive: minecraftSquadManager.isSquadActive(),
    mcWatchStatus: minecraftSquadManager.getWatchStatus(),
    minecraftEvents: store.getMinecraftEvents(),
    ttsVoices: TTS_VOICE_OPTIONS,
  };
}

function broadcastFullState(): void {
  eventBus.emit({ type: 'state_sync', payload: getPublicState() });
}

minecraftSquadManager.registerStateSync(() => broadcastFullState());

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, squadActive: discordSquadManager.isSquadActive() });
  });

  // Full initial state
  app.get('/api/state', (_req, res) => {
    res.json(getPublicState());
  });

  // SSE stream for real-time updates
  app.get('/api/events', (_req, res) => {
    eventBus.addClient(res);
  });

  // Create new custom AI character
  app.post('/api/characters', (req, res) => {
    const body = req.body as Partial<CharacterProfile>;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 40) {
      res.status(400).json({ error: 'Character name is required (max 40 characters).' });
      return;
    }

    const slug =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'friend';
    const id = `${slug}-${Date.now().toString(36).slice(-4)}`;
    const now = new Date().toISOString();

    const voiceChoice =
      TTS_VOICE_OPTIONS.find((v) => v.voiceName === body.voiceConfig?.voiceName) ??
      TTS_VOICE_OPTIONS[0];
    const geminiChoice =
      GEMINI_VOICE_OPTIONS.find((v) => v.voiceName === body.voiceConfig?.geminiVoiceName) ??
      GEMINI_VOICE_OPTIONS[0];

    const created: CharacterProfile = {
      id,
      name,
      tagline: (body.tagline || 'Custom AI friend').trim().slice(0, 100),
      bio: (body.bio || `${name} is a custom character in SquadLounge.`).trim().slice(0, 500),
      avatarColor: body.avatarColor || '#8B5CF6',
      isCoreFriend: false,
      personality: {
        systemPrompt:
          body.personality?.systemPrompt?.trim() ||
          `You are ${name}, a natural, expressive friend hanging out in a Discord lounge.`,
        humorStyle: body.personality?.humorStyle?.trim() || 'Witty & conversational',
        quirks: body.personality?.quirks?.trim() || 'Natural casual texting style',
        exampleDialogue:
          body.personality?.exampleDialogue?.trim() || `hey, what did I just walk into?`,
        interests: Array.isArray(body.personality?.interests)
          ? body.personality.interests.map(String).slice(0, 10)
          : ['music', 'late-night chats'],
        autonomousEnabled: body.personality?.autonomousEnabled ?? true,
        chattiness: Math.min(5, Math.max(1, Number(body.personality?.chattiness) || 3)),
      },
      mood: {
        currentMood: body.mood?.currentMood?.trim() || 'Curious & ready',
        activityType: body.mood?.activityType || 'Playing',
        activityText: body.mood?.activityText?.trim() || 'hanging out in lounge',
        presenceStatus: body.mood?.presenceStatus || 'online',
      },
      modelConfig: {
        modelId: body.modelConfig?.modelId || 'gemini-4-hydrogen',
        responseStyle: body.modelConfig?.responseStyle || 'balanced',
      },
      voiceConfig: {
        ttsProvider: body.voiceConfig?.ttsProvider || 'gemini',
        geminiVoiceName: geminiChoice.voiceName,
        voicePersonaPrompt:
          body.voiceConfig?.voicePersonaPrompt?.trim() || geminiChoice.profile,
        voiceName: voiceChoice.voiceName,
        accentLabel: `Gemini ${geminiChoice.voiceName} · ${geminiChoice.profile}`,
        rate: Number(body.voiceConfig?.rate) || 0,
        pitch: Number(body.voiceConfig?.pitch) || 0,
        googleFallbackLang: voiceChoice.googleLang,
      },
      discordBinding: {
        enabled: Boolean(body.discordBinding?.enabled),
        botUsername: name,
        botUserId: '',
        runtimeStatus: 'offline',
        voiceChannelId: null,
        voiceChannelName: null,
        lastError: null,
      },
      minecraftConfig: {
        enabled: true,
        username: name.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 16) || 'FriendBot',
        skinModel: 'classic',
        skinUrl: '',
        skinFilename: null,
        autonomyRole: 'explorer',
        customDiscordMcStatus: 'Exploring Bedrock with friends',
      },
      minecraftRuntime: {
        status: 'offline',
        position: null,
        health: 20,
        food: 20,
        currentAction: 'Offline',
        dimension: 'overworld',
        lastError: null,
      },
      createdAt: now,
      updatedAt: now,
    };

    store.createCharacter(created);
    broadcastFullState();
    res.status(201).json(created);
  });

  // Update character profile / personality / mood / model / voice / minecraft
  app.patch('/api/characters/:id', (req, res) => {
    const { id } = req.params;
    const patch = req.body as Partial<CharacterProfile>;

    const updated = store.updateCharacter(id, (prev) => {
      const nextMcConfig = patch.minecraftConfig
        ? {
            ...prev.minecraftConfig,
            ...patch.minecraftConfig,
            username:
              typeof patch.minecraftConfig.username === 'string' &&
              patch.minecraftConfig.username.trim()
                ? patch.minecraftConfig.username.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 16) ||
                  prev.minecraftConfig.username
                : prev.minecraftConfig.username,
          }
        : prev.minecraftConfig;

      return {
        ...prev,
        name: typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim() : prev.name,
        tagline: typeof patch.tagline === 'string' ? patch.tagline : prev.tagline,
        bio: typeof patch.bio === 'string' ? patch.bio : prev.bio,
        avatarColor: typeof patch.avatarColor === 'string' ? patch.avatarColor : prev.avatarColor,
        personality: patch.personality
          ? { ...prev.personality, ...patch.personality }
          : prev.personality,
        mood: patch.mood ? { ...prev.mood, ...patch.mood } : prev.mood,
        modelConfig: patch.modelConfig
          ? { ...prev.modelConfig, ...patch.modelConfig }
          : prev.modelConfig,
        voiceConfig: patch.voiceConfig
          ? { ...prev.voiceConfig, ...patch.voiceConfig }
          : prev.voiceConfig,
        discordBinding: patch.discordBinding
          ? {
              ...prev.discordBinding,
              enabled:
                typeof patch.discordBinding.enabled === 'boolean'
                  ? patch.discordBinding.enabled
                  : prev.discordBinding.enabled,
            }
          : prev.discordBinding,
        minecraftConfig: nextMcConfig,
      };
    });

    if (!updated) {
      res.status(404).json({ error: 'Character not found.' });
      return;
    }

    discordSquadManager.updatePresence(id);
    broadcastFullState();
    res.json(updated);
  });

  // Upload custom Minecraft 64x64 PNG skin for a character
  app.post('/api/characters/:id/skin', async (req, res) => {
    const { id } = req.params;
    const char = store.getCharacter(id);
    if (!char) {
      res.status(404).json({ error: 'Character not found.' });
      return;
    }

    const { base64Png, skinModel } = req.body as {
      base64Png?: string;
      skinModel?: 'classic' | 'slim';
    };
    if (!base64Png || typeof base64Png !== 'string') {
      res.status(400).json({ error: 'Please select a PNG skin file.' });
      return;
    }

    const normalizedModel = skinModel === 'slim' ? 'slim' : 'classic';
    const rawHost = req.get('host');
    const appBaseUrl =
      process.env.APP_URL && !process.env.APP_URL.includes('MY_APP_URL')
        ? process.env.APP_URL
        : rawHost
          ? `${req.protocol}://${rawHost}`
          : undefined;

    try {
      const saved = await saveCharacterSkinPng({
        characterId: id,
        base64Png,
        skinModel: normalizedModel,
        appBaseUrl,
      });

      store.updateCharacter(id, (prev) => ({
        ...prev,
        minecraftConfig: {
          ...prev.minecraftConfig,
          skinModel: normalizedModel,
          skinUrl: saved.skinUrl,
          skinFilename: saved.filename,
        },
      }));

      let appliedInGame = false;
      if (minecraftSquadManager.isBotOnline(id)) {
        const resApply = await minecraftSquadManager.applySkinInGame(id);
        appliedInGame = resApply.applied;
      }

      broadcastFullState();
      res.json({
        ...saved,
        appliedInGame,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Safe local PNG skin serving (path-confined to data/skins/)
  app.get('/api/skins/:filename', (req, res) => {
    const filePath = resolveSafeSkinPath(req.params.filename);
    if (!filePath) {
      res.status(404).json({ error: 'Skin file not found.' });
      return;
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.sendFile(filePath);
  });

  // Delete custom character
  app.delete('/api/characters/:id', async (req, res) => {
    const { id } = req.params;
    await discordSquadManager.stopBot(id);
    const ok = store.deleteCharacter(id);
    if (!ok) {
      res.status(400).json({ error: 'Cannot delete core characters or character not found.' });
      return;
    }
    broadcastFullState();
    res.json({ deleted: true });
  });

  // Memory CRUD
  app.post('/api/characters/:id/memories', (req, res) => {
    const { id } = req.params;
    const char = store.getCharacter(id);
    if (!char) {
      res.status(404).json({ error: 'Character not found.' });
      return;
    }
    const { fact, category, importance, pinned } = req.body as {
      fact?: string;
      category?: MemoryCategory;
      importance?: number;
      pinned?: boolean;
    };
    if (!fact || !fact.trim()) {
      res.status(400).json({ error: 'Memory fact is required.' });
      return;
    }
    const now = new Date().toISOString();
    const created = store.addMemory({
      id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      characterId: id,
      fact: fact.trim(),
      category: category || 'shared_event',
      importance: Math.min(5, Math.max(1, Number(importance) || 3)),
      source: 'manual',
      pinned: Boolean(pinned),
      createdAt: now,
      updatedAt: now,
    });
    broadcastFullState();
    res.status(201).json(created);
  });

  app.patch('/api/memories/:memoryId', (req, res) => {
    const updated = store.updateMemory(req.params.memoryId, req.body);
    if (!updated) {
      res.status(404).json({ error: 'Memory not found.' });
      return;
    }
    broadcastFullState();
    res.json(updated);
  });

  app.delete('/api/memories/:memoryId', (req, res) => {
    const ok = store.deleteMemory(req.params.memoryId);
    if (!ok) {
      res.status(404).json({ error: 'Memory not found.' });
      return;
    }
    broadcastFullState();
    res.json({ deleted: true });
  });

  app.post('/api/characters/:id/memories/extract', async (req, res) => {
    try {
      const threadId = typeof req.body?.threadId === 'string' ? req.body.threadId : 'group-lounge';
      const added = await conversationEngine.extractMemoriesForCharacter(req.params.id, threadId);
      broadcastFullState();
      res.json({ added });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Chat send / trigger / regenerate / delete / clear
  app.post('/api/chat/send', async (req, res) => {
    const { threadId, content, targetCharacterId, alsoSendToDiscord } = req.body as {
      threadId?: string;
      content?: string;
      targetCharacterId?: string;
      alsoSendToDiscord?: boolean;
    };

    if (!threadId || !content?.trim()) {
      res.status(400).json({ error: 'threadId and non-empty content are required.' });
      return;
    }

    try {
      const result = await conversationEngine.handleDashboardMessage({
        threadId,
        content,
        targetCharacterId,
        alsoSendToDiscord: Boolean(alsoSendToDiscord),
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/chat/trigger', async (req, res) => {
    const { threadId, characterId, directive, alsoSendToDiscord } = req.body as {
      threadId?: string;
      characterId?: string;
      directive?: string;
      alsoSendToDiscord?: boolean;
    };
    const resolvedThread = threadId || 'group-lounge';
    const thread = store.getThread(resolvedThread);
    if (!thread) {
      res.status(404).json({ error: 'Thread not found.' });
      return;
    }

    const pool = store
      .getCharacters()
      .filter((c) => thread.participantIds.includes(c.id));
    const chosen = characterId
      ? pool.find((c) => c.id === characterId)
      : pool[Math.floor(Math.random() * pool.length)];

    if (!chosen) {
      res.status(404).json({ error: 'No eligible character found.' });
      return;
    }

    try {
      const msg = await conversationEngine.generateReply({
        threadId: resolvedThread,
        characterId: chosen.id,
        source: 'autonomous',
        priority: 'high',
        extraDirective:
          directive ||
          'Chime in naturally on the recent conversation or react to what another friend said.',
      });

      const settings = store.getSettings();
      if (
        msg &&
        alsoSendToDiscord &&
        resolvedThread === 'group-lounge' &&
        discordSquadManager.isSquadActive() &&
        settings.primaryTextChannelId
      ) {
        await discordSquadManager.sendChannelMessage(
          chosen.id,
          settings.primaryTextChannelId,
          msg.content
        );
        if (settings.speakDiscordTextReplies) {
          discordSquadManager.enqueueVoiceSpeech(chosen.id, msg.spokenText || msg.content, {
            emotion: msg.emotion,
            deliveryCue: msg.deliveryCue,
          });
        }
      }

      res.json({ message: msg });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/chat/regenerate', async (req, res) => {
    const { messageId } = req.body as { messageId?: string };
    const existing = store.getMessages().find((m) => m.id === messageId);
    if (!existing || existing.speakerType !== 'character') {
      res.status(404).json({ error: 'Character message not found.' });
      return;
    }

    try {
      const updated = await conversationEngine.generateReply({
        threadId: existing.threadId,
        characterId: existing.speakerId,
        source: existing.source,
        priority: 'high',
        extraDirective: 'Give a fresh alternative take on the conversation without repeating your previous wording.',
        replaceMessageId: existing.id,
      });
      res.json({ message: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/messages/:messageId', (req, res) => {
    const ok = store.deleteMessage(req.params.messageId);
    if (!ok) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    eventBus.emit({ type: 'message_deleted', payload: { id: req.params.messageId } });
    res.json({ deleted: true });
  });

  app.post('/api/threads/:threadId/clear', (req, res) => {
    store.clearThreadMessages(req.params.threadId);
    broadcastFullState();
    res.json({ cleared: true });
  });

  // Discord Squad start / stop / per-bot control
  app.post('/api/squad/start', async (_req, res) => {
    const result = await discordSquadManager.startSquad();
    broadcastFullState();
    res.json(result);
  });

  app.post('/api/squad/stop', async (_req, res) => {
    await discordSquadManager.stopSquad();
    broadcastFullState();
    res.json({ stopped: true });
  });

  app.post('/api/bots/:characterId/start', async (req, res) => {
    try {
      await discordSquadManager.startBot(req.params.characterId);
      broadcastFullState();
      res.json({ started: true });
    } catch (err) {
      broadcastFullState();
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/bots/:characterId/stop', async (req, res) => {
    await discordSquadManager.stopBot(req.params.characterId);
    broadcastFullState();
    res.json({ stopped: true });
  });

  app.post('/api/squad/sync-commands', async (_req, res) => {
    try {
      const result = await discordSquadManager.syncAllSlashCommands();
      broadcastFullState();
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/bots/:characterId/sync-commands', async (req, res) => {
    try {
      const result = await discordSquadManager.syncSlashCommands(req.params.characterId);
      broadcastFullState();
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Credentials & Squad Settings
  app.post('/api/settings/credentials', (req, res) => {
    const {
      tokens,
      ownerDiscordId,
      primaryGuildId,
      primaryTextChannelId,
      primaryVoiceChannelId,
    } = req.body as {
      tokens?: Record<string, string>;
      ownerDiscordId?: string;
      primaryGuildId?: string;
      primaryTextChannelId?: string;
      primaryVoiceChannelId?: string;
    };

    if (tokens && typeof tokens === 'object') {
      for (const [charId, rawToken] of Object.entries(tokens)) {
        if (typeof rawToken === 'string' && rawToken.trim().length > 0) {
          store.setBotToken(charId, rawToken.trim());
        }
      }
    }

    store.updateSettings({
      ...(typeof ownerDiscordId === 'string' ? { ownerDiscordId: ownerDiscordId.trim() } : {}),
      ...(typeof primaryGuildId === 'string' ? { primaryGuildId: primaryGuildId.trim() } : {}),
      ...(typeof primaryTextChannelId === 'string'
        ? { primaryTextChannelId: primaryTextChannelId.trim() }
        : {}),
      ...(typeof primaryVoiceChannelId === 'string'
        ? { primaryVoiceChannelId: primaryVoiceChannelId.trim() }
        : {}),
    });

    void discordSquadManager.reconcileVoicePresence();
    broadcastFullState();
    res.json({ saved: true, tokenStatus: store.getTokenStatuses() });
  });

  app.post('/api/squad/join-voice', async (_req, res) => {
    const result = await discordSquadManager.forceJoinConfiguredOrActiveCall();
    broadcastFullState();
    if (!result.joined) {
      res.status(400).json({ error: result.reason || 'Could not join voice call.' });
      return;
    }
    res.json(result);
  });

  app.delete('/api/settings/tokens/:characterId', async (req, res) => {
    await discordSquadManager.stopBot(req.params.characterId);
    store.setBotToken(req.params.characterId, '');
    broadcastFullState();
    res.json({ cleared: true });
  });

  app.patch('/api/settings', (req, res) => {
    const updated = store.updateSettings(req.body);
    for (const char of store.getCharacters()) {
      discordSquadManager.updatePresence(char.id);
    }
    void discordSquadManager.reconcileVoicePresence();
    broadcastFullState();
    res.json(updated);
  });

  // Minecraft Squad Control & Server Configuration
  app.post('/api/minecraft/settings', (req, res) => {
    const {
      mcServerHost,
      mcServerPort,
      mcBedrockPort,
      mcVersion,
      mcPlayerGamertag,
      mcAutoApplySkins,
      mcAutonomousAi,
      mcSyncDiscordStatus,
      mcOnlyWhenOwnerOnline,
      mcAutoJoinWithOwner,
      mcAuthPassword,
      clearMcAuthPassword,
    } = req.body as {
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
    };

    try {
      const nextHost =
        typeof mcServerHost === 'string' ? mcServerHost.trim() : store.getSettings().mcServerHost;
      const nextJavaPort =
        mcServerPort !== undefined ? Number(mcServerPort) : store.getSettings().mcServerPort;
      if (nextHost) {
        validateMinecraftServerAddress(nextHost, nextJavaPort);
      }

      if (clearMcAuthPassword) {
        store.setMcAuthPassword('');
      } else if (typeof mcAuthPassword === 'string' && mcAuthPassword.trim().length > 0) {
        store.setMcAuthPassword(mcAuthPassword.trim());
      }

      const nextBedrockPort =
        mcBedrockPort !== undefined
          ? Math.min(65535, Math.max(1, Math.round(Number(mcBedrockPort) || 19132)))
          : store.getSettings().mcBedrockPort;

      const updated = store.updateSettings({
        mcServerHost: nextHost,
        mcServerPort: Number.isInteger(nextJavaPort) ? nextJavaPort : 25565,
        mcBedrockPort: nextBedrockPort,
        ...(typeof mcVersion === 'string' ? { mcVersion: mcVersion.trim() || 'auto' } : {}),
        ...(typeof mcPlayerGamertag === 'string'
          ? { mcPlayerGamertag: mcPlayerGamertag.trim().slice(0, 32) }
          : {}),
        ...(typeof mcAutoApplySkins === 'boolean' ? { mcAutoApplySkins } : {}),
        ...(typeof mcAutonomousAi === 'boolean' ? { mcAutonomousAi } : {}),
        ...(typeof mcSyncDiscordStatus === 'boolean' ? { mcSyncDiscordStatus } : {}),
        ...(typeof mcOnlyWhenOwnerOnline === 'boolean' ? { mcOnlyWhenOwnerOnline } : {}),
        ...(typeof mcAutoJoinWithOwner === 'boolean' ? { mcAutoJoinWithOwner } : {}),
      });

      for (const char of store.getCharacters()) {
        discordSquadManager.updatePresence(char.id);
      }
      broadcastFullState();
      res.json({ settings: updated, hasMcAuthPassword: store.hasMcAuthPassword() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/minecraft/start', async (_req, res) => {
    try {
      const result = await minecraftSquadManager.startSquad();
      broadcastFullState();
      res.json(result);
    } catch (err) {
      broadcastFullState();
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/minecraft/stop', async (_req, res) => {
    await minecraftSquadManager.stopSquad();
    broadcastFullState();
    res.json({ stopped: true });
  });

  app.post('/api/minecraft/bots/:characterId/start', async (req, res) => {
    try {
      await minecraftSquadManager.startBot(req.params.characterId);
      broadcastFullState();
      res.json({ started: true });
    } catch (err) {
      broadcastFullState();
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/minecraft/bots/:characterId/stop', async (req, res) => {
    await minecraftSquadManager.stopBot(req.params.characterId);
    broadcastFullState();
    res.json({ stopped: true });
  });

  app.post('/api/minecraft/bots/:characterId/apply-skin', async (req, res) => {
    try {
      const result = await minecraftSquadManager.applySkinInGame(req.params.characterId);
      broadcastFullState();
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/minecraft/order', (req, res) => {
    const { order, characterId } = req.body as {
      order?: MinecraftOrder;
      characterId?: string;
    };
    const validOrders: MinecraftOrder[] = [
      'follow',
      'explore',
      'gather',
      'mine',
      'shelter',
      'stay',
      'auto',
    ];
    if (!order || !validOrders.includes(order)) {
      res.status(400).json({ error: 'Invalid Minecraft order.' });
      return;
    }
    const result = minecraftSquadManager.issueSquadOrder(order, characterId);
    broadcastFullState();
    res.json(result);
  });

  // Model Registry CRUD
  app.post('/api/models', (req, res) => {
    const { id, label, tier, rpmLimit, rpdLimit, description } = req.body as Partial<ModelDefinition>;
    if (!id?.trim() || !label?.trim()) {
      res.status(400).json({ error: 'Model ID and display label are required.' });
      return;
    }
    const model: ModelDefinition = {
      id: id.trim(),
      label: label.trim(),
      provider: 'gemini',
      tier: tier || 'custom',
      rpmLimit: Math.max(1, Number(rpmLimit) || 10),
      rpdLimit: Math.max(10, Number(rpdLimit) || 250),
      description: (description || 'Custom Gemini model profile').trim(),
      isCustom: true,
    };
    store.addCustomModel(model);
    broadcastFullState();
    res.status(201).json(model);
  });

  app.delete('/api/models/:modelId', (req, res) => {
    const ok = store.removeCustomModel(req.params.modelId);
    if (!ok) {
      res.status(400).json({ error: 'Cannot delete built-in models.' });
      return;
    }
    broadcastFullState();
    res.json({ deleted: true });
  });

  // Retro & Expressive TTS Preview (supports live unsaved slider overrides)
  app.post('/api/tts/preview', async (req, res) => {
    const { characterId, text, emotion, deliveryCue, voiceConfig: voiceOverride } = req.body as {
      characterId?: string;
      text?: string;
      emotion?: EmotionType;
      deliveryCue?: string;
      voiceConfig?: Partial<CharacterProfile['voiceConfig']>;
    };
    const char = characterId ? store.getCharacter(characterId) : undefined;
    const baseVoice = char?.voiceConfig ?? {
      ttsProvider: 'edge' as const,
      geminiVoiceName: 'Puck' as const,
      voicePersonaPrompt: 'Cute retro computer assistant voice',
      voiceName: 'en-US-AndrewNeural',
      accentLabel: 'Kinito Buddy',
      rate: 0,
      pitch: 0,
      googleFallbackLang: 'en-US',
      retroStyle: 'kinito' as const,
      robotMix: 55,
    };
    const voiceConfig = voiceOverride ? { ...baseVoice, ...voiceOverride } : baseVoice;
    const sampleText =
      text?.trim() ||
      char?.personality.exampleDialogue ||
      `Hello! This is ${char?.name ?? 'your computer buddy'} testing my retro voice.`;

    try {
      const { buffer, mimeType, engineUsed } = await synthesizeSpeechBuffer(
        sampleText,
        voiceConfig,
        {
          emotion: emotion || 'neutral',
          deliveryCue,
          characterId,
        }
      );
      res.setHeader('Content-Type', mimeType);
      res.setHeader('X-TTS-Engine', engineUsed);
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Speak directly into Discord voice channel
  app.post('/api/tts/speak-discord', (req, res) => {
    const { characterId, text, emotion, deliveryCue } = req.body as {
      characterId?: string;
      text?: string;
      emotion?: EmotionType;
      deliveryCue?: string;
    };
    if (!characterId || !text?.trim()) {
      res.status(400).json({ error: 'characterId and text are required.' });
      return;
    }
    if (!discordSquadManager.isSquadActive()) {
      res.status(400).json({ error: 'Start the Discord squad and join a voice channel first.' });
      return;
    }
    discordSquadManager.enqueueVoiceSpeech(characterId, text.trim(), { emotion, deliveryCue });
    res.json({ queued: true });
  });

  app.post('/api/squad/tts-mode', (req, res) => {
    const { provider } = req.body as { provider?: 'edge' | 'gemini' };
    if (provider !== 'edge' && provider !== 'gemini') {
      res.status(400).json({ error: 'provider must be "edge" or "gemini".' });
      return;
    }
    for (const char of store.getCharacters()) {
      store.updateCharacter(char.id, (prev) => ({
        ...prev,
        voiceConfig: {
          ...prev.voiceConfig,
          ttsProvider: provider,
        },
      }));
    }
    broadcastFullState();
    res.json({ provider, updatedCount: store.getCharacters().length });
  });

  // Portable Workspace Export / Import
  app.get('/api/workspace/export', (_req, res) => {
    const bundle = store.exportWorkspace();
    res.setHeader('Content-Disposition', 'attachment; filename="squadlounge-backup.json"');
    res.json(bundle);
  });

  app.post('/api/workspace/import', (req, res) => {
    try {
      store.importWorkspace(req.body);
      broadcastFullState();
      res.json({ imported: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Serve Vite in dev or built dist/ in production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`[SquadLounge] Server listening on http://0.0.0.0:${port}`);
    void discordSquadManager.autoResumeOnBoot();
  });
}

void startServer();
