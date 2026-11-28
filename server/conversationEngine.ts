import type {
  ActivityKind,
  CharacterProfile,
  ChatMessage,
  EmotionType,
  PresenceStatus,
} from '../shared/types.ts';
import { eventBus } from './eventBus.ts';
import { geminiRateManager } from './geminiRateManager.ts';
import { localCharacterEngine } from './localCharacterEngine.ts';
import { store } from './store.ts';

export interface DiscordBridge {
  isSquadActive: () => boolean;
  isBotOnline: (characterId: string) => boolean;
  isBotInVoice: (characterId: string) => boolean;
  sendTyping?: (characterId: string, channelId: string) => void;
  sendChannelMessage: (characterId: string, channelId: string, content: string) => Promise<void>;
  enqueueVoiceSpeech: (
    characterId: string,
    text: string,
    options?: { emotion?: EmotionType; deliveryCue?: string }
  ) => void;
  updatePresence: (characterId: string) => void;
}

export interface MinecraftBridge {
  isBotOnline: (characterId: string) => boolean;
  getWorldSummary: (characterId: string) => string | null;
  sendChat: (characterId: string, text: string) => void;
}

const MOOD_PRESETS: Record<
  string,
  Array<{ mood: string; activityType: ActivityKind; activityText: string; status: PresenceStatus }>
> = {
  berrybaked: [
    { mood: 'Cozy & snack-motivated', activityType: 'Playing', activityText: 'midnight bakery rush', status: 'online' },
    { mood: 'Hyped & chaotic-sweet', activityType: 'Listening', activityText: 'upbeat city-pop', status: 'online' },
    { mood: 'Sleepy pastry mode', activityType: 'Watching', activityText: 'rainy café ambience', status: 'idle' },
  ],
  vee: [
    { mood: 'Skeptical yet amused', activityType: 'Listening', activityText: 'modular synth sketches', status: 'online' },
    { mood: 'Dry-humored focus', activityType: 'Playing', activityText: 'terminal puzzle logic', status: 'dnd' },
    { mood: 'Quietly observant', activityType: 'Watching', activityText: 'old sci-fi reruns', status: 'online' },
  ],
  astro: [
    { mood: 'Starstruck & curious', activityType: 'Watching', activityText: 'deep sky telemetry', status: 'online' },
    { mood: 'Rabbit-hole mode', activityType: 'Playing', activityText: 'orbital sandbox', status: 'online' },
    { mood: 'Daydreaming', activityType: 'Listening', activityText: 'space ambient FM', status: 'idle' },
  ],
  shelly: [
    { mood: 'Relaxed & observant', activityType: 'Playing', activityText: 'tidepool co-op chill', status: 'idle' },
    { mood: 'Warm & grounded', activityType: 'Listening', activityText: 'acoustic ocean waves', status: 'online' },
    { mood: 'Night-owl calm', activityType: 'Watching', activityText: 'late-night harbor cam', status: 'online' },
  ],
};

function normalizeWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2)
  );
}

function isTooSimilar(candidate: string, recentTexts: string[]): boolean {
  const candWords = normalizeWords(candidate);
  if (candWords.size === 0) return true;

  for (const prev of recentTexts) {
    if (prev.trim().toLowerCase() === candidate.trim().toLowerCase()) {
      return true;
    }
    const prevWords = normalizeWords(prev);
    if (prevWords.size === 0) continue;
    let overlap = 0;
    for (const word of candWords) {
      if (prevWords.has(word)) overlap++;
    }
    const similarity = overlap / Math.max(candWords.size, prevWords.size);
    if (similarity >= 0.78) {
      return true;
    }
  }
  return false;
}

class ConversationEngine {
  private discordBridge: DiscordBridge | null = null;
  private minecraftBridge: MinecraftBridge | null = null;
  private lastReplyAtByChar = new Map<string, number>();
  private aiToAiTurnsByThread = new Map<string, number>();
  private autonomousTimer: ReturnType<typeof setInterval> | null = null;
  private isGeneratingSet = new Set<string>();

  registerDiscordBridge(bridge: DiscordBridge): void {
    this.discordBridge = bridge;
  }

  registerMinecraftBridge(bridge: MinecraftBridge): void {
    this.minecraftBridge = bridge;
  }

  startAutonomousLoop(): void {
    if (this.autonomousTimer) {
      clearInterval(this.autonomousTimer);
    }
    this.autonomousTimer = setInterval(() => {
      void this.tickAutonomous();
    }, 60_000);
  }

  stopAutonomousLoop(): void {
    if (this.autonomousTimer) {
      clearInterval(this.autonomousTimer);
      this.autonomousTimer = null;
    }
  }

  private lastAutonomousRunAt = 0;

  private async tickAutonomous(): Promise<void> {
    const settings = store.getSettings();
    if (!settings.autonomousEnabled) return;

    const intervalMs = Math.max(2, settings.autonomousIntervalMinutes) * 60_000;
    if (Date.now() - this.lastAutonomousRunAt < intervalMs) return;

    if (!geminiRateManager.hasHeadroomForAutonomous()) {
      return;
    }

    const candidates = store
      .getCharacters()
      .filter((c) => c.personality.autonomousEnabled);
    if (candidates.length === 0) return;

    const currentTurns = this.aiToAiTurnsByThread.get('group-lounge') ?? 0;
    if (currentTurns >= settings.maxAiToAiTurns) {
      const moodChar = candidates[Math.floor(Math.random() * candidates.length)];
      this.rotateCharacterMood(moodChar);
      this.lastAutonomousRunAt = Date.now();
      return;
    }

    const chosen = candidates[Math.floor(Math.random() * candidates.length)];
    this.lastAutonomousRunAt = Date.now();
    this.rotateCharacterMood(chosen);

    try {
      const chosenInVoice = Boolean(
        this.discordBridge?.isSquadActive() && this.discordBridge.isBotInVoice(chosen.id)
      );
      const vcFriends = chosenInVoice
        ? candidates.filter((c) => c.id !== chosen.id && this.discordBridge?.isBotInVoice(c.id))
        : [];
      const batchTargets =
        chosenInVoice && vcFriends.length > 0 && settings.maxAiToAiTurns > 0
          ? [chosen, vcFriends[Math.floor(Math.random() * vcFriends.length)]]
          : [chosen];

      const generatedTurns =
        batchTargets.length >= 2
          ? await this.generateSquadBatch({
              threadId: 'group-lounge',
              characters: batchTargets,
              source: 'autonomous',
              priority: 'low',
              modelOverride: 'gemini-3.1-flash-lite',
              extraDirective: `${batchTargets[0].name} starts a brief, natural hangout topic with the squad, and ${batchTargets[1].name} replies naturally in character (1 short spoken sentence each). Do NOT repeat recent messages.`,
            })
          : (
              await this.generateReply({
                threadId: 'group-lounge',
                characterId: chosen.id,
                source: 'autonomous',
                priority: 'low',
                modelOverride: 'gemini-3.1-flash-lite',
                extraDirective:
                  'Start a brief, natural, unforced conversation topic or casual observation with the group based on your mood, interests, or a memory. Do NOT repeat recent messages.',
              })
            )
            ? [store.getMessages('group-lounge', 1)[0]].filter(Boolean)
            : [];

      if (generatedTurns.length > 0) {
        this.aiToAiTurnsByThread.set('group-lounge', currentTurns + generatedTurns.length);
      }

      for (const turnMsg of generatedTurns) {
        if (!turnMsg) continue;
        if (this.minecraftBridge?.isBotOnline(turnMsg.speakerId)) {
          this.minecraftBridge.sendChat(turnMsg.speakerId, turnMsg.content);
        }
        if (this.discordBridge?.isSquadActive() && this.discordBridge.isBotOnline(turnMsg.speakerId)) {
          if (settings.primaryTextChannelId) {
            await this.discordBridge
              .sendChannelMessage(turnMsg.speakerId, settings.primaryTextChannelId, turnMsg.content)
              .catch(() => {});
          }
          if (
            this.discordBridge.isBotInVoice(turnMsg.speakerId) &&
            (settings.speakDiscordTextReplies || settings.autoJoinVoice)
          ) {
            this.discordBridge.enqueueVoiceSpeech(
              turnMsg.speakerId,
              turnMsg.spokenText || turnMsg.content,
              {
                emotion: turnMsg.emotion,
                deliveryCue: turnMsg.deliveryCue,
              }
            );
          }
        }
      }
    } catch (err) {
      console.warn('[Autonomous] Skipped autonomous beat:', err instanceof Error ? err.message : err);
    }
  }

  rotateCharacterMood(character: CharacterProfile): void {
    const presets = MOOD_PRESETS[character.id];
    if (!presets || presets.length === 0) return;
    const next = presets[Math.floor(Math.random() * presets.length)];
    const updated = store.updateCharacter(character.id, (prev) => ({
      ...prev,
      mood: {
        currentMood: next.mood,
        activityType: next.activityType,
        activityText: next.activityText,
        presenceStatus: next.status,
      },
    }));
    if (updated) {
      eventBus.emit({ type: 'character_updated', payload: updated });
      this.discordBridge?.updatePresence(updated.id);
    }
  }

  private buildSystemPrompt(character: CharacterProfile, threadKind: 'group' | 'dm'): string {
    const memories = store
      .getMemories(character.id)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.importance - a.importance)
      .slice(0, 14);

    const memoryBlock =
      memories.length > 0
        ? memories.map((m) => `- [${m.category}] ${m.fact}`).join('\n')
        : '- No saved memories yet.';

    const allChars = store.getCharacters();
    const others = allChars
      .filter((c) => c.id !== character.id)
      .map((c) => `${c.name} (${c.mood.currentMood})`)
      .join(', ');

    const styleGuidance =
      character.modelConfig.responseStyle === 'concise'
        ? 'Keep your response ultra-tight: 1-2 short punchy sentences.'
        : character.modelConfig.responseStyle === 'expressive'
          ? 'Keep your response natural and vivid in 2-4 conversational sentences.'
          : 'Keep your response natural like a real Discord friend: 1-3 sentences.';

    const mcSummary = this.minecraftBridge?.getWorldSummary(character.id);

    return [
      `You are ${character.name}.`,
      `Tagline: ${character.tagline}`,
      `Bio: ${character.bio}`,
      `Core Personality: ${character.personality.systemPrompt}`,
      `Humor Style: ${character.personality.humorStyle}`,
      `Speech Quirks: ${character.personality.quirks}`,
      `Example Voice: "${character.personality.exampleDialogue}"`,
      `Interests: ${character.personality.interests.join(', ')}`,
      `Current Mood: ${character.mood.currentMood} (currently ${character.mood.activityType.toLowerCase()}: ${character.mood.activityText})`,
      mcSummary ? `Live Minecraft World State:\n${mcSummary}` : '',
      threadKind === 'group'
        ? `Friends in this group hangout: ${others || 'none'}. Talk naturally with your friends and the user—tease each other, disagree playfully, share hot takes, and react organically.`
        : 'You are in a private 1-on-1 chat with your close friend (the user).',
      `Your private persistent memories:\n${memoryBlock}`,
      `Rules:\n1. Stay completely in character as ${character.name}. NEVER say you are an AI assistant, never ask "How can I help you today?", and never sound like four polite customer-service bots taking turns.\n2. Talk like real close friends hanging out on Discord/Minecraft: have opinions, banter with the others by name, laugh off chaos, and make your own suggestions.\n3. ${styleGuidance}\n4. Do NOT repeat phrases you or others just said.\n5. Output JSON matching the schema:\n   - "reply": the exact clean text message to post in Discord/chat (NO "${character.name}:" prefix, NO stage tags).\n   - "emotion": choose the most authentic emotion from: neutral, happiness, excitement, sadness, anger, fear, confusion, surprise, sarcasm.\n   - "deliveryCue": a vivid 3-8 word voice-acting cue (e.g., "deadpan dry amusement", "gasp of genuine shock", "trembling nervous whisper", "warm teasing laugh").\n   - "spokenText": the same wording to speak aloud in voice chat, optionally including <laugh>, <gasp>, or <breath> where truly natural.`,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  private buildGroupCharacterDossier(character: CharacterProfile): {
    responseStyleLabel: string;
    dossier: string;
  } {
    const memories = store
      .getMemories(character.id)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.importance - a.importance)
      .slice(0, 10);

    const memoryBlock =
      memories.length > 0
        ? memories.map((m) => `  - [${m.category}] ${m.fact}`).join('\n')
        : '  - (No private memories saved yet.)';

    const styleRule =
      character.modelConfig.responseStyle === 'concise'
        ? '1 short punchy sentence (concise)'
        : character.modelConfig.responseStyle === 'expressive'
          ? '2-3 vivid conversational sentences (expressive)'
          : '1-2 natural Discord sentences (balanced)';

    const mcSummary = this.minecraftBridge?.getWorldSummary(character.id);

    const dossier = [
      `=== CHARACTER DOSSIER: ${character.name} (characterId: "${character.id}") ===`,
      `Identity & Opinions: ${character.tagline} — ${character.personality.systemPrompt}`,
      `Humor & Worldview: ${character.personality.humorStyle}`,
      `Speech Cadence & Quirks: ${character.personality.quirks}`,
      `Signature Voice Sample: "${character.personality.exampleDialogue}"`,
      `Personal Obsessions / Interests: ${character.personality.interests.join(', ')}`,
      `Current Mood: ${character.mood.currentMood} (${character.mood.activityType.toLowerCase()}: ${character.mood.activityText})`,
      `Response Length Target: ${styleRule}`,
      mcSummary ? `${character.name}'s Minecraft Status: ${mcSummary}` : '',
      `[PRIVATE MEMORIES — ONLY ${character.name.toUpperCase()} KNOWS THESE]:\n${memoryBlock}`,
    ]
      .filter(Boolean)
      .join('\n');

    return {
      responseStyleLabel: styleRule,
      dossier,
    };
  }

  async generateReply(params: {
    threadId: string;
    characterId: string;
    source: 'dashboard' | 'discord' | 'autonomous';
    priority?: 'high' | 'low';
    modelOverride?: string;
    extraDirective?: string;
    replaceMessageId?: string;
  }): Promise<ChatMessage | null> {
    const character = store.getCharacter(params.characterId);
    const thread = store.getThread(params.threadId);
    if (!character || !thread) {
      throw new Error('Character or chat thread not found.');
    }

    const lockKey = `${params.threadId}:${params.characterId}`;
    if (this.isGeneratingSet.has(lockKey)) {
      return null;
    }
    this.isGeneratingSet.add(lockKey);

    try {
      const history = store.getMessages(params.threadId, 18);
      const recentCharTexts = history
        .filter((m) => m.speakerId === character.id)
        .slice(-5)
        .map((m) => m.content);

      const transcript = history
        .map((m) => `${m.speakerName}: ${m.content}`)
        .join('\n');

      const prompt = [
        transcript ? `Recent conversation:\n${transcript}` : 'The chat is currently quiet.',
        params.extraDirective
          ? `Context cue: ${params.extraDirective}`
          : `Reply naturally as ${character.name} to what was just said, matching your honest emotional reaction.`,
      ].join('\n\n');

      const generated = await geminiRateManager.generateEmotionalReply({
        modelId: params.modelOverride || character.modelConfig.modelId || 'gemini-4-hydrogen',
        systemInstruction: this.buildSystemPrompt(character, thread.kind),
        prompt,
        priority: params.priority ?? 'high',
        characterId: character.id,
      });

      const cleaned = generated.reply
        .replace(new RegExp(`^${character.name}\\s*:\\s*`, 'i'), '')
        .trim();

      if (isTooSimilar(cleaned, recentCharTexts) && !params.replaceMessageId) {
        return null;
      }

      this.lastReplyAtByChar.set(character.id, Date.now());

      if (params.replaceMessageId) {
        const updated = store.updateMessage(params.replaceMessageId, cleaned, {
          emotion: generated.emotion,
          deliveryCue: generated.deliveryCue,
          spokenText: generated.spokenText,
        });
        if (updated) {
          eventBus.emit({ type: 'message_updated', payload: updated });
        }
        return updated;
      }

      const saved = store.addMessage({
        id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        threadId: params.threadId,
        speakerId: character.id,
        speakerName: character.name,
        speakerType: 'character',
        source: params.source,
        content: cleaned,
        emotion: generated.emotion,
        deliveryCue: generated.deliveryCue,
        spokenText: generated.spokenText,
        moodAtTime: character.mood.currentMood,
        createdAt: new Date().toISOString(),
      });

      eventBus.emit({ type: 'message_created', payload: saved });
      return saved;
    } finally {
      this.isGeneratingSet.delete(lockKey);
    }
  }

  /**
   * Generates sequential, in-character replies for 2-4 characters in ONE Gemini API call.
   */
  private async generateSquadBatch(params: {
    threadId: string;
    characters: CharacterProfile[];
    source: 'dashboard' | 'discord' | 'autonomous';
    priority?: 'high' | 'low';
    modelOverride?: string;
    extraDirective?: string;
  }): Promise<ChatMessage[]> {
    if (params.characters.length === 0) return [];
    if (params.characters.length === 1) {
      const single = await this.generateReply({
        threadId: params.threadId,
        characterId: params.characters[0].id,
        source: params.source,
        priority: params.priority,
        modelOverride: params.modelOverride,
        extraDirective: params.extraDirective,
      });
      return single ? [single] : [];
    }

    const history = store.getMessages(params.threadId, 18);
    const transcript = history.map((m) => `${m.speakerName}: ${m.content}`).join('\n');
    const orderedRoster = params.characters.map((c) => `${c.name} ("${c.id}")`).join(' -> ');
    const prompt = [
      transcript ? `Recent conversation:\n${transcript}` : 'The chat is currently quiet.',
      `Ordered speakers for this turn: ${orderedRoster}`,
      params.extraDirective ||
        'Generate one independent in-character turn per speaker listed above. Let each friend react through their own personality, private memories, and opinions (tease, disagree, or geek out rather than agreeing automatically).',
    ].join('\n\n');

    const charBundles = params.characters.map((c) => {
      const built = this.buildGroupCharacterDossier(c);
      return {
        id: c.id,
        name: c.name,
        responseStyleLabel: built.responseStyleLabel,
        personaDossier: built.dossier,
      };
    });

    const turns = await geminiRateManager.generateSquadBatchReply({
      modelId: params.modelOverride || params.characters[0].modelConfig.modelId || 'gemini-4-hydrogen',
      characters: charBundles,
      prompt,
      priority: params.priority ?? 'high',
    });

    const savedMessages: ChatMessage[] = [];
    for (const turn of turns) {
      const char = store.getCharacter(turn.characterId);
      if (!char) continue;
      const cleaned = turn.reply
        .replace(new RegExp(`^${char.name}\\s*:\\s*`, 'i'), '')
        .trim();
      if (!cleaned) continue;

      const recentCharTexts = history
        .filter((m) => m.speakerId === char.id)
        .slice(-5)
        .map((m) => m.content);
      if (isTooSimilar(cleaned, recentCharTexts)) {
        continue;
      }

      this.lastReplyAtByChar.set(char.id, Date.now());
      const saved = store.addMessage({
        id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        threadId: params.threadId,
        speakerId: char.id,
        speakerName: char.name,
        speakerType: 'character',
        source: params.source,
        content: cleaned,
        emotion: turn.emotion,
        deliveryCue: turn.deliveryCue,
        spokenText: turn.spokenText,
        moodAtTime: char.mood.currentMood,
        createdAt: new Date().toISOString(),
      });
      eventBus.emit({ type: 'message_created', payload: saved });
      savedMessages.push(saved);
    }

    return savedMessages;
  }

  async extractMemoriesForCharacter(characterId: string, threadId = 'group-lounge'): Promise<number> {
    const character = store.getCharacter(characterId);
    if (!character) return 0;

    const history = store.getMessages(threadId, 16);
    if (history.length < 3) return 0;

    const transcript = history.map((m) => `${m.speakerName}: ${m.content}`).join('\n');
    const existingFacts = store.getMemories(characterId).map((m) => m.fact);

    const extracted = await geminiRateManager.extractMemories({
      modelId: 'gemini-3.1-flash-lite',
      characterId,
      characterName: character.name,
      transcript,
      existingFacts,
    });

    const now = new Date().toISOString();
    let added = 0;
    for (const item of extracted) {
      const duplicate = existingFacts.some(
        (f) => f.toLowerCase() === item.fact.toLowerCase()
      );
      if (!duplicate) {
        store.addMemory({
          id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          characterId,
          fact: item.fact,
          category: item.category,
          importance: item.importance,
          source: 'auto',
          pinned: false,
          createdAt: now,
          updatedAt: now,
        });
        added++;
      }
    }

    if (added > 0) {
      eventBus.emit({
        type: 'notice',
        payload: {
          level: 'info',
          message: `${character.name} remembered ${added} new detail${added > 1 ? 's' : ''}.`,
        },
      });
    }
    return added;
  }

  private pickRespondersForText(
    text: string,
    participantIds: string[],
    excludeIds: string[] = [],
    desiredCount?: number
  ): CharacterProfile[] {
    const all = store
      .getCharacters()
      .filter((c) => participantIds.includes(c.id) && !excludeIds.includes(c.id));

    const settings = store.getSettings();
    const cooldownMs = Math.max(2, settings.minReplyCooldownSec) * 1000;
    return localCharacterEngine.pickBestResponders({
      text,
      candidates: all,
      lastReplyAtByChar: this.lastReplyAtByChar,
      cooldownMs,
      desiredCount,
    });
  }

  async handleDashboardMessage(params: {
    threadId: string;
    content: string;
    targetCharacterId?: string;
    alsoSendToDiscord?: boolean;
  }): Promise<{ userMessage: ChatMessage; replies: ChatMessage[]; errors: string[] }> {
    const thread = store.getThread(params.threadId);
    if (!thread) {
      throw new Error('Thread not found.');
    }

    const userMessage = store.addMessage({
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      threadId: params.threadId,
      speakerId: 'user',
      speakerName: 'You',
      speakerType: 'user',
      source: 'dashboard',
      content: params.content.trim(),
      createdAt: new Date().toISOString(),
    });

    eventBus.emit({ type: 'message_created', payload: userMessage });
    this.aiToAiTurnsByThread.set(params.threadId, 0);

    const targets = params.targetCharacterId
      ? store.getCharacters().filter((c) => c.id === params.targetCharacterId)
      : thread.kind === 'dm'
        ? store.getCharacters().filter((c) => thread.participantIds.includes(c.id))
        : this.pickRespondersForText(params.content, thread.participantIds);

    localCharacterEngine.updateMoodsLocally(
      params.content,
      targets.map((t) => t.id)
    );
    localCharacterEngine.extractMemoriesLocally(
      thread.participantIds,
      'You',
      params.content
    );

    const replies: ChatMessage[] = [];
    const errors: string[] = [];
    const settings = store.getSettings();

    try {
      const batch = await this.generateSquadBatch({
        threadId: params.threadId,
        characters: targets,
        source: 'dashboard',
        priority: 'high',
      });
      for (const reply of batch) {
        replies.push(reply);
        if (
          params.alsoSendToDiscord &&
          thread.kind === 'group' &&
          this.discordBridge?.isSquadActive() &&
          this.discordBridge.isBotOnline(reply.speakerId) &&
          settings.primaryTextChannelId
        ) {
          await this.discordBridge.sendChannelMessage(
            reply.speakerId,
            settings.primaryTextChannelId,
            reply.content
          );
          if (settings.speakDiscordTextReplies && this.discordBridge.isBotInVoice(reply.speakerId)) {
            this.discordBridge.enqueueVoiceSpeech(reply.speakerId, reply.spokenText || reply.content, {
              emotion: reply.emotion,
              deliveryCue: reply.deliveryCue,
            });
          }
        }
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }

    return { userMessage, replies, errors };
  }

  async handleDiscordInboundMessage(params: {
    channelId: string;
    authorId: string;
    authorName: string;
    isSquadBot: boolean;
    squadBotCharacterId?: string;
    isDirectMessage?: boolean;
    directCharacterId?: string;
    content: string;
    mentionedCharacterIds: string[];
    viaVoiceCall?: boolean;
  }): Promise<void> {
    const settings = store.getSettings();
    if (!params.content.trim()) return;

    const threadId =
      params.isDirectMessage && params.directCharacterId
        ? `dm-${params.directCharacterId}`
        : 'group-lounge';

    if (!params.isSquadBot) {
      // Human spoke in Discord (text or voice call)
      this.aiToAiTurnsByThread.set(threadId, 0);

      const userMsg = store.addMessage({
        id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        threadId,
        speakerId: 'user',
        speakerName: params.authorName,
        speakerType: 'user',
        source: 'discord',
        content: params.content.trim(),
        createdAt: new Date().toISOString(),
      });
      eventBus.emit({ type: 'message_created', payload: userMsg });

      const onlineIds = store
        .getCharacters()
        .filter((c) => this.discordBridge?.isBotOnline(c.id))
        .map((c) => c.id);

      let responders: CharacterProfile[];
      if (params.isDirectMessage && params.directCharacterId) {
        responders = store
          .getCharacters()
          .filter((c) => c.id === params.directCharacterId && onlineIds.includes(c.id));
      } else if (params.mentionedCharacterIds.length > 0) {
        responders = store
          .getCharacters()
          .filter((c) => params.mentionedCharacterIds.includes(c.id) && onlineIds.includes(c.id));
      } else if (params.viaVoiceCall) {
        const inVoiceIds = onlineIds.filter((id) => this.discordBridge?.isBotInVoice(id));
        const poolIds = inVoiceIds.length > 0 ? inVoiceIds : onlineIds;
        responders = this.pickRespondersForText(
          params.content,
          poolIds,
          [],
          poolIds.length >= 2 && settings.maxAiToAiTurns > 0 ? 2 : 1
        );
      } else {
        responders = this.pickRespondersForText(params.content, onlineIds);
      }

      // 0-API local mood + local memory updates
      localCharacterEngine.updateMoodsLocally(params.content, onlineIds);
      localCharacterEngine.extractMemoriesLocally(
        responders.length > 0 ? responders.map((r) => r.id) : onlineIds,
        params.authorName,
        params.content
      );

      for (const responder of responders) {
        if (params.channelId) {
          this.discordBridge?.sendTyping?.(responder.id, params.channelId);
        }
      }

      try {
        // Batches 2+ friends (including voice call banter!) into ONE Gemini API request
        const replies = await this.generateSquadBatch({
          threadId,
          characters: responders,
          source: 'discord',
          priority: 'high',
          extraDirective: params.viaVoiceCall
            ? `${params.authorName} just spoke out loud in Discord voice chat: "${params.content}". Reply naturally out loud like friends on a call (keep each line crisp and conversational, and if 2 of you reply, let the second friend react/banter back to the first).`
            : undefined,
        });

        for (const reply of replies) {
          if (!this.discordBridge?.isBotOnline(reply.speakerId)) continue;
          if (params.channelId) {
            await this.discordBridge.sendChannelMessage(
              reply.speakerId,
              params.channelId,
              reply.content
            );
          }
          store.updateCharacterRuntime(reply.speakerId, { lastError: null });
          if (
            (params.viaVoiceCall || settings.speakDiscordTextReplies) &&
            this.discordBridge.isBotInVoice(reply.speakerId)
          ) {
            this.discordBridge.enqueueVoiceSpeech(
              reply.speakerId,
              reply.spokenText || reply.content,
              {
                emotion: reply.emotion,
                deliveryCue: reply.deliveryCue,
              }
            );
          }
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        console.error('[DiscordReply] Squad reply failed:', err);
        for (const responder of responders) {
          const updated = store.updateCharacterRuntime(responder.id, {
            lastError: `Discord reply error: ${errMsg}`,
          });
          if (updated) eventBus.emit({ type: 'character_updated', payload: updated });
        }
        eventBus.emit({
          type: 'notice',
          payload: { level: 'error', message: `Discord reply failed: ${errMsg}` },
        });
      }
      return;
    }

    // One of our own squad bots spoke in Discord — allow limited bot-to-bot follow-up
    const currentTurns = this.aiToAiTurnsByThread.get('group-lounge') ?? 0;
    if (currentTurns >= settings.maxAiToAiTurns) {
      return;
    }
    if (!geminiRateManager.hasHeadroomForAutonomous()) {
      return;
    }

    const onlineIds = store
      .getCharacters()
      .filter((c) => this.discordBridge?.isBotOnline(c.id))
      .map((c) => c.id);

    const candidates = this.pickRespondersForText(
      params.content,
      onlineIds,
      params.squadBotCharacterId ? [params.squadBotCharacterId] : []
    );

    if (candidates.length === 0) return;

    const namedDirectly = candidates.some((c) =>
      params.content.toLowerCase().includes(c.name.toLowerCase())
    );
    const inVoiceTogether = candidates.some((c) => this.discordBridge?.isBotInVoice(c.id));
    const chimeProbability = inVoiceTogether ? 0.65 : 0.45;
    if (!namedDirectly && Math.random() > chimeProbability) {
      return;
    }

    const nextFriend = candidates[0];
    this.aiToAiTurnsByThread.set('group-lounge', currentTurns + 1);

    try {
      if (params.channelId) {
        this.discordBridge?.sendTyping?.(nextFriend.id, params.channelId);
      }

      const reply = await this.generateReply({
        threadId: 'group-lounge',
        characterId: nextFriend.id,
        source: 'discord',
        priority: 'low',
        extraDirective: `Your friend ${params.authorName} just said "${params.content}". Respond briefly and naturally to them with genuine emotion.`,
      });
      if (reply && this.discordBridge?.isBotOnline(nextFriend.id)) {
        if (params.channelId) {
          await this.discordBridge.sendChannelMessage(nextFriend.id, params.channelId, reply.content);
        }
        if (settings.speakDiscordTextReplies && this.discordBridge.isBotInVoice(nextFriend.id)) {
          this.discordBridge.enqueueVoiceSpeech(nextFriend.id, reply.spokenText || reply.content, {
            emotion: reply.emotion,
            deliveryCue: reply.deliveryCue,
          });
        }
      }
    } catch (err) {
      console.warn(`[BotToBot] Skipped follow-up:`, err instanceof Error ? err.message : err);
    }
  }

  async handleMinecraftEvent(params: {
    characterId: string;
    kind: 'join' | 'discovery' | 'danger' | 'build' | 'action';
    summary: string;
    saveMemoryFact?: string;
    urgent?: boolean;
  }): Promise<void> {
    const char = store.getCharacter(params.characterId);
    if (!char) return;
    const settings = store.getSettings();

    if (params.saveMemoryFact) {
      const existing = store.getMemories(char.id);
      const duplicate = existing.some(
        (m) => m.fact.toLowerCase() === params.saveMemoryFact!.toLowerCase()
      );
      if (!duplicate) {
        const now = new Date().toISOString();
        store.addMemory({
          id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          characterId: char.id,
          fact: params.saveMemoryFact,
          category: 'shared_event',
          importance: params.urgent ? 4 : 3,
          source: 'auto',
          pinned: false,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    if (!geminiRateManager.hasHeadroomForAutonomous() && !params.urgent) {
      return;
    }

    try {
      const reply = await this.generateReply({
        threadId: 'group-lounge',
        characterId: char.id,
        source: 'autonomous',
        priority: params.urgent ? 'high' : 'low',
        extraDirective: `[Minecraft World Event] ${params.summary}. React briefly like a friend playing Minecraft together (you can suggest what to do next or tease your teammates). Keep it to 1-2 short natural sentences.`,
      });
      if (!reply) return;

      this.minecraftBridge?.sendChat(char.id, reply.content);

      if (
        this.discordBridge?.isSquadActive() &&
        this.discordBridge.isBotOnline(char.id)
      ) {
        if (settings.primaryTextChannelId) {
          await this.discordBridge
            .sendChannelMessage(char.id, settings.primaryTextChannelId, `[Minecraft] ${reply.content}`)
            .catch(() => {});
        }
        if (settings.speakDiscordTextReplies && this.discordBridge.isBotInVoice(char.id)) {
          this.discordBridge.enqueueVoiceSpeech(char.id, reply.spokenText || reply.content, {
            emotion: reply.emotion,
            deliveryCue: reply.deliveryCue,
          });
        }
      }
    } catch (err) {
      console.warn('[MinecraftEvent] Reaction skipped:', err instanceof Error ? err.message : err);
    }
  }

  async handleMinecraftPlayerChat(params: {
    senderName: string;
    message: string;
    mentionedCharacterIds: string[];
  }): Promise<void> {
    if (!params.message.trim()) return;
    const settings = store.getSettings();

    const userMsg = store.addMessage({
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      threadId: 'group-lounge',
      speakerId: 'user',
      speakerName: `${params.senderName} [MC]`,
      speakerType: 'user',
      source: 'discord',
      content: params.message.trim(),
      createdAt: new Date().toISOString(),
    });
    eventBus.emit({ type: 'message_created', payload: userMsg });
    this.aiToAiTurnsByThread.set('group-lounge', 0);

    const mcOnlineIds = store
      .getCharacters()
      .filter((c) => this.minecraftBridge?.isBotOnline(c.id))
      .map((c) => c.id);

    const targets =
      params.mentionedCharacterIds.length > 0
        ? store
            .getCharacters()
            .filter((c) => params.mentionedCharacterIds.includes(c.id) && mcOnlineIds.includes(c.id))
        : this.pickRespondersForText(params.message, mcOnlineIds);

    localCharacterEngine.updateMoodsLocally(params.message, mcOnlineIds);
    localCharacterEngine.extractMemoriesLocally(
      targets.length > 0 ? targets.map((t) => t.id) : mcOnlineIds,
      `${params.senderName} [MC]`,
      params.message
    );

    try {
      const replies = await this.generateSquadBatch({
        threadId: 'group-lounge',
        characters: targets,
        source: 'discord',
        priority: 'high',
        extraDirective: `${params.senderName} just chatted in Minecraft: "${params.message}". Reply naturally in character (keep each line short so it fits Minecraft chat cleanly).`,
      });

      for (const reply of replies) {
        this.minecraftBridge?.sendChat(reply.speakerId, reply.content);

        if (this.discordBridge?.isSquadActive() && this.discordBridge.isBotOnline(reply.speakerId)) {
          if (settings.primaryTextChannelId) {
            await this.discordBridge
              .sendChannelMessage(
                reply.speakerId,
                settings.primaryTextChannelId,
                `[Minecraft] ${reply.content}`
              )
              .catch(() => {});
          }
          if (settings.speakDiscordTextReplies && this.discordBridge.isBotInVoice(reply.speakerId)) {
            this.discordBridge.enqueueVoiceSpeech(
              reply.speakerId,
              reply.spokenText || reply.content,
              {
                emotion: reply.emotion,
                deliveryCue: reply.deliveryCue,
              }
            );
          }
        }
      }
    } catch (err) {
      console.warn('[MinecraftChat] Reply skipped:', err instanceof Error ? err.message : err);
    }
  }
}

export const conversationEngine = new ConversationEngine();
