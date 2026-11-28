import {
  ActivityType,
  Client,
  GatewayIntentBits,
  MessageFlags,
  Partials,
  REST,
  Routes,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type TextBasedChannel,
  type VoiceBasedChannel,
} from 'discord.js';
import {
  createAudioPlayer,
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
  NoSubscriberBehavior,
  VoiceConnectionStatus,
  type AudioPlayer,
  type VoiceConnection,
} from '@discordjs/voice';
import type {
  ActivityKind,
  CharacterProfile,
  EmotionType,
  MemoryCategory,
  PresenceStatus,
} from '../shared/types.ts';
import { conversationEngine } from './conversationEngine.ts';
import { eventBus } from './eventBus.ts';
import { minecraftSquadManager } from './minecraftSquadManager.ts';
import { store } from './store.ts';
import { voiceTurnQueue } from './ttsService.ts';
import { discordVoiceListener } from './voiceListener.ts';

interface BotInstance {
  characterId: string;
  client: Client;
  player: AudioPlayer;
  connection: VoiceConnection | null;
}

function buildSquadSlashCommands(char: CharacterProfile) {
  return [
    new SlashCommandBuilder()
      .setName('talk')
      .setDescription(`Talk directly to ${char.name}`)
      .addStringOption((opt) =>
        opt
          .setName('message')
          .setDescription(`What do you want to say to ${char.name}?`)
          .setRequired(true)
      ),
    new SlashCommandBuilder()
      .setName('join')
      .setDescription('Pull the SquadLounge bots into your current voice channel'),
    new SlashCommandBuilder()
      .setName('leave')
      .setDescription('Have the SquadLounge bots leave the voice channel'),
    new SlashCommandBuilder()
      .setName('mood')
      .setDescription(`View or update ${char.name}'s mood, status, and Discord activity`)
      .addStringOption((opt) =>
        opt.setName('mood').setDescription('New mood label').setRequired(false)
      )
      .addStringOption((opt) =>
        opt.setName('activity').setDescription('New Discord activity text').setRequired(false)
      )
      .addStringOption((opt) =>
        opt
          .setName('status')
          .setDescription('Discord presence status')
          .setRequired(false)
          .addChoices(
            { name: 'Online', value: 'online' },
            { name: 'Idle', value: 'idle' },
            { name: 'Do Not Disturb', value: 'dnd' }
          )
      ),
    new SlashCommandBuilder()
      .setName('remember')
      .setDescription(`Save a persistent long-term memory for ${char.name}`)
      .addStringOption((opt) =>
        opt.setName('fact').setDescription('Fact or inside joke to remember').setRequired(true)
      )
      .addStringOption((opt) =>
        opt
          .setName('category')
          .setDescription('Memory category')
          .setRequired(false)
          .addChoices(
            { name: 'User Preference', value: 'user_preference' },
            { name: 'Shared Event', value: 'shared_event' },
            { name: 'Inside Joke', value: 'inside_joke' },
            { name: 'Relationship', value: 'relationship' },
            { name: 'Opinion', value: 'opinion' }
          )
      ),
    new SlashCommandBuilder()
      .setName('memories')
      .setDescription(`View ${char.name}'s top saved memories`),
    new SlashCommandBuilder()
      .setName('speak')
      .setDescription(`Have ${char.name} say a line aloud in your Discord voice channel`)
      .addStringOption((opt) =>
        opt.setName('text').setDescription('Line to speak via TTS').setRequired(true)
      )
      .addStringOption((opt) =>
        opt
          .setName('emotion')
          .setDescription('Emotional vocal delivery')
          .setRequired(false)
          .addChoices(
            { name: 'Neutral', value: 'neutral' },
            { name: 'Happiness', value: 'happiness' },
            { name: 'Excitement', value: 'excitement' },
            { name: 'Sadness', value: 'sadness' },
            { name: 'Anger', value: 'anger' },
            { name: 'Fear', value: 'fear' },
            { name: 'Confusion', value: 'confusion' },
            { name: 'Surprise', value: 'surprise' },
            { name: 'Sarcasm', value: 'sarcasm' }
          )
      ),
  ].map((cmd) => cmd.toJSON());
}

function mapActivityType(kind: ActivityKind): ActivityType {
  switch (kind) {
    case 'Listening':
      return ActivityType.Listening;
    case 'Watching':
      return ActivityType.Watching;
    case 'Competing':
      return ActivityType.Competing;
    case 'Custom':
      return ActivityType.Custom;
    default:
      return ActivityType.Playing;
  }
}

class DiscordSquadManager {
  private bots = new Map<string, BotInstance>();
  private squadActive = false;
  // Prevents duplicate handling when 4 bots see the same Discord message/voice event
  private seenMessageIds = new Set<string>();
  private voiceSyncLock: Promise<void> = Promise.resolve();
  private voiceWatchTimer: ReturnType<typeof setInterval> | null = null;
  private reconcileDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    voiceTurnQueue.registerVoiceListenerStatusProvider(() => discordVoiceListener.getStatus());
    minecraftSquadManager.registerDiscordPresenceSync((characterId) => this.updatePresence(characterId));

    conversationEngine.registerDiscordBridge({
      isSquadActive: () => this.squadActive,
      isBotOnline: (characterId) => {
        const bot = this.bots.get(characterId);
        return Boolean(bot && bot.client.isReady());
      },
      isBotInVoice: (characterId) => {
        const bot = this.bots.get(characterId);
        return Boolean(bot?.connection);
      },
      sendTyping: (characterId, channelId) => this.sendTyping(characterId, channelId),
      sendChannelMessage: (characterId, channelId, content) =>
        this.sendChannelMessage(characterId, channelId, content),
      enqueueVoiceSpeech: (characterId, text, options) =>
        this.enqueueVoiceSpeech(characterId, text, options),
      updatePresence: (characterId) => this.updatePresence(characterId),
    });
  }

  isSquadActive(): boolean {
    return this.squadActive;
  }

  isBotInVoice(characterId: string): boolean {
    const bot = this.bots.get(characterId);
    return Boolean(bot?.connection);
  }

  async syncSlashCommands(characterId: string): Promise<{
    characterName: string;
    guildsSynced: number;
    globalCleared: boolean;
  }> {
    const char = store.getCharacter(characterId);
    if (!char) {
      throw new Error('Character not found.');
    }
    const token = store.getBotToken(characterId);
    if (!token) {
      throw new Error(`No Discord bot token configured for ${char.name}.`);
    }

    const commands = buildSquadSlashCommands(char);
    const activeBot = this.bots.get(characterId);

    if (activeBot && activeBot.client.isReady() && activeBot.client.application) {
      // Wipe stale global commands (e.g. from Aurinfer) and register fresh per-guild commands for instant menu refresh
      await activeBot.client.application.commands.set([]);
      let guildsSynced = 0;
      for (const guild of activeBot.client.guilds.cache.values()) {
        await guild.commands.set(commands);
        guildsSynced++;
      }
      return { characterName: char.name, guildsSynced, globalCleared: true };
    }

    // Offline fallback via Discord REST API
    const rest = new REST({ version: '10' }).setToken(token);
    const appInfo = (await rest.get(Routes.oauth2CurrentApplication())) as { id: string };
    await rest.put(Routes.applicationCommands(appInfo.id), { body: [] });
    const guilds = (await rest.get(Routes.userGuilds())) as Array<{ id: string }>;
    for (const g of guilds) {
      await rest.put(Routes.applicationGuildCommands(appInfo.id, g.id), { body: commands });
    }
    return { characterName: char.name, guildsSynced: guilds.length, globalCleared: true };
  }

  async syncAllSlashCommands(): Promise<{
    synced: Array<{ characterId: string; name: string; guildsSynced: number }>;
    errors: Array<{ characterId: string; name: string; error: string }>;
  }> {
    const chars = store.getCharacters().filter((c) => Boolean(store.getBotToken(c.id)));
    const synced: Array<{ characterId: string; name: string; guildsSynced: number }> = [];
    const errors: Array<{ characterId: string; name: string; error: string }> = [];

    for (const char of chars) {
      try {
        const res = await this.syncSlashCommands(char.id);
        synced.push({ characterId: char.id, name: char.name, guildsSynced: res.guildsSynced });
      } catch (err) {
        errors.push({
          characterId: char.id,
          name: char.name,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return { synced, errors };
  }

  private startVoiceWatcher(): void {
    if (this.voiceWatchTimer) return;
    this.voiceWatchTimer = setInterval(() => {
      if (this.squadActive && store.getSettings().autoJoinVoice) {
        void this.reconcileVoicePresence();
      }
    }, 12_000);
  }

  private stopVoiceWatcher(): void {
    if (this.voiceWatchTimer) {
      clearInterval(this.voiceWatchTimer);
      this.voiceWatchTimer = null;
    }
    if (this.reconcileDebounceTimer) {
      clearTimeout(this.reconcileDebounceTimer);
      this.reconcileDebounceTimer = null;
    }
  }

  async autoResumeOnBoot(): Promise<void> {
    const settings = store.getSettings();
    if (settings.squadAutoStart === false) return;
    const hasConfiguredBot = store
      .getCharacters()
      .some((c) => c.discordBinding.enabled && Boolean(store.getBotToken(c.id)));
    if (!hasConfiguredBot) return;

    try {
      const res = await this.startSquad();
      if (res.started.length > 0) {
        console.log(`[DiscordSquad] Auto-resumed bots on boot: ${res.started.join(', ')}`);
      }
    } catch (err) {
      console.warn('[DiscordSquad] Auto-resume warning:', err);
    }
  }

  async startSquad(): Promise<{ started: string[]; errors: Array<{ characterId: string; name: string; error: string }> }> {
    this.squadActive = true;
    const characters = store.getCharacters().filter((c) => c.discordBinding.enabled);
    const started: string[] = [];
    const errors: Array<{ characterId: string; name: string; error: string }> = [];

    for (const char of characters) {
      const token = store.getBotToken(char.id);
      if (!token) {
        const updated = store.updateCharacterRuntime(char.id, {
          runtimeStatus: 'offline',
          lastError: 'No bot token saved for this character.',
        });
        if (updated) eventBus.emit({ type: 'character_updated', payload: updated });
        continue;
      }
      try {
        await this.startBot(char.id);
        started.push(char.id);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push({ characterId: char.id, name: char.name, error: msg });
      }
    }

    if (started.length > 0) {
      store.updateSettings({ squadAutoStart: true });
      conversationEngine.startAutonomousLoop();
      this.startVoiceWatcher();
      setTimeout(() => {
        void this.reconcileVoicePresence();
      }, 1500);
    } else {
      this.squadActive = false;
    }

    return { started, errors };
  }

  async stopSquad(): Promise<void> {
    this.squadActive = false;
    store.updateSettings({ squadAutoStart: false });
    conversationEngine.stopAutonomousLoop();
    this.stopVoiceWatcher();
    voiceTurnQueue.clear();

    const ids = Array.from(this.bots.keys());
    await Promise.all(ids.map((id) => this.stopBot(id)));
  }

  async startBot(characterId: string): Promise<void> {
    const char = store.getCharacter(characterId);
    if (!char) throw new Error('Character not found.');

    const token = store.getBotToken(characterId);
    if (!token) {
      throw new Error(`No Discord bot token configured for ${char.name}.`);
    }

    if (this.bots.has(characterId)) {
      await this.stopBot(characterId);
    }

    const connecting = store.updateCharacterRuntime(characterId, {
      runtimeStatus: 'connecting',
      lastError: null,
    });
    if (connecting) eventBus.emit({ type: 'character_updated', payload: connecting });

    const client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildVoiceStates,
      ],
      partials: [Partials.Channel],
    });

    const player = createAudioPlayer({
      behaviors: {
        noSubscriber: NoSubscriberBehavior.Pause,
      },
    });

    const instance: BotInstance = {
      characterId,
      client,
      player,
      connection: null,
    };

    this.bots.set(characterId, instance);
    this.squadActive = true;

    client.on('clientReady', async () => {
      const botUser = client.user;
      const updated = store.updateCharacterRuntime(characterId, {
        runtimeStatus: 'online',
        botUsername: botUser?.tag ?? char.name,
        botUserId: botUser?.id ?? '',
        lastError: null,
      });
      if (updated) eventBus.emit({ type: 'character_updated', payload: updated });

      this.updatePresence(characterId);
      try {
        await this.syncSlashCommands(characterId);
      } catch (err) {
        console.warn(`[Discord:${char.name}] Slash command sync warning:`, err);
      }
      await this.reconcileVoicePresence();
    });

    client.on('interactionCreate', async (interaction) => {
      if (!interaction.isChatInputCommand()) return;
      await this.handleSlashCommand(characterId, interaction);
    });

    client.on('error', (err) => {
      console.error(`[Discord:${char.name}] Client error:`, err);
      const updated = store.updateCharacterRuntime(characterId, {
        runtimeStatus: 'error',
        lastError: err.message,
      });
      if (updated) eventBus.emit({ type: 'character_updated', payload: updated });
    });

    client.on('voiceStateUpdate', (oldState, newState) => {
      const settings = store.getSettings();
      if (!settings.autoJoinVoice) return;
      if (newState.member?.user?.bot) return;

      const ownerId = settings.ownerDiscordId.trim();
      const targetVoiceId = settings.primaryVoiceChannelId.trim();
      const isOwnerEvent = Boolean(ownerId && newState.id === ownerId);
      const isTargetChannelEvent = Boolean(
        targetVoiceId &&
          (newState.channelId === targetVoiceId || oldState.channelId === targetVoiceId)
      );

      if (!isOwnerEvent && !isTargetChannelEvent) return;

      if (this.reconcileDebounceTimer) {
        clearTimeout(this.reconcileDebounceTimer);
      }
      this.reconcileDebounceTimer = setTimeout(() => {
        void this.reconcileVoicePresence();
      }, 250);
    });

    client.on('messageCreate', async (message) => {
      const isDirectMessage = !message.guild;
      const characters = store.getCharacters();
      const squadAuthor = characters.find(
        (c) => c.discordBinding.botUserId && c.discordBinding.botUserId === message.author.id
      );

      // Ignore unrelated third-party bots and ignore self-echoes unless checking squad routing
      if (message.author.bot && !squadAuthor) {
        return;
      }

      const settings = store.getSettings();
      const targetChannelId = settings.primaryTextChannelId.trim();
      const mentionedCharacterIds = characters
        .filter(
          (c) =>
            (c.discordBinding.botUserId &&
              message.mentions.users.has(c.discordBinding.botUserId)) ||
            message.content.toLowerCase().includes(c.name.toLowerCase())
        )
        .map((c) => c.id);

      const isPrimaryChannel = !targetChannelId || message.channelId === targetChannelId;
      const isAnySquadMention = mentionedCharacterIds.length > 0;

      // Filter channel/mention scope BEFORE marking message as seen so bots in other scopes don't swallow mentions
      if (!isDirectMessage && !isPrimaryChannel && !isAnySquadMention) {
        return;
      }

      // Prevent duplicate dispatch when up to 4 bots see the same guild message
      const dedupeKey = isDirectMessage ? `dm:${characterId}:${message.id}` : message.id;
      if (this.seenMessageIds.has(dedupeKey)) return;
      this.seenMessageIds.add(dedupeKey);
      if (this.seenMessageIds.size > 400) {
        const first = this.seenMessageIds.values().next().value;
        if (first) this.seenMessageIds.delete(first);
      }

      // Diagnose missing Privileged Message Content Intent in Discord Developer Portal
      if (!message.author.bot && !message.content.trim() && message.attachments.size === 0) {
        const warnMsg = `${char.name} received an empty Discord message. Enable "Message Content Intent" in Discord Developer Portal > Bot.`;
        const updated = store.updateCharacterRuntime(characterId, { lastError: warnMsg });
        if (updated) eventBus.emit({ type: 'character_updated', payload: updated });
        eventBus.emit({ type: 'notice', payload: { level: 'error', message: warnMsg } });
        return;
      }

      // Built-in lightweight Discord voice commands from owner
      if (!message.author.bot && message.content.trim().toLowerCase() === '!squad join') {
        const memberVoice = message.member?.voice?.channel ?? null;
        if (memberVoice) {
          await this.syncAllBotsToVoiceChannel(memberVoice);
          await message.reply('Squad joining your voice channel!');
        } else {
          await message.reply('Hop into a voice channel first and I will pull everyone in.');
        }
        return;
      }
      if (!message.author.bot && message.content.trim().toLowerCase() === '!squad leave') {
        await this.syncAllBotsToVoiceChannel(null);
        await message.reply('Squad leaving voice.');
        return;
      }

      await conversationEngine.handleDiscordInboundMessage({
        channelId: message.channelId,
        authorId: message.author.id,
        authorName: squadAuthor
          ? squadAuthor.name
          : message.member?.displayName ?? message.author.username,
        isSquadBot: Boolean(squadAuthor),
        squadBotCharacterId: squadAuthor?.id,
        isDirectMessage,
        directCharacterId: isDirectMessage ? characterId : undefined,
        content: message.content,
        mentionedCharacterIds,
      });
    });

    try {
      await client.login(token);
    } catch (err) {
      this.bots.delete(characterId);
      const errMsg = err instanceof Error ? err.message : String(err);
      const updated = store.updateCharacterRuntime(characterId, {
        runtimeStatus: 'error',
        lastError: errMsg,
      });
      if (updated) eventBus.emit({ type: 'character_updated', payload: updated });
      throw err;
    }
  }

  async stopBot(characterId: string): Promise<void> {
    discordVoiceListener.detach(characterId);
    const bot = this.bots.get(characterId);
    if (bot) {
      try {
        bot.connection?.destroy();
      } catch {
        // ignore cleanup error
      }
      try {
        bot.player.stop(true);
        await bot.client.destroy();
      } catch {
        // ignore cleanup error
      }
      this.bots.delete(characterId);
    }

    const updated = store.updateCharacterRuntime(characterId, {
      runtimeStatus: 'offline',
      voiceChannelId: null,
      voiceChannelName: null,
    });
    if (updated) eventBus.emit({ type: 'character_updated', payload: updated });

    if (this.bots.size === 0) {
      this.squadActive = false;
      conversationEngine.stopAutonomousLoop();
    }
  }

  updatePresence(characterId: string): void {
    const bot = this.bots.get(characterId);
    const char = store.getCharacter(characterId);
    if (!bot || !char || !bot.client.user) return;

    const settings = store.getSettings();
    const inMinecraft = minecraftSquadManager.isBotOnline(characterId);

    if (inMinecraft && settings.mcSyncDiscordStatus) {
      const action = char.minecraftRuntime.currentAction || 'Playing Bedrock';
      const mcStatusText = char.minecraftConfig.customDiscordMcStatus?.trim()
        ? `${char.minecraftConfig.customDiscordMcStatus.trim()} · ${action}`.slice(0, 120)
        : `Minecraft · ${action}`.slice(0, 120);

      bot.client.user.setPresence({
        status: 'online',
        activities: [
          {
            name: mcStatusText,
            type: ActivityType.Playing,
          },
        ],
      });
      return;
    }

    bot.client.user.setPresence({
      status: char.mood.presenceStatus,
      activities: char.mood.activityText
        ? [
            {
              name: char.mood.activityText,
              type: mapActivityType(char.mood.activityType),
            },
          ]
        : [],
    });
  }

  private findActiveVoiceTarget(): VoiceBasedChannel | null {
    const settings = store.getSettings();
    const ownerId = settings.ownerDiscordId.trim();
    const preferredGuildId = settings.primaryGuildId.trim();
    const preferredVoiceId = settings.primaryVoiceChannelId.trim();

    const readyBots = Array.from(this.bots.values()).filter((b) => b.client.isReady());
    if (readyBots.length === 0) return null;

    // 1. If ownerDiscordId is set, follow the owner into whichever VC they are currently in
    if (ownerId) {
      for (const bot of readyBots) {
        const guilds = Array.from(bot.client.guilds.cache.values()).sort((a, b) =>
          a.id === preferredGuildId ? -1 : b.id === preferredGuildId ? 1 : 0
        );
        for (const guild of guilds) {
          const vs = guild.voiceStates.cache.get(ownerId);
          if (vs?.channel) {
            return vs.channel;
          }
        }
      }
    }

    // 2. Also check primaryVoiceChannelId directly: if any human is sitting in it, join them
    if (preferredVoiceId) {
      for (const bot of readyBots) {
        const guild = preferredGuildId
          ? bot.client.guilds.cache.get(preferredGuildId)
          : Array.from(bot.client.guilds.cache.values()).find((g) =>
              g.channels.cache.has(preferredVoiceId)
            );
        const ch = guild?.channels.cache.get(preferredVoiceId);
        if (ch && ch.isVoiceBased()) {
          const humanInside = ch.members.some((m) => !m.user.bot);
          if (humanInside) {
            return ch;
          }
        }
      }
    }

    return null;
  }

  async reconcileVoicePresence(): Promise<void> {
    if (!this.squadActive) return;
    const settings = store.getSettings();
    if (!settings.autoJoinVoice) return;

    const targetChannel = this.findActiveVoiceTarget();
    await this.syncAllBotsToVoiceChannel(targetChannel);
  }

  async forceJoinConfiguredOrActiveCall(): Promise<{
    joined: boolean;
    channelName?: string;
    reason?: string;
  }> {
    const readyBots = Array.from(this.bots.values()).filter((b) => b.client.isReady());
    if (readyBots.length === 0) {
      return { joined: false, reason: 'Start the Discord squad bots first.' };
    }

    let target = this.findActiveVoiceTarget();
    if (!target) {
      const settings = store.getSettings();
      const preferredVoiceId = settings.primaryVoiceChannelId.trim();
      const preferredGuildId = settings.primaryGuildId.trim();
      if (preferredVoiceId) {
        for (const bot of readyBots) {
          const guild = preferredGuildId
            ? bot.client.guilds.cache.get(preferredGuildId)
            : Array.from(bot.client.guilds.cache.values())[0];
          if (!guild) continue;
          const fetched =
            guild.channels.cache.get(preferredVoiceId) ??
            (await guild.channels.fetch(preferredVoiceId).catch(() => null));
          if (fetched && fetched.isVoiceBased()) {
            target = fetched;
            break;
          }
        }
      }
    }

    if (!target) {
      return {
        joined: false,
        reason:
          'No active call detected yet. Join your Discord voice channel or save your Voice Channel ID.',
      };
    }

    await this.syncAllBotsToVoiceChannel(target);
    return { joined: true, channelName: target.name };
  }

  private async syncAllBotsToVoiceChannel(channel: VoiceBasedChannel | null): Promise<void> {
    this.voiceSyncLock = this.voiceSyncLock.then(async () => {
      const bots = Array.from(this.bots.values());
      for (const bot of bots) {
        if (!bot.client.isReady()) continue;
        if (!channel) {
          if (bot.connection) {
            this.leaveBotVoice(bot);
          }
        } else {
          const alreadyInTarget =
            bot.connection &&
            bot.connection.joinConfig.channelId === channel.id &&
            bot.connection.state.status !== VoiceConnectionStatus.Disconnected &&
            bot.connection.state.status !== VoiceConnectionStatus.Destroyed;

          if (!alreadyInTarget) {
            await this.joinBotToChannel(bot, channel);
            // Slight stagger prevents simultaneous UDP handshake contention
            await new Promise((r) => setTimeout(r, 250));
          }
        }
      }
    });
    await this.voiceSyncLock;
  }

  private async joinBotToChannel(
    instance: BotInstance,
    channel: VoiceBasedChannel
  ): Promise<void> {
    try {
      const guildInThisBot = instance.client.guilds.cache.get(channel.guild.id);
      if (!guildInThisBot) {
        store.updateCharacterRuntime(instance.characterId, {
          lastError: `Bot is not in server "${channel.guild.name}".`,
        });
        return;
      }

      const existing = getVoiceConnection(channel.guild.id, instance.characterId);
      if (
        existing &&
        existing.joinConfig.channelId === channel.id &&
        existing.state.status !== VoiceConnectionStatus.Disconnected &&
        existing.state.status !== VoiceConnectionStatus.Destroyed
      ) {
        instance.connection = existing;
        discordVoiceListener.attach(instance.characterId, existing, (userId) => {
          const member = guildInThisBot.members.cache.get(userId);
          return member?.displayName || member?.user?.username || 'You';
        });
        return;
      }

      const connection = joinVoiceChannel({
        channelId: channel.id,
        guildId: channel.guild.id,
        adapterCreator: guildInThisBot.voiceAdapterCreator,
        group: instance.characterId,
        selfDeaf: false,
        selfMute: false,
      });

      connection.on(VoiceConnectionStatus.Disconnected, async () => {
        try {
          await Promise.race([
            entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
            entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
          ]);
        } catch {
          discordVoiceListener.detach(instance.characterId);
          if (instance.connection === connection) {
            instance.connection = null;
          }
          store.updateCharacterRuntime(instance.characterId, {
            voiceChannelId: null,
            voiceChannelName: null,
          });
          eventBus.emit({
            type: 'character_updated',
            payload: store.getCharacter(instance.characterId),
          });
        }
      });

      connection.on('error', (err) => {
        console.error(`[VoiceConn:${instance.characterId}] Error:`, err);
      });

      connection.subscribe(instance.player);
      instance.connection = connection;

      discordVoiceListener.attach(instance.characterId, connection, (userId) => {
        const member = guildInThisBot.members.cache.get(userId);
        return member?.displayName || member?.user?.username || 'You';
      });

      const updated = store.updateCharacterRuntime(instance.characterId, {
        voiceChannelId: channel.id,
        voiceChannelName: channel.name,
        lastError: null,
      });
      if (updated) eventBus.emit({ type: 'character_updated', payload: updated });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[VoiceJoin:${instance.characterId}] Error:`, msg);
      const updated = store.updateCharacterRuntime(instance.characterId, {
        lastError: `Voice join failed: ${msg}`,
      });
      if (updated) eventBus.emit({ type: 'character_updated', payload: updated });
    }
  }

  private leaveBotVoice(instance: BotInstance): void {
    discordVoiceListener.detach(instance.characterId);
    try {
      instance.player.stop(true);
      instance.connection?.destroy();
    } catch {
      // ignore
    }
    instance.connection = null;
    const updated = store.updateCharacterRuntime(instance.characterId, {
      voiceChannelId: null,
      voiceChannelName: null,
    });
    if (updated) eventBus.emit({ type: 'character_updated', payload: updated });
  }

  sendTyping(characterId: string, channelId: string): void {
    const bot = this.bots.get(characterId);
    if (!bot || !bot.client.isReady()) return;
    void bot.client.channels
      .fetch(channelId)
      .then((channel) => {
        if (channel && channel.isTextBased() && 'sendTyping' in channel) {
          return (channel as TextBasedChannel & { sendTyping: () => Promise<void> }).sendTyping();
        }
        return undefined;
      })
      .catch(() => {});
  }

  async sendChannelMessage(
    characterId: string,
    channelId: string,
    content: string
  ): Promise<void> {
    const bot = this.bots.get(characterId);
    if (!bot || !bot.client.isReady()) {
      throw new Error(`Bot ${characterId} is not online.`);
    }

    const channel = await bot.client.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isTextBased() || !('send' in channel)) {
      throw new Error(
        `Cannot send to Discord channel ${channelId} (missing permissions or channel not visible to bot).`
      );
    }

    await (channel as TextBasedChannel & { send: (msg: string) => Promise<unknown> }).send(content);
  }

  enqueueVoiceSpeech(
    characterId: string,
    text: string,
    options?: { emotion?: EmotionType; deliveryCue?: string }
  ): void {
    const bot = this.bots.get(characterId);
    const char = store.getCharacter(characterId);
    if (!bot || !char || !bot.connection) return;

    voiceTurnQueue.enqueue({
      characterId: char.id,
      characterName: char.name,
      text,
      emotion: options?.emotion ?? 'neutral',
      deliveryCue: options?.deliveryCue,
      voice: char.voiceConfig,
      getPlayer: () => this.bots.get(characterId)?.player ?? null,
    });
  }

  private async handleSlashCommand(
    characterId: string,
    interaction: ChatInputCommandInteraction
  ): Promise<void> {
    const char = store.getCharacter(characterId);
    if (!char) {
      await interaction.reply({
        content: 'Character profile not found.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const settings = store.getSettings();

    try {
      switch (interaction.commandName) {
        case 'talk': {
          const messageText = interaction.options.getString('message', true).trim();
          await interaction.deferReply();

          const userMsg = store.addMessage({
            id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            threadId: 'group-lounge',
            speakerId: 'user',
            speakerName: interaction.user.displayName || interaction.user.username,
            speakerType: 'user',
            source: 'discord',
            content: messageText,
            createdAt: new Date().toISOString(),
          });
          eventBus.emit({ type: 'message_created', payload: userMsg });

          const reply = await conversationEngine.generateReply({
            threadId: 'group-lounge',
            characterId,
            source: 'discord',
            priority: 'high',
            extraDirective: `${userMsg.speakerName} used /talk directly to you: "${messageText}". Reply naturally.`,
          });

          const text = reply?.content || '...';
          await interaction.editReply(text);

          if (settings.speakDiscordTextReplies && this.isBotInVoice(characterId) && reply) {
            this.enqueueVoiceSpeech(characterId, reply.spokenText || reply.content, {
              emotion: reply.emotion,
              deliveryCue: reply.deliveryCue,
            });
          }
          break;
        }

        case 'join': {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          if (!interaction.guild) {
            await interaction.editReply('Use `/join` inside a Discord server channel.');
            return;
          }
          const member = await interaction.guild.members
            .fetch(interaction.user.id)
            .catch(() => null);
          const channel = member?.voice?.channel ?? null;
          if (!channel) {
            await interaction.editReply('Join a voice channel first, then run `/join`.');
            return;
          }
          await this.syncAllBotsToVoiceChannel(channel);
          await interaction.editReply(`Squad joined **${channel.name}**!`);
          break;
        }

        case 'leave': {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          await this.syncAllBotsToVoiceChannel(null);
          await interaction.editReply('Squad left voice channel.');
          break;
        }

        case 'mood': {
          const newMood = interaction.options.getString('mood')?.trim();
          const newActivity = interaction.options.getString('activity')?.trim();
          const newStatus = interaction.options.getString('status') as PresenceStatus | null;

          if (!newMood && !newActivity && !newStatus) {
            await interaction.reply({
              content: `**${char.name}** is currently feeling **${char.mood.currentMood}** (${char.mood.presenceStatus} · ${char.mood.activityType} ${char.mood.activityText}).`,
              flags: MessageFlags.Ephemeral,
            });
            return;
          }

          const updated = store.updateCharacter(characterId, (prev) => ({
            ...prev,
            mood: {
              ...prev.mood,
              currentMood: newMood || prev.mood.currentMood,
              activityText: newActivity || prev.mood.activityText,
              presenceStatus: newStatus || prev.mood.presenceStatus,
            },
          }));
          if (updated) {
            this.updatePresence(characterId);
            eventBus.emit({ type: 'character_updated', payload: updated });
          }

          await interaction.reply({
            content: `Updated **${char.name}**: Mood "${updated?.mood.currentMood}" · Status \`${updated?.mood.presenceStatus}\` · ${updated?.mood.activityType} ${updated?.mood.activityText}`,
            flags: MessageFlags.Ephemeral,
          });
          break;
        }

        case 'remember': {
          const fact = interaction.options.getString('fact', true).trim();
          const category =
            (interaction.options.getString('category') as MemoryCategory | null) ||
            'shared_event';
          const now = new Date().toISOString();
          store.addMemory({
            id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            characterId,
            fact,
            category,
            importance: 4,
            source: 'manual',
            pinned: true,
            createdAt: now,
            updatedAt: now,
          });
          eventBus.emit({
            type: 'notice',
            payload: { level: 'info', message: `Saved memory for ${char.name} via Discord.` },
          });
          await interaction.reply({
            content: `**${char.name}** saved to long-term memory (${category.replace('_', ' ')}): "${fact}"`,
            flags: MessageFlags.Ephemeral,
          });
          break;
        }

        case 'memories': {
          const top = store.getMemories(characterId).slice(0, 8);
          const list =
            top.length > 0
              ? top.map((m, i) => `${i + 1}. [${m.category.replace('_', ' ')}] ${m.fact}`).join('\n')
              : 'No saved memories yet.';
          await interaction.reply({
            content: `**${char.name}'s Memories:**\n${list}`,
            flags: MessageFlags.Ephemeral,
          });
          break;
        }

        case 'speak': {
          const text = interaction.options.getString('text', true).trim();
          const emotion =
            (interaction.options.getString('emotion') as EmotionType | null) || 'neutral';
          if (!this.isBotInVoice(characterId)) {
            await interaction.reply({
              content: `${char.name} is not in a voice channel yet. Join a VC or run \`/join\` first.`,
              flags: MessageFlags.Ephemeral,
            });
            return;
          }
          this.enqueueVoiceSpeech(characterId, text, { emotion });
          await interaction.reply({
            content: `Queued ${char.name} to speak (${emotion}) in voice: "${text}"`,
            flags: MessageFlags.Ephemeral,
          });
          break;
        }

        default:
          await interaction.reply({
            content: `Unknown command \`/${interaction.commandName}\`. Run command sync in SquadLounge if needed.`,
            flags: MessageFlags.Ephemeral,
          });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply(`Error: ${msg}`).catch(() => {});
      } else {
        await interaction
          .reply({ content: `Error: ${msg}`, flags: MessageFlags.Ephemeral })
          .catch(() => {});
      }
    }
  }
}

export const discordSquadManager = new DiscordSquadManager();
