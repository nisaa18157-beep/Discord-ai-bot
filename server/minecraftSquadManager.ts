import { createRequire } from 'node:module';
import type { Bot } from 'mineflayer';
import type * as PathfinderTypes from 'mineflayer-pathfinder';
import type { MinecraftWorldEvent } from '../shared/types.ts';
import { conversationEngine } from './conversationEngine.ts';
import { eventBus } from './eventBus.ts';
import { store } from './store.ts';

const require = createRequire(import.meta.url);
const mineflayer = require('mineflayer') as typeof import('mineflayer');
const mcProtocol = require('minecraft-protocol') as typeof import('minecraft-protocol');
const { pathfinder, Movements, goals } = require('mineflayer-pathfinder') as typeof PathfinderTypes;
const mcDataLoader = require('minecraft-data') as (version: string) => {
  blocksByName: Record<string, { id: number }>;
  foodsByName: Record<string, { id: number }>;
};

export type MinecraftOrder = 'follow' | 'explore' | 'gather' | 'mine' | 'shelter' | 'stay' | 'auto';

interface McBotSession {
  characterId: string;
  bot: Bot;
  currentOrder: MinecraftOrder;
  behaviorTimer: ReturnType<typeof setInterval> | null;
  busyTask: boolean;
  lastEventReactionAt: number;
  lastDangerAlertAt: number;
  lastStatsSyncAt: number;
  lastPresenceSyncAt: number;
  seenChatKeys: Set<string>;
}

const HOSTILE_MOBS = new Set([
  'creeper',
  'zombie',
  'husk',
  'drowned',
  'skeleton',
  'stray',
  'spider',
  'cave_spider',
  'enderman',
  'witch',
  'pillager',
  'vindicator',
  'phantom',
]);

const LOG_BLOCK_NAMES = [
  'oak_log',
  'birch_log',
  'spruce_log',
  'jungle_log',
  'acacia_log',
  'dark_oak_log',
  'cherry_log',
  'mangrove_log',
];

const ORE_BLOCK_NAMES = [
  'diamond_ore',
  'deepslate_diamond_ore',
  'iron_ore',
  'deepslate_iron_ore',
  'coal_ore',
  'deepslate_coal_ore',
  'copper_ore',
  'gold_ore',
];

const SHELTER_ITEM_NAMES = new Set([
  'cobblestone',
  'dirt',
  'oak_planks',
  'spruce_planks',
  'birch_planks',
  'cobbled_deepslate',
  'stone',
]);

export function validateMinecraftServerAddress(host: string, port: number): { host: string; port: number } {
  const cleanHost = host.trim();
  if (!cleanHost) {
    throw new Error('Minecraft server address is required (for example, yourserver.aternos.me).');
  }
  if (cleanHost.length > 253 || !/^[a-zA-Z0-9._-]+$/.test(cleanHost)) {
    throw new Error('Invalid Minecraft server hostname.');
  }
  const lowered = cleanHost.toLowerCase();
  if (
    lowered === '169.254.169.254' ||
    lowered === '0.0.0.0' ||
    lowered === 'metadata.google.internal'
  ) {
    throw new Error('Disallowed server address.');
  }
  const cleanPort = Number(port);
  if (!Number.isInteger(cleanPort) || cleanPort < 1 || cleanPort > 65535) {
    throw new Error('Minecraft Java port must be an integer between 1 and 65535.');
  }
  return { host: cleanHost, port: cleanPort };
}

class MinecraftSquadManager {
  private sessions = new Map<string, McBotSession>();
  private squadRunning = false;
  private isWatchingConnecting = false;
  private squadStartedAt = 0;
  private lastHumanSeenAt = 0;
  private cooldownAfterLeaveUntil = 0;
  private watcherTimer: ReturnType<typeof setInterval> | null = null;
  private presenceSyncHandler: ((characterId: string) => void) | null = null;
  private stateSyncHandler: (() => void) | null = null;
  private seenPlayerChatKeys = new Set<string>();

  constructor() {
    conversationEngine.registerMinecraftBridge({
      isBotOnline: (characterId) => this.isBotOnline(characterId),
      getWorldSummary: (characterId) => this.getWorldSummary(characterId),
      sendChat: (characterId, text) => this.sendInGameChat(characterId, text),
    });
    this.startOwnerWatcher();
  }

  registerDiscordPresenceSync(handler: (characterId: string) => void): void {
    this.presenceSyncHandler = handler;
  }

  registerStateSync(handler: () => void): void {
    this.stateSyncHandler = handler;
  }

  getWatchStatus(): 'off' | 'waiting' | 'active' {
    if (this.isSquadActive()) return 'active';
    const settings = store.getSettings();
    if (settings.mcAutoJoinWithOwner && settings.mcServerHost.trim()) {
      return 'waiting';
    }
    return 'off';
  }

  private startOwnerWatcher(): void {
    if (this.watcherTimer) clearInterval(this.watcherTimer);
    this.watcherTimer = setInterval(() => {
      void this.tickOwnerWatcher();
    }, 15_000);
  }

  private async tickOwnerWatcher(): Promise<void> {
    const settings = store.getSettings();
    if (!settings.mcAutoJoinWithOwner) return;
    if (!settings.mcServerHost.trim()) return;
    if (this.isSquadActive() || this.isWatchingConnecting) return;
    if (Date.now() < this.cooldownAfterLeaveUntil) return;

    const anyEnabled = store.getCharacters().some((c) => c.minecraftConfig.enabled);
    if (!anyEnabled) return;

    try {
      const { host, port } = validateMinecraftServerAddress(
        settings.mcServerHost,
        settings.mcServerPort
      );
      const pingResult = await mcProtocol.ping({ host, port, closeTimeout: 4500 });
      const squadNames = new Set(
        store.getCharacters().map((c) => c.minecraftConfig.username.toLowerCase())
      );
      const gamertag = settings.mcPlayerGamertag.trim().toLowerCase();

      let ownerDetected = false;
      if ('players' in pingResult && pingResult.players) {
        const sample = pingResult.players.sample;
        if (Array.isArray(sample) && sample.length > 0) {
          const nonBotSample = sample.filter(
            (p) => p?.name && !squadNames.has(p.name.toLowerCase())
          );
          if (gamertag) {
            ownerDetected = nonBotSample.some((p) => {
              const n = p.name.toLowerCase();
              return n === gamertag || n === `.${gamertag}`;
            });
          } else {
            ownerDetected = nonBotSample.length > 0;
          }
        } else {
          ownerDetected = (pingResult.players.online || 0) > 0;
        }
      } else if ('playerCount' in pingResult) {
        ownerDetected = (pingResult.playerCount || 0) > 0;
      }

      if (!ownerDetected) return;

      this.isWatchingConnecting = true;
      this.emitWorldEvent(
        'berrybaked',
        'Squad',
        'join',
        'Detected you in Minecraft! Berrybaked, Vee, Astro & Shelly are joining you...'
      );
      await this.startSquad();
      this.stateSyncHandler?.();
    } catch {
      // Server offline / sleeping — keep waiting silently without touching bots or API quota
    } finally {
      this.isWatchingConnecting = false;
    }
  }

  private hasHumanInActiveSessions(): boolean {
    const settings = store.getSettings();
    const gamertag = settings.mcPlayerGamertag.trim().toLowerCase();
    const squadNames = new Set(
      store.getCharacters().map((c) => c.minecraftConfig.username.toLowerCase())
    );

    for (const session of this.sessions.values()) {
      const playerKeys = Object.keys(session.bot.players || {});
      const humanKeys = playerKeys.filter((name) => !squadNames.has(name.toLowerCase()));
      if (gamertag) {
        const matched = humanKeys.some((name) => {
          const lower = name.toLowerCase();
          return lower === gamertag || lower === `.${gamertag}`;
        });
        if (matched) return true;
      } else if (humanKeys.length > 0) {
        return true;
      }
    }
    return false;
  }

  isSquadActive(): boolean {
    return this.squadRunning || this.sessions.size > 0;
  }

  isBotOnline(characterId: string): boolean {
    const s = this.sessions.get(characterId);
    return Boolean(s && s.bot.entity);
  }

  private emitWorldEvent(
    characterId: string,
    characterName: string,
    kind: MinecraftWorldEvent['kind'],
    message: string
  ): void {
    const ev: MinecraftWorldEvent = {
      id: `mce-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      characterId,
      characterName,
      kind,
      message,
    };
    store.addMinecraftEvent(ev);
    eventBus.emit({ type: 'minecraft_event', payload: ev });
  }

  getWorldSummary(characterId: string): string | null {
    const session = this.sessions.get(characterId);
    const char = store.getCharacter(characterId);
    if (!session || !char || !session.bot.entity) return null;

    const pos = session.bot.entity.position;
    const teammates = Array.from(this.sessions.values())
      .filter((s) => s.characterId !== characterId && s.bot.entity)
      .map((s) => {
        const c = store.getCharacter(s.characterId);
        const p = s.bot.entity.position;
        return `${c?.name || s.bot.username} at (${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}) [${c?.minecraftRuntime.currentAction || s.currentOrder}]`;
      });

    const owner = this.findOwnerEntity(session.bot);
    const ownerInfo = owner
      ? `Player "${owner.username}" is ${Math.round(owner.position.distanceTo(pos))} blocks away`
      : 'Human player not currently within render distance';

    return [
      `Minecraft Username: ${char.minecraftConfig.username}`,
      `Coordinates: (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)}) in ${session.bot.game.dimension}`,
      `Health: ${Math.round(session.bot.health ?? 20)}/20, Hunger: ${Math.round(session.bot.food ?? 20)}/20`,
      `Current Behavior: ${char.minecraftRuntime.currentAction}`,
      `Player Sighting: ${ownerInfo}`,
      teammates.length > 0 ? `Teammates nearby:\n- ${teammates.join('\n- ')}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  sendInGameChat(characterId: string, text: string): void {
    const session = this.sessions.get(characterId);
    if (!session || !session.bot.entity) return;
    const clean = text.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    // Split long chat lines safely under Minecraft's 256-char chat limit
    const clipped = clean.slice(0, 220);
    try {
      session.bot.chat(clipped);
    } catch {
      // ignore if disconnected mid-chat
    }
  }

  async applySkinInGame(characterId: string): Promise<{ applied: boolean; message: string }> {
    const char = store.getCharacter(characterId);
    const session = this.sessions.get(characterId);
    if (!char) throw new Error('Character not found.');
    if (!char.minecraftConfig.skinUrl) {
      return { applied: false, message: `Upload a PNG skin for ${char.name} first.` };
    }
    if (!session || !session.bot.entity) {
      return {
        applied: false,
        message: `Skin saved! Connect ${char.name} to Minecraft to auto-apply via SkinsRestorer.`,
      };
    }

    const cmd = `/skin url "${char.minecraftConfig.skinUrl}" ${char.minecraftConfig.skinModel}`;
    session.bot.chat(cmd);
    this.emitWorldEvent(
      char.id,
      char.name,
      'action',
      `Applied ${char.minecraftConfig.skinModel} PNG skin via SkinsRestorer.`
    );
    return { applied: true, message: `Sent ${cmd} to server for ${char.name}.` };
  }

  async startSquad(): Promise<{
    started: string[];
    errors: Array<{ characterId: string; name: string; error: string }>;
  }> {
    const settings = store.getSettings();
    validateMinecraftServerAddress(settings.mcServerHost, settings.mcServerPort);

    this.squadRunning = true;
    this.squadStartedAt = Date.now();
    this.lastHumanSeenAt = 0;
    const enabledChars = store.getCharacters().filter((c) => c.minecraftConfig.enabled);
    const started: string[] = [];
    const errors: Array<{ characterId: string; name: string; error: string }> = [];

    for (let i = 0; i < enabledChars.length; i++) {
      if (!this.squadRunning) break;
      const char = enabledChars[i];
      try {
        await this.startBot(char.id);
        started.push(char.id);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push({ characterId: char.id, name: char.name, error: msg });
      }
      // Stagger joins by 5.5s so Paper/hosts don't rate-limit 4 simultaneous joins from one IP
      if (i < enabledChars.length - 1 && this.squadRunning) {
        await new Promise((r) => setTimeout(r, 5500));
      }
    }

    if (started.length === 0) {
      this.squadRunning = false;
    }

    return { started, errors };
  }

  async stopSquad(reason: 'manual' | 'auto-leave' = 'manual'): Promise<void> {
    this.squadRunning = false;
    if (reason === 'auto-leave') {
      this.cooldownAfterLeaveUntil = Date.now() + 35_000;
    }
    const ids = Array.from(this.sessions.keys());
    await Promise.all(ids.map((id) => this.stopBot(id)));
  }

  async startBot(characterId: string): Promise<void> {
    const char = store.getCharacter(characterId);
    if (!char) throw new Error('Character not found.');

    const settings = store.getSettings();
    const { host, port } = validateMinecraftServerAddress(settings.mcServerHost, settings.mcServerPort);

    if (this.sessions.has(characterId)) {
      await this.stopBot(characterId);
    }

    const mcUsername =
      char.minecraftConfig.username.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 16) ||
      char.name.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 16) ||
      'FriendBot';

    const connecting = store.updateCharacterMinecraftRuntime(characterId, {
      status: 'connecting',
      currentAction: `Connecting to ${host}:${port}...`,
      lastError: null,
    });
    if (connecting) eventBus.emit({ type: 'character_updated', payload: connecting });

    const versionOpt =
      settings.mcVersion && settings.mcVersion.trim().toLowerCase() !== 'auto'
        ? settings.mcVersion.trim()
        : undefined;

    const bot = mineflayer.createBot({
      host,
      port,
      username: mcUsername,
      auth: 'offline',
      ...(versionOpt ? { version: versionOpt } : {}),
      hideErrors: false,
      checkTimeoutInterval: 45_000,
    });

    const session: McBotSession = {
      characterId,
      bot,
      currentOrder: settings.mcAutonomousAi ? 'auto' : 'follow',
      behaviorTimer: null,
      busyTask: false,
      lastEventReactionAt: 0,
      lastDangerAlertAt: 0,
      lastStatsSyncAt: 0,
      lastPresenceSyncAt: 0,
      seenChatKeys: new Set(),
    };

    this.sessions.set(characterId, session);
    this.squadRunning = true;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`Timed out connecting ${mcUsername} to ${host}:${port}. Is the server online?`));
          void this.stopBot(characterId);
        }
      }, 28_000);

      bot.once('spawn', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
        }

        bot.loadPlugin(pathfinder);
        try {
          const defaultMoves = new Movements(bot);
          defaultMoves.allowSprinting = true;
          defaultMoves.canDig = true;
          defaultMoves.allow1by1towers = false;
          bot.pathfinder.setMovements(defaultMoves);
        } catch (err) {
          console.warn(`[MC:${mcUsername}] Movements init note:`, err);
        }

        const latestChar = store.getCharacter(characterId);
        const latestSettings = store.getSettings();
        const authPassword = store.getMcAuthPassword();

        if (authPassword) {
          setTimeout(() => {
            try {
              bot.chat(`/register ${authPassword} ${authPassword}`);
              bot.chat(`/login ${authPassword}`);
            } catch {
              // ignore
            }
          }, 1200);
        }

        if (latestSettings.mcAutoApplySkins && latestChar?.minecraftConfig.skinUrl) {
          setTimeout(() => {
            if (this.sessions.get(characterId)?.bot === bot) {
              bot.chat(
                `/skin url "${latestChar.minecraftConfig.skinUrl}" ${latestChar.minecraftConfig.skinModel}`
              );
            }
          }, authPassword ? 2800 : 1600);
        }

        const pos = bot.entity?.position;
        const updated = store.updateCharacterMinecraftRuntime(characterId, {
          status: 'online',
          position: pos ? { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) } : null,
          health: Math.round(bot.health ?? 20),
          food: Math.round(bot.food ?? 20),
          dimension: String(bot.game?.dimension ?? 'overworld'),
          currentAction:
            session.currentOrder === 'auto'
              ? `Exploring (${latestChar?.minecraftConfig.autonomyRole || 'friend'})`
              : 'Ready in world',
          lastError: null,
        });
        if (updated) eventBus.emit({ type: 'character_updated', payload: updated });
        this.presenceSyncHandler?.(characterId);

        this.emitWorldEvent(
          characterId,
          latestChar?.name || mcUsername,
          'join',
          `${latestChar?.name || mcUsername} spawned in Minecraft as ${mcUsername}.`
        );

        session.behaviorTimer = setInterval(() => {
          void this.tickBotBehavior(session);
        }, 5000);

        resolve();
      });

      bot.on('chat', (username, message) => {
        if (username === bot.username) return;
        const squadUsernames = new Set(
          store.getCharacters().map((c) => c.minecraftConfig.username.toLowerCase())
        );
        if (squadUsernames.has(username.toLowerCase())) return;

        // Deduplicate so 4 bots hearing 1 player chat line only trigger once
        const key = `${username}:${message}:${Math.floor(Date.now() / 3000)}`;
        if (this.seenPlayerChatKeys.has(key)) return;
        this.seenPlayerChatKeys.add(key);
        if (this.seenPlayerChatKeys.size > 200) {
          const oldest = this.seenPlayerChatKeys.values().next().value;
          if (oldest) this.seenPlayerChatKeys.delete(oldest);
        }

        const cleanName = username.startsWith('.') ? username.slice(1) : username;
        const charList = store.getCharacters();
        const mentionedCharacterIds = charList
          .filter(
            (c) =>
              message.toLowerCase().includes(c.name.toLowerCase()) ||
              message.toLowerCase().includes(c.minecraftConfig.username.toLowerCase())
          )
          .map((c) => c.id);

        this.emitWorldEvent(characterId, cleanName, 'chat', `${cleanName}: ${message}`);

        // Check quick natural orders inside player chat
        const lower = message.toLowerCase();
        const targets =
          mentionedCharacterIds.length > 0
            ? mentionedCharacterIds
            : Array.from(this.sessions.keys());

        if (lower.includes('follow me') || lower.includes('come here')) {
          for (const id of targets) this.setBotOrder(id, 'follow');
        } else if (lower.includes('stay here') || lower === 'stop' || lower.includes('wait here')) {
          for (const id of targets) this.setBotOrder(id, 'stay');
        } else if (lower.includes('explore')) {
          for (const id of targets) this.setBotOrder(id, 'explore');
        } else if (lower.includes('gather wood') || lower.includes('chop wood')) {
          for (const id of targets) this.setBotOrder(id, 'gather');
        } else if (lower.includes('build a shelter') || lower.includes('build shelter')) {
          for (const id of targets) this.setBotOrder(id, 'shelter');
        } else if (lower.includes('go mine') || lower.includes('mine ores')) {
          for (const id of targets) this.setBotOrder(id, 'mine');
        }

        void conversationEngine.handleMinecraftPlayerChat({
          senderName: cleanName,
          message,
          mentionedCharacterIds,
        });
      });

      bot.on('death', () => {
        const c = store.getCharacter(characterId);
        this.emitWorldEvent(characterId, c?.name || mcUsername, 'danger', `${c?.name || mcUsername} died in Minecraft!`);
        void conversationEngine.handleMinecraftEvent({
          characterId,
          kind: 'danger',
          summary: 'You just died and respawned in Minecraft!',
          urgent: true,
        });
      });

      bot.on('kicked', (reason) => {
        const reasonText = typeof reason === 'string' ? reason : JSON.stringify(reason);
        const msg = `Kicked by server: ${reasonText}`;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(msg));
        }
        const updated = store.updateCharacterMinecraftRuntime(characterId, {
          status: 'error',
          currentAction: 'Kicked',
          lastError: msg,
        });
        if (updated) eventBus.emit({ type: 'character_updated', payload: updated });
        this.emitWorldEvent(characterId, char.name, 'error', `${char.name} kicked: ${reasonText}`);
      });

      bot.on('error', (err) => {
        const msg = err?.message || String(err);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(msg));
        }
        const updated = store.updateCharacterMinecraftRuntime(characterId, {
          status: 'error',
          currentAction: 'Connection error',
          lastError: msg,
        });
        if (updated) eventBus.emit({ type: 'character_updated', payload: updated });
      });

      bot.on('end', () => {
        if (session.behaviorTimer) {
          clearInterval(session.behaviorTimer);
          session.behaviorTimer = null;
        }
        if (this.sessions.get(characterId)?.bot === bot) {
          this.sessions.delete(characterId);
        }
        const latest = store.getCharacter(characterId);
        const keepError = latest?.minecraftRuntime.status === 'error' ? latest.minecraftRuntime.lastError : null;
        const updated = store.updateCharacterMinecraftRuntime(characterId, {
          status: keepError ? 'error' : 'offline',
          currentAction: keepError ? latest?.minecraftRuntime.currentAction || 'Disconnected' : 'Offline',
          position: null,
        });
        if (updated) eventBus.emit({ type: 'character_updated', payload: updated });
        this.presenceSyncHandler?.(characterId);
        if (this.sessions.size === 0) {
          this.squadRunning = false;
        }
      });
    });
  }

  async stopBot(characterId: string): Promise<void> {
    const session = this.sessions.get(characterId);
    if (session) {
      if (session.behaviorTimer) {
        clearInterval(session.behaviorTimer);
        session.behaviorTimer = null;
      }
      this.sessions.delete(characterId);
      try {
        session.bot.pathfinder?.stop();
      } catch {
        // ignore
      }
      try {
        session.bot.quit('Leaving for now!');
      } catch {
        // ignore
      }
    }

    const updated = store.updateCharacterMinecraftRuntime(characterId, {
      status: 'offline',
      currentAction: 'Offline',
      position: null,
    });
    if (updated) eventBus.emit({ type: 'character_updated', payload: updated });
    this.presenceSyncHandler?.(characterId);

    if (this.sessions.size === 0) {
      this.squadRunning = false;
    }
  }

  issueSquadOrder(order: MinecraftOrder, characterId?: string): { appliedTo: string[] } {
    const ids = characterId
      ? [characterId].filter((id) => this.sessions.has(id))
      : Array.from(this.sessions.keys());

    for (const id of ids) {
      this.setBotOrder(id, order);
    }
    return { appliedTo: ids };
  }

  private setBotOrder(characterId: string, order: MinecraftOrder): void {
    const session = this.sessions.get(characterId);
    const char = store.getCharacter(characterId);
    if (!session || !char) return;

    session.currentOrder = order;
    const labels: Record<MinecraftOrder, string> = {
      follow: 'Following you',
      explore: 'Exploring nearby',
      gather: 'Gathering wood',
      mine: 'Mining ores',
      shelter: 'Building cover/shelter',
      stay: 'Holding position',
      auto: `Autonomous (${char.minecraftConfig.autonomyRole})`,
    };

    if (order === 'stay') {
      try {
        session.bot.pathfinder.stop();
      } catch {
        // ignore
      }
    }

    const updated = store.updateCharacterMinecraftRuntime(characterId, {
      currentAction: labels[order],
    });
    if (updated) eventBus.emit({ type: 'character_updated', payload: updated });
    this.presenceSyncHandler?.(characterId);
    this.emitWorldEvent(characterId, char.name, 'action', `${char.name}: ${labels[order]}`);

    void this.tickBotBehavior(session);
  }

  private findOwnerEntity(bot: Bot) {
    const gamertag = store.getSettings().mcPlayerGamertag.trim().toLowerCase();
    const candidates = Object.values(bot.entities).filter(
      (e) => e && e.type === 'player' && e.username && e.username !== bot.username
    );

    if (gamertag) {
      const exact = candidates.find((e) => {
        const name = (e.username || '').toLowerCase();
        return name === gamertag || name === `.${gamertag}`;
      });
      if (exact) return exact;
    }

    const squadNames = new Set(
      store.getCharacters().map((c) => c.minecraftConfig.username.toLowerCase())
    );
    return candidates.find((e) => !squadNames.has((e.username || '').toLowerCase())) ?? null;
  }

  private async tickBotBehavior(session: McBotSession): Promise<void> {
    const { bot, characterId } = session;
    const char = store.getCharacter(characterId);
    const settings = store.getSettings();
    if (!char || !bot.entity) return;

    const now = Date.now();
    const pos = bot.entity.position;

    // 0. Enforce "Only play when I'm in Minecraft" (check from first active session once per tick)
    const firstSessionId = Array.from(this.sessions.keys())[0];
    if (settings.mcOnlyWhenOwnerOnline && firstSessionId === characterId) {
      if (this.hasHumanInActiveSessions()) {
        this.lastHumanSeenAt = now;
      } else {
        const startupElapsed = now - this.squadStartedAt;
        const leftElapsed = this.lastHumanSeenAt > 0 ? now - this.lastHumanSeenAt : 0;
        if (
          (this.lastHumanSeenAt > 0 && leftElapsed >= 20_000) ||
          (this.lastHumanSeenAt === 0 && startupElapsed >= 45_000)
        ) {
          this.emitWorldEvent(
            characterId,
            'Squad',
            'leave',
            'You left Minecraft — Berrybaked, Vee, Astro & Shelly logged out until you play again.'
          );
          await this.stopSquad('auto-leave');
          this.stateSyncHandler?.();
          return;
        }
      }
    }

    // 1. Sync health / hunger / coords every ~6s
    if (now - session.lastStatsSyncAt >= 6000) {
      session.lastStatsSyncAt = now;
      const updated = store.updateCharacterMinecraftRuntime(characterId, {
        status: 'online',
        position: { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) },
        health: Math.round(bot.health ?? 20),
        food: Math.round(bot.food ?? 20),
        dimension: String(bot.game?.dimension ?? 'overworld'),
      });
      if (updated) eventBus.emit({ type: 'character_updated', payload: updated });
    }

    // 2. Auto-eat if hungry
    if ((bot.food ?? 20) < 14 && !session.busyTask) {
      try {
        const mcData = mcDataLoader(bot.version);
        const edible = bot.inventory
          .items()
          .find((item) => Boolean(mcData.foodsByName[item.name]));
        if (edible) {
          session.busyTask = true;
          await bot.equip(edible, 'hand');
          await bot.consume();
        }
      } catch {
        // ignore consume errors
      } finally {
        session.busyTask = false;
      }
    }

    // 3. World Observation & Event Reactions (cooldown-guarded)
    if (now - session.lastEventReactionAt >= 65_000) {
      const nearbyHostile = bot.nearestEntity(
        (e) =>
          Boolean(e.name && HOSTILE_MOBS.has(e.name.toLowerCase())) &&
          e.position.distanceTo(pos) <= 9
      );

      if (nearbyHostile && now - session.lastDangerAlertAt >= 55_000) {
        session.lastDangerAlertAt = now;
        session.lastEventReactionAt = now;
        const mobName = nearbyHostile.name || 'monster';
        this.emitWorldEvent(
          characterId,
          char.name,
          'danger',
          `${char.name} spotted a ${mobName} ${Math.round(nearbyHostile.position.distanceTo(pos))}m away!`
        );
        void conversationEngine.handleMinecraftEvent({
          characterId,
          kind: 'danger',
          summary: `A ${mobName} just walked right up near you at (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)})!`,
          urgent: true,
        });
      } else {
        // Check for diamonds or village blocks or deep cave
        try {
          const mcData = mcDataLoader(bot.version);
          const diamondIds = ['diamond_ore', 'deepslate_diamond_ore']
            .map((n) => mcData.blocksByName[n]?.id)
            .filter((id): id is number => typeof id === 'number');
          const villageIds = ['bell', 'hay_block']
            .map((n) => mcData.blocksByName[n]?.id)
            .filter((id): id is number => typeof id === 'number');

          const foundDiamond =
            diamondIds.length > 0
              ? bot.findBlock({ matching: diamondIds, maxDistance: 16 })
              : null;
          const foundVillage =
            villageIds.length > 0
              ? bot.findBlock({ matching: villageIds, maxDistance: 28 })
              : null;

          if (foundDiamond) {
            session.lastEventReactionAt = now;
            const dPos = foundDiamond.position;
            const summary = `You just spotted diamond ore at (${dPos.x}, ${dPos.y}, ${dPos.z})!`;
            this.emitWorldEvent(characterId, char.name, 'discovery', `${char.name} spotted diamond ore!`);
            void conversationEngine.handleMinecraftEvent({
              characterId,
              kind: 'discovery',
              summary,
              saveMemoryFact: `${char.name} spotted diamonds together in Minecraft around (${dPos.x}, ${dPos.y}, ${dPos.z}).`,
              urgent: true,
            });
          } else if (foundVillage) {
            session.lastEventReactionAt = now;
            this.emitWorldEvent(characterId, char.name, 'discovery', `${char.name} found a village!`);
            void conversationEngine.handleMinecraftEvent({
              characterId,
              kind: 'discovery',
              summary: `You just stumbled onto a Minecraft village near (${Math.round(pos.x)}, ${Math.round(pos.z)})!`,
              saveMemoryFact: `${char.name} discovered a village near (${Math.round(pos.x)}, ${Math.round(pos.z)}) in Minecraft.`,
            });
          } else if (pos.y < 38 && Math.random() < 0.25) {
            session.lastEventReactionAt = now;
            this.emitWorldEvent(
              characterId,
              char.name,
              'discovery',
              `${char.name} is deep underground exploring caves (Y=${Math.round(pos.y)}).`
            );
            void conversationEngine.handleMinecraftEvent({
              characterId,
              kind: 'discovery',
              summary: `You're deep inside a dark cave at Y=${Math.round(pos.y)} with your friends.`,
            });
          }
        } catch {
          // ignore block scan error if chunk still loading
        }
      }
    }

    // 4. Execute movement / gathering / mining / shelter behavior
    if (session.busyTask) return;

    let effectiveOrder: MinecraftOrder = session.currentOrder;
    if (effectiveOrder === 'auto') {
      if (!settings.mcAutonomousAi) {
        effectiveOrder = 'follow';
      } else {
        const owner = this.findOwnerEntity(bot);
        if (owner && owner.position.distanceTo(pos) > 36) {
          effectiveOrder = 'follow';
        } else {
          const role = char.minecraftConfig.autonomyRole;
          effectiveOrder =
            role === 'gatherer'
              ? 'gather'
              : role === 'miner'
                ? 'mine'
                : role === 'builder'
                  ? 'shelter'
                  : 'explore';
        }
      }
    }

    try {
      if (effectiveOrder === 'stay') {
        return;
      }

      if (effectiveOrder === 'follow') {
        const owner = this.findOwnerEntity(bot);
        if (owner) {
          bot.pathfinder.setGoal(new goals.GoalFollow(owner, 3), true);
        } else if (!bot.pathfinder.isMoving()) {
          // Wander near spawn if owner is offline/away
          const tx = Math.round(pos.x + (Math.random() * 24 - 12));
          const tz = Math.round(pos.z + (Math.random() * 24 - 12));
          bot.pathfinder.setGoal(new goals.GoalNearXZ(tx, tz, 2));
        }
        return;
      }

      if (effectiveOrder === 'explore') {
        if (!bot.pathfinder.isMoving()) {
          const angle = Math.random() * Math.PI * 2;
          const dist = 16 + Math.random() * 22;
          const tx = Math.round(pos.x + Math.cos(angle) * dist);
          const tz = Math.round(pos.z + Math.sin(angle) * dist);
          bot.pathfinder.setGoal(new goals.GoalNearXZ(tx, tz, 2));
          this.updateBotActionLabel(characterId, 'Exploring terrain');
        }
        return;
      }

      if (effectiveOrder === 'gather') {
        const mcData = mcDataLoader(bot.version);
        const logIds = LOG_BLOCK_NAMES.map((n) => mcData.blocksByName[n]?.id).filter(
          (id): id is number => typeof id === 'number'
        );
        const logBlock = logIds.length > 0 ? bot.findBlock({ matching: logIds, maxDistance: 24 }) : null;
        if (logBlock) {
          session.busyTask = true;
          this.updateBotActionLabel(characterId, 'Chopping wood');
          try {
            await bot.pathfinder.goto(new goals.GoalGetToBlock(logBlock.position.x, logBlock.position.y, logBlock.position.z));
            const tool = bot.pathfinder.bestHarvestTool(logBlock);
            if (tool) await bot.equip(tool, 'hand');
            await bot.dig(logBlock);
          } catch {
            // ignore unreachable tree block
          } finally {
            session.busyTask = false;
          }
        } else if (!bot.pathfinder.isMoving()) {
          const tx = Math.round(pos.x + (Math.random() * 30 - 15));
          const tz = Math.round(pos.z + (Math.random() * 30 - 15));
          bot.pathfinder.setGoal(new goals.GoalNearXZ(tx, tz, 2));
          this.updateBotActionLabel(characterId, 'Looking for trees');
        }
        return;
      }

      if (effectiveOrder === 'mine') {
        const mcData = mcDataLoader(bot.version);
        const oreIds = ORE_BLOCK_NAMES.map((n) => mcData.blocksByName[n]?.id).filter(
          (id): id is number => typeof id === 'number'
        );
        const oreBlock = oreIds.length > 0 ? bot.findBlock({ matching: oreIds, maxDistance: 22 }) : null;
        if (oreBlock) {
          session.busyTask = true;
          this.updateBotActionLabel(characterId, `Mining ${oreBlock.name.replace(/_/g, ' ')}`);
          try {
            await bot.pathfinder.goto(new goals.GoalGetToBlock(oreBlock.position.x, oreBlock.position.y, oreBlock.position.z));
            const tool = bot.pathfinder.bestHarvestTool(oreBlock);
            if (tool) await bot.equip(tool, 'hand');
            await bot.dig(oreBlock);
          } catch {
            // ignore unreachable ore
          } finally {
            session.busyTask = false;
          }
        } else if (!bot.pathfinder.isMoving()) {
          const tx = Math.round(pos.x + (Math.random() * 24 - 12));
          const tz = Math.round(pos.z + (Math.random() * 24 - 12));
          bot.pathfinder.setGoal(new goals.GoalNearXZ(tx, tz, 2));
          this.updateBotActionLabel(characterId, 'Scouting for cave/ores');
        }
        return;
      }

      if (effectiveOrder === 'shelter') {
        const buildItem = bot.inventory.items().find((i) => SHELTER_ITEM_NAMES.has(i.name));
        if (!buildItem) {
          this.updateBotActionLabel(characterId, 'Looking for building blocks');
          if (!bot.pathfinder.isMoving()) {
            const tx = Math.round(pos.x + (Math.random() * 18 - 9));
            const tz = Math.round(pos.z + (Math.random() * 18 - 9));
            bot.pathfinder.setGoal(new goals.GoalNearXZ(tx, tz, 2));
          }
          return;
        }
        session.busyTask = true;
        this.updateBotActionLabel(characterId, 'Placing shelter wall');
        try {
          await bot.equip(buildItem, 'hand');
          const offset = pos.offset(2, 0, 0).floored();
          const groundBelow = bot.blockAt(offset.offset(0, -1, 0));
          const targetSpot = bot.blockAt(offset);
          if (groundBelow && targetSpot && targetSpot.name === 'air') {
            const baseBlock = groundBelow;
            await bot.pathfinder.goto(new goals.GoalNear(offset.x, offset.y, offset.z, 3));
            const Vec3 = baseBlock.position.constructor as new (x: number, y: number, z: number) => typeof baseBlock.position;
            await bot.placeBlock(baseBlock, new Vec3(0, 1, 0));
          }
        } catch {
          // ignore placement obstacle
        } finally {
          session.busyTask = false;
        }
      }
    } catch {
      session.busyTask = false;
    }
  }

  private updateBotActionLabel(characterId: string, currentAction: string): void {
    const existing = store.getCharacter(characterId);
    if (!existing || existing.minecraftRuntime.currentAction === currentAction) return;
    const updated = store.updateCharacterMinecraftRuntime(characterId, { currentAction });
    if (updated) eventBus.emit({ type: 'character_updated', payload: updated });

    const session = this.sessions.get(characterId);
    if (session && Date.now() - session.lastPresenceSyncAt >= 12_000) {
      session.lastPresenceSyncAt = Date.now();
      this.presenceSyncHandler?.(characterId);
    }
  }
}

export const minecraftSquadManager = new MinecraftSquadManager();
