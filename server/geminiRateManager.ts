import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type {
  EmotionType,
  GeminiPrebuiltVoice,
  MemoryCategory,
  QuotaEvent,
  QuotaTelemetry,
} from '../shared/types.ts';
import { eventBus } from './eventBus.ts';
import { store } from './store.ts';

type Priority = 'high' | 'low';

export type GeminiErrorKind =
  | 'rate_limit'
  | 'transient_error'
  | 'model_unavailable'
  | 'auth_or_invalid'
  | 'unknown';

interface QueuedTask<T> {
  id: string;
  priority: Priority;
  modelId: string;
  characterId?: string;
  createdAt: number;
  maxQueueWaitMs: number;
  run: (ai: GoogleGenAI) => Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

export interface EmotionalReplyOutput {
  reply: string;
  emotion: EmotionType;
  deliveryCue: string;
  spokenText: string;
}

export interface SquadBatchCharacterInput {
  id: string;
  name: string;
  responseStyleLabel: string;
  personaDossier: string;
}

const VALID_EMOTIONS = new Set<EmotionType>([
  'neutral',
  'happiness',
  'excitement',
  'sadness',
  'anger',
  'fear',
  'confusion',
  'surprise',
  'sarcasm',
]);

function extractHttpStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const anyErr = err as { status?: unknown; code?: unknown; response?: { status?: unknown } };
  const raw = anyErr.status ?? anyErr.code ?? anyErr.response?.status;
  return typeof raw === 'number' ? raw : null;
}

export function classifyGeminiError(err: unknown): { kind: GeminiErrorKind; message: string } {
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();
  const status = extractHttpStatus(err);

  // 1. Model unavailability (dead/unsupported/deprecated model ID) -> fail over immediately & cache unavailable
  if (
    status === 404 ||
    message.includes('NOT_FOUND') ||
    lower.includes('is not found for api version') ||
    lower.includes('not supported for generatecontent') ||
    lower.includes('model is deprecated') ||
    lower.includes('model has been retired') ||
    lower.includes('unknown model')
  ) {
    return { kind: 'model_unavailable', message };
  }

  // 2. Auth or bad argument errors -> fail fast, NEVER failover or retry
  if (
    status === 401 ||
    status === 403 ||
    message.includes('PERMISSION_DENIED') ||
    message.includes('UNAUTHENTICATED') ||
    message.includes('API_KEY_INVALID') ||
    lower.includes('api key not valid') ||
    (status === 400 && !lower.includes('model')) ||
    message.includes('INVALID_ARGUMENT')
  ) {
    return { kind: 'auth_or_invalid', message };
  }

  // 3. Rate limit / quota exhaustion -> key rotation or exponential cooldown on that model
  if (
    status === 429 ||
    message.includes('RESOURCE_EXHAUSTED') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('quota exceeded') ||
    lower.includes('exceeded your current quota')
  ) {
    return { kind: 'rate_limit', message };
  }

  // 4. Temporary server demand / network issues -> short transient cooldown, failover once
  if (
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    message.includes('UNAVAILABLE') ||
    message.includes('DEADLINE_EXCEEDED') ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('temporarily unavailable') ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('fetch failed')
  ) {
    return { kind: 'transient_error', message };
  }

  return { kind: 'unknown', message };
}

class GeminiRateManager {
  private timestampsByModel = new Map<string, number[]>();
  private rpdCountByModel = new Map<string, number>();
  private backoffUntilByModel = new Map<string, number>();
  private transientCooldownByModel = new Map<string, number>();
  private unavailableUntilByModel = new Map<string, number>();
  private consecutive429ByModel = new Map<string, number>();
  private rpdDate = new Date().toISOString().slice(0, 10);
  private backoffReason: string | null = null;
  private last429At: string | null = null;
  private lastError: string | null = null;
  private recentEvents: QuotaEvent[] = [];
  private queue: QueuedTask<unknown>[] = [];
  private processing = false;
  private keyCursor = 0;

  private getApiKeys(): string[] {
    const keys: string[] = [];
    const pushKey = (raw?: string) => {
      const k = raw?.trim();
      if (k && k !== 'MY_GEMINI_API_KEY' && !keys.includes(k)) {
        keys.push(k);
      }
    };

    pushKey(process.env.GEMINI_API_KEY);
    if (process.env.GEMINI_API_KEYS) {
      for (const part of process.env.GEMINI_API_KEYS.split(',')) {
        pushKey(part);
      }
    }
    for (let i = 2; i <= 6; i++) {
      pushKey(process.env[`GEMINI_API_KEY_${i}`]);
    }
    return keys;
  }

  private getClient(): GoogleGenAI | null {
    const keys = this.getApiKeys();
    if (keys.length === 0) {
      return null;
    }
    const apiKey = keys[this.keyCursor % keys.length];
    return new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }

  private rotateKeyOnLimit(): boolean {
    const keys = this.getApiKeys();
    if (keys.length <= 1) return false;
    this.keyCursor = (this.keyCursor + 1) % keys.length;
    return true;
  }

  private pushEvent(
    level: QuotaEvent['level'],
    message: string,
    modelId?: string,
    characterId?: string
  ): void {
    this.recentEvents.unshift({
      id: `qe-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      level,
      message,
      modelId,
      characterId,
    });
    if (this.recentEvents.length > 25) {
      this.recentEvents = this.recentEvents.slice(0, 25);
    }
    eventBus.emit({ type: 'quota_updated', payload: this.getTelemetry() });
  }

  private pruneAndRollDay(): void {
    const now = Date.now();
    for (const [modelId, list] of this.timestampsByModel.entries()) {
      const filtered = list.filter((ts) => now - ts < 60_000);
      this.timestampsByModel.set(modelId, filtered);
    }
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.rpdDate) {
      this.rpdDate = today;
      this.rpdCountByModel.clear();
    }
    for (const [modelId, until] of this.backoffUntilByModel.entries()) {
      if (now >= until) {
        this.backoffUntilByModel.delete(modelId);
      }
    }
    for (const [modelId, until] of this.transientCooldownByModel.entries()) {
      if (now >= until) {
        this.transientCooldownByModel.delete(modelId);
      }
    }
    for (const [modelId, until] of this.unavailableUntilByModel.entries()) {
      if (now >= until) {
        this.unavailableUntilByModel.delete(modelId);
      }
    }
    if (this.backoffUntilByModel.size === 0) {
      this.backoffReason = null;
    }
  }

  private getModelLimits(modelId: string): { rpmLimit: number; rpdLimit: number } {
    const models = store.getModels();
    const found =
      models.find((m) => m.id === modelId) ??
      models.find((m) => m.id === 'gemini-4-hydrogen') ??
      models[0];
    return {
      rpmLimit: found?.rpmLimit ?? 15,
      rpdLimit: found?.rpdLimit ?? 500,
    };
  }

  isModelCoolingDown(modelId: string): boolean {
    this.pruneAndRollDay();
    const now = Date.now();
    const rateUntil = this.backoffUntilByModel.get(modelId) ?? 0;
    const transientUntil = this.transientCooldownByModel.get(modelId) ?? 0;
    return now < rateUntil || now < transientUntil;
  }

  isModelUnavailable(modelId: string): boolean {
    this.pruneAndRollDay();
    const until = this.unavailableUntilByModel.get(modelId) ?? 0;
    return Date.now() < until;
  }

  private buildCandidateOrder(primaryCandidates: string[]): string[] {
    this.pruneAndRollDay();
    const unique = Array.from(new Set(primaryCandidates.filter(Boolean)));
    const available = unique.filter((m) => !this.isModelUnavailable(m));
    if (available.length === 0) {
      return [];
    }
    // Prefer models that are healthy (not cooling down from 429 or transient 503)
    return available.sort(
      (a, b) => Number(this.isModelCoolingDown(a)) - Number(this.isModelCoolingDown(b))
    );
  }

  private async executeWithBoundedFailover<T>(params: {
    candidateModels: string[];
    maxModelsToTry: number;
    priority: Priority;
    characterId?: string;
    runForModel: (modelToUse: string) => Promise<T>;
  }): Promise<T> {
    const ordered = this.buildCandidateOrder(params.candidateModels);
    if (ordered.length === 0) {
      throw new Error('All configured Gemini models are currently unavailable or unsupported.');
    }

    const tried = new Set<string>();
    const maxAttempts = Math.min(params.maxModelsToTry, ordered.length);
    let lastErr: unknown;

    for (let i = 0; i < maxAttempts; i++) {
      const modelId = ordered[i];
      if (tried.has(modelId)) continue;
      tried.add(modelId);

      try {
        return await params.runForModel(modelId);
      } catch (err) {
        lastErr = err;
        const classified = classifyGeminiError(err);

        // Auth or malformed-request errors NEVER fail over or retry
        if (classified.kind === 'auth_or_invalid' || classified.kind === 'unknown') {
          throw err;
        }

        const nextModel = ordered[i + 1];
        const hasNext = i + 1 < maxAttempts && Boolean(nextModel) && !tried.has(nextModel);
        if (!hasNext) {
          throw err;
        }

        const reasonLabel =
          classified.kind === 'rate_limit'
            ? 'rate limit (429)'
            : classified.kind === 'model_unavailable'
              ? 'model unavailability (404/unsupported)'
              : 'temporary service/network error';

        this.pushEvent(
          'info',
          `Failover for ${params.characterId ?? 'squad'}: ${modelId} hit ${reasonLabel}, switching once to ${nextModel}.`,
          nextModel,
          params.characterId
        );
      }
    }

    throw lastErr;
  }

  getTelemetry(): QuotaTelemetry {
    this.pruneAndRollDay();
    const keys = this.getApiKeys();
    const brainModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
    const brainRpmUsed = brainModels.reduce(
      (sum, m) => sum + (this.timestampsByModel.get(m)?.length ?? 0),
      0
    );
    const totalRpdUsed = Array.from(this.rpdCountByModel.values()).reduce((sum, n) => sum + n, 0);
    const primaryLimits = this.getModelLimits('gemini-4-hydrogen');
    const liteLimits = this.getModelLimits('gemini-3.1-flash-lite');

    const hUntil = this.backoffUntilByModel.get('gemini-4-hydrogen') ?? 0;
    const lUntil = this.backoffUntilByModel.get('gemini-3.1-flash-lite') ?? 0;
    const bothBlockedUntil = hUntil > Date.now() && lUntil > Date.now() ? Math.min(hUntil, lUntil) : null;

    return {
      geminiKeyConfigured: keys.length > 0,
      rpmUsed: brainRpmUsed,
      rpmLimit: (primaryLimits.rpmLimit + liteLimits.rpmLimit) * Math.max(1, keys.length),
      rpdUsed: totalRpdUsed,
      rpdLimit: (primaryLimits.rpdLimit + liteLimits.rpdLimit) * Math.max(1, keys.length),
      activeBackoffUntil: bothBlockedUntil ? new Date(bothBlockedUntil).toISOString() : null,
      backoffReason: bothBlockedUntil ? this.backoffReason : null,
      queueDepth: this.queue.length,
      last429At: this.last429At,
      lastError: this.lastError,
      recentEvents: this.recentEvents,
    };
  }

  hasHeadroomForAutonomous(): boolean {
    this.pruneAndRollDay();
    const keys = Math.max(1, this.getApiKeys().length);
    const candidates = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
    return candidates.some((m) => {
      if (this.isModelUnavailable(m) || this.isModelCoolingDown(m)) return false;
      const limits = this.getModelLimits(m);
      const rpdUsed = this.rpdCountByModel.get(m) ?? 0;
      const rpmUsed = this.timestampsByModel.get(m)?.length ?? 0;
      return (
        rpdUsed < Math.floor(limits.rpdLimit * keys * 0.9) &&
        rpmUsed < Math.max(4, Math.floor(limits.rpmLimit * keys * 0.75))
      );
    });
  }

  private enqueue<T>(
    priority: Priority,
    modelId: string,
    characterId: string | undefined,
    run: (ai: GoogleGenAI) => Promise<T>
  ): Promise<T> {
    this.pruneAndRollDay();
    const ai = this.getClient();
    if (!ai) {
      const msg =
        'GEMINI_API_KEY is not configured. Add a Gemini API key in Settings > Secrets (or .env when self-hosting).';
      this.lastError = msg;
      this.pushEvent('error', msg, modelId, characterId);
      return Promise.reject(new Error(msg));
    }

    if (this.isModelUnavailable(modelId)) {
      return Promise.reject(new Error(`Model ${modelId} is marked unavailable in this session.`));
    }

    if (priority === 'low' && !this.hasHeadroomForAutonomous()) {
      return Promise.reject(new Error('Deferred low-priority request to preserve free API quota.'));
    }

    return new Promise<T>((resolve, reject) => {
      const task: QueuedTask<T> = {
        id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        priority,
        modelId,
        characterId,
        createdAt: Date.now(),
        maxQueueWaitMs: priority === 'high' ? 18_000 : 8_000,
        run,
        resolve,
        reject,
      };
      if (priority === 'high') {
        const firstLowIdx = this.queue.findIndex((q) => q.priority === 'low');
        if (firstLowIdx === -1) {
          this.queue.push(task as QueuedTask<unknown>);
        } else {
          this.queue.splice(firstLowIdx, 0, task as QueuedTask<unknown>);
        }
      } else {
        this.queue.push(task as QueuedTask<unknown>);
      }
      eventBus.emit({ type: 'quota_updated', payload: this.getTelemetry() });
      void this.drainQueue();
    });
  }

  private async drainQueue(): Promise<void> {
    if (this.processing) return;
    this.processing = true;

    try {
      while (this.queue.length > 0) {
        this.pruneAndRollDay();
        const now = Date.now();
        const keyCount = Math.max(1, this.getApiKeys().length);

        // Expire stale queued tasks so the queue can never spin forever during prolonged outages
        for (let i = this.queue.length - 1; i >= 0; i--) {
          const item = this.queue[i];
          if (now - item.createdAt > item.maxQueueWaitMs || this.isModelUnavailable(item.modelId)) {
            this.queue.splice(i, 1);
            item.reject(
              new Error(`Timed out waiting for model ${item.modelId} to leave cooldown.`)
            );
          }
        }
        if (this.queue.length === 0) break;

        let readyIdx = -1;
        let earliestWaitMs = 2500;

        for (let i = 0; i < this.queue.length; i++) {
          const candidate = this.queue[i];
          const backoffUntil = Math.max(
            this.backoffUntilByModel.get(candidate.modelId) ?? 0,
            this.transientCooldownByModel.get(candidate.modelId) ?? 0
          );
          if (backoffUntil > now) {
            earliestWaitMs = Math.min(earliestWaitMs, backoffUntil - now);
            continue;
          }

          const { rpmLimit } = this.getModelLimits(candidate.modelId);
          const effectiveRpm = rpmLimit * keyCount;
          const tsList = this.timestampsByModel.get(candidate.modelId) ?? [];
          if (tsList.length >= effectiveRpm) {
            const oldest = tsList[0];
            const waitMs = Math.max(400, 60_250 - (now - oldest));
            earliestWaitMs = Math.min(earliestWaitMs, waitMs);
            continue;
          }

          readyIdx = i;
          break;
        }

        if (readyIdx === -1) {
          await new Promise((r) => setTimeout(r, Math.max(300, Math.min(2000, earliestWaitMs))));
          continue;
        }

        const [task] = this.queue.splice(readyIdx, 1);
        const ai = this.getClient();
        if (!ai) {
          task.reject(new Error('GEMINI_API_KEY is missing.'));
          continue;
        }

        const tsList = this.timestampsByModel.get(task.modelId) ?? [];
        tsList.push(Date.now());
        this.timestampsByModel.set(task.modelId, tsList);
        this.rpdCountByModel.set(task.modelId, (this.rpdCountByModel.get(task.modelId) ?? 0) + 1);
        eventBus.emit({ type: 'quota_updated', payload: this.getTelemetry() });

        try {
          const result = await task.run(ai);
          this.consecutive429ByModel.set(task.modelId, 0);
          this.transientCooldownByModel.delete(task.modelId);
          this.lastError = null;
          this.pushEvent(
            'info',
            `Completed ${task.priority === 'high' ? 'direct' : 'background'} call via ${task.modelId}`,
            task.modelId,
            task.characterId
          );
          task.resolve(result);
        } catch (err: unknown) {
          const classified = classifyGeminiError(err);

          if (classified.kind === 'rate_limit') {
            const rotated = this.rotateKeyOnLimit();
            if (rotated) {
              this.pushEvent(
                'warn',
                `Rate limit (429) on ${task.modelId}; rotated to backup API key.`,
                task.modelId,
                task.characterId
              );
            } else {
              const prevCount = this.consecutive429ByModel.get(task.modelId) ?? 0;
              const nextCount = prevCount + 1;
              this.consecutive429ByModel.set(task.modelId, nextCount);
              const cooldownSec = Math.min(60, 12 * Math.pow(2, nextCount - 1));
              this.backoffUntilByModel.set(task.modelId, Date.now() + cooldownSec * 1000);
              this.last429At = new Date().toISOString();
              this.backoffReason = `${task.modelId} hit rate limit (429). Cooling down ${cooldownSec}s while alternate models remain eligible.`;
              this.lastError = this.backoffReason;
              this.pushEvent('warn', this.backoffReason, task.modelId, task.characterId);
            }
          } else if (classified.kind === 'model_unavailable') {
            // Mark unavailable for 30 minutes so we don't keep calling a missing/unsupported model
            this.unavailableUntilByModel.set(task.modelId, Date.now() + 30 * 60_000);
            const msg = `${task.modelId} is unavailable/unsupported (${classified.message.slice(0, 120)}).`;
            this.lastError = msg;
            this.pushEvent('error', msg, task.modelId, task.characterId);
          } else if (classified.kind === 'transient_error') {
            // Short 15s transient cooldown without inflating 429 rate-limit counters
            this.transientCooldownByModel.set(task.modelId, Date.now() + 15_000);
            const msg = `${task.modelId} hit a temporary server/network issue (15s brief cooldown).`;
            this.lastError = msg;
            this.pushEvent('warn', msg, task.modelId, task.characterId);
          } else {
            this.lastError = classified.message;
            this.pushEvent(
              'error',
              `Gemini API error (${classified.kind}): ${classified.message}`,
              task.modelId,
              task.characterId
            );
          }
          task.reject(err);
        }

        await new Promise((r) => setTimeout(r, 150));
      }
    } finally {
      this.processing = false;
      eventBus.emit({ type: 'quota_updated', payload: this.getTelemetry() });
    }
  }

  async generateEmotionalReply(params: {
    modelId: string;
    systemInstruction: string;
    prompt: string;
    priority?: Priority;
    characterId?: string;
  }): Promise<EmotionalReplyOutput> {
    const requestedModel =
      params.modelId === 'gemini-2.5-flash' || params.modelId === 'gemini-2.5-flash-lite'
        ? 'gemini-4-hydrogen'
        : params.modelId || 'gemini-4-hydrogen';

    const alternateModel =
      requestedModel === 'gemini-3.1-flash-lite' ? 'gemini-4-hydrogen' : 'gemini-3.1-flash-lite';

    return this.executeWithBoundedFailover({
      candidateModels: [requestedModel, alternateModel],
      maxModelsToTry: 2,
      priority: params.priority ?? 'high',
      characterId: params.characterId,
      runForModel: (modelToUse) =>
        this.enqueue(
          params.priority ?? 'high',
          modelToUse,
          params.characterId,
          async (ai) => {
            const response = await ai.models.generateContent({
              model: modelToUse,
              contents: params.prompt,
              config: {
                systemInstruction: params.systemInstruction,
                ...(modelToUse === 'gemini-4-hydrogen' || modelToUse === 'gemini-4-neon'
                  ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                  : {}),
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    reply: {
                      type: Type.STRING,
                      description: 'The clean conversational message to send in Discord/chat.',
                    },
                    emotion: {
                      type: Type.STRING,
                      description:
                        'One of: neutral, happiness, excitement, sadness, anger, fear, confusion, surprise, sarcasm',
                    },
                    deliveryCue: {
                      type: Type.STRING,
                      description:
                        'Short voice-acting direction describing how to deliver the line emotionally.',
                    },
                    spokenText: {
                      type: Type.STRING,
                      description:
                        'Same wording as reply, optionally adding natural vocal cues like <laugh>, <gasp>, or <breath> where fitting.',
                    },
                  },
                  required: ['reply', 'emotion', 'deliveryCue', 'spokenText'],
                },
              },
            });

            const raw = (response.text ?? '').trim();
            if (!raw) {
              throw new Error(`Model ${modelToUse} returned an empty response.`);
            }
            const parsed = JSON.parse(raw) as Partial<EmotionalReplyOutput>;
            const reply = (parsed.reply ?? '').trim();
            if (!reply) {
              throw new Error(`Model ${modelToUse} returned an empty reply field.`);
            }
            const emotionRaw = (parsed.emotion ?? 'neutral').toLowerCase().trim() as EmotionType;
            const emotion = VALID_EMOTIONS.has(emotionRaw) ? emotionRaw : 'neutral';
            return {
              reply,
              emotion,
              deliveryCue: (parsed.deliveryCue ?? emotion).trim(),
              spokenText: (parsed.spokenText ?? reply).trim() || reply,
            };
          }
        ),
    });
  }

  /**
   * Generates sequential, strictly independent character turns for a group exchange in ONE Gemini request.
   * Each turn anchors that character's privateThought (shaped by their own memories, opinions & personality)
   * before emitting their distinct spoken/text reply.
   */
  async generateSquadBatchReply(params: {
    modelId: string;
    characters: SquadBatchCharacterInput[];
    prompt: string;
    priority?: Priority;
  }): Promise<Array<{ characterId: string } & EmotionalReplyOutput>> {
    const requestedModel =
      params.modelId === 'gemini-2.5-flash' || params.modelId === 'gemini-2.5-flash-lite'
        ? 'gemini-4-hydrogen'
        : params.modelId || 'gemini-4-hydrogen';

    const alternateModel =
      requestedModel === 'gemini-3.1-flash-lite' ? 'gemini-4-hydrogen' : 'gemini-3.1-flash-lite';

    const systemInstruction = [
      'You are writing dialogue for a close friend group hanging out on Discord/Minecraft.',
      'CRITICAL CHARACTER INDEPENDENCE RULES:',
      '1. NEVER blend voices, merge personalities, or write a polite hivemind. Each speaker has their own distinct vocabulary, rhythm, humor, mood, personal opinions, and length preference.',
      '2. STRICT MEMORY BOUNDARY: Each character only knows what is written under THEIR OWN [PRIVATE MEMORIES] section plus public lines in the Recent Conversation transcript. NEVER leak one character\'s private memory into another character\'s thoughts or dialogue.',
      '3. GENUINE OPINIONS & FRICTION: Let friends agree, playfully push back, tease, hold skeptical counter-opinions, or hyper-fixate on what THEY care about rather than echoing each other.',
      '4. NO AI SLOP: Never break character, never offer customer-service help, and never prefix replies with a speaker name.',
      '5. Write exactly ONE turn for EACH requested characterId below in order. Before writing each character\'s "reply", fill "privateThought" with 1 short sentence from THAT character\'s independent perspective, drawing on their own opinions and private memories.',
      ...params.characters.map((c) => c.personaDossier),
    ].join('\n\n');

    return this.executeWithBoundedFailover({
      candidateModels: [requestedModel, alternateModel],
      maxModelsToTry: 2,
      priority: params.priority ?? 'high',
      characterId: params.characters[0]?.id,
      runForModel: (modelToUse) =>
        this.enqueue(
          params.priority ?? 'high',
          modelToUse,
          params.characters[0]?.id,
          async (ai) => {
            const response = await ai.models.generateContent({
              model: modelToUse,
              contents: params.prompt,
              config: {
                systemInstruction,
                ...(modelToUse === 'gemini-4-hydrogen' || modelToUse === 'gemini-4-neon'
                  ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                  : {}),
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    turns: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          characterId: { type: Type.STRING },
                          privateThought: {
                            type: Type.STRING,
                            description:
                              '1 short internal sentence reflecting this character\'s own opinion, mood, and private memories before speaking aloud (kept private, not posted).',
                          },
                          reply: {
                            type: Type.STRING,
                            description:
                              'Clean message matching this character\'s exact speech quirks and length preference.',
                          },
                          emotion: {
                            type: Type.STRING,
                            description:
                              'One of: neutral, happiness, excitement, sadness, anger, fear, confusion, surprise, sarcasm',
                          },
                          deliveryCue: { type: Type.STRING },
                          spokenText: { type: Type.STRING },
                        },
                        required: [
                          'characterId',
                          'privateThought',
                          'reply',
                          'emotion',
                          'deliveryCue',
                          'spokenText',
                        ],
                      },
                    },
                  },
                  required: ['turns'],
                },
              },
            });

            const raw = (response.text ?? '{}').trim();
            const parsed = JSON.parse(raw) as {
              turns?: Array<
                Partial<EmotionalReplyOutput> & {
                  characterId?: string;
                  privateThought?: string;
                }
              >;
            };
            const validIds = new Set(params.characters.map((c) => c.id));
            const seenIds = new Set<string>();
            const list = Array.isArray(parsed.turns) ? parsed.turns : [];
            const out: Array<{ characterId: string } & EmotionalReplyOutput> = [];

            for (const t of list) {
              if (!t.characterId || !validIds.has(t.characterId) || seenIds.has(t.characterId)) {
                continue;
              }
              const reply = (t.reply ?? '').trim();
              if (!reply) continue;
              seenIds.add(t.characterId);
              const emotionRaw = (t.emotion ?? 'neutral').toLowerCase().trim() as EmotionType;
              const emotion = VALID_EMOTIONS.has(emotionRaw) ? emotionRaw : 'neutral';
              out.push({
                characterId: t.characterId,
                reply,
                emotion,
                deliveryCue: (t.deliveryCue ?? emotion).trim(),
                spokenText: (t.spokenText ?? reply).trim() || reply,
              });
            }

            if (out.length === 0) {
              throw new Error(`Batch model ${modelToUse} returned no valid character turns.`);
            }
            return out;
          }
        ),
    });
  }

  async synthesizeGeminiSpeech(params: {
    text: string;
    voiceName: GeminiPrebuiltVoice;
    stylePrompt: string;
    characterId?: string;
    useLiteFallback?: boolean;
  }): Promise<Buffer> {
    const modelId = params.useLiteFallback
      ? 'gemini-3.8-flash-lite-tts'
      : 'gemini-3.8-flash-tts';

    return this.enqueue('high', modelId, params.characterId, async (ai) => {
      const response = await ai.models.generateContent({
        model: modelId,
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: params.text,
                speechMetadata: {
                  style: params.stylePrompt,
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: params.voiceName,
              },
            },
          },
        },
      });

      const base64Audio =
        response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        throw new Error(`${modelId} returned no audio data.`);
      }
      return Buffer.from(base64Audio, 'base64');
    });
  }

  async transcribeSpeechAudio(wavBuffer: Buffer): Promise<string> {
    if (wavBuffer.length < 4400) {
      return '';
    }

    const audioBase64 = wavBuffer.toString('base64');
    return this.executeWithBoundedFailover({
      candidateModels: ['gemini-3.5-transcribe', 'gemini-3.1-flash-lite', 'gemini-4-hydrogen'],
      maxModelsToTry: 3,
      priority: 'high',
      runForModel: (modelId) =>
        this.enqueue('high', modelId, undefined, async (ai) => {
          const response = await ai.models.generateContent({
            model: modelId,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: 'audio/wav',
                    data: audioBase64,
                  },
                },
                {
                  text: 'Transcribe the spoken words accurately in plain text. If the audio is only silence, static, breathing, or unintelligible background noise, respond with NOTHING (empty string).',
                },
              ],
            },
          });
          return (response.text ?? '').trim();
        }),
    });
  }

  async extractMemories(params: {
    modelId: string;
    characterId: string;
    characterName: string;
    transcript: string;
    existingFacts: string[];
  }): Promise<Array<{ fact: string; category: MemoryCategory; importance: number }>> {
    const modelToUse =
      params.modelId === 'gemini-2.5-flash' || params.modelId === 'gemini-2.5-flash-lite'
        ? 'gemini-4-hydrogen'
        : params.modelId || 'gemini-4-hydrogen';

    return this.enqueue('low', modelToUse, params.characterId, async (ai) => {
      const response = await ai.models.generateContent({
        model: modelToUse,
        contents: `Character: ${params.characterName}\nExisting known facts (do NOT duplicate these):\n${
          params.existingFacts.map((f) => `- ${f}`).join('\n') || '(none)'
        }\n\nRecent conversation transcript:\n${params.transcript}\n\nExtract up to 3 genuinely memorable, durable new facts, inside jokes, user preferences, or relationship moments from ${params.characterName}'s perspective. Return an empty array if nothing notable happened.`,
        config: {
          systemInstruction:
            'You are a careful memory distiller. Only extract concrete, lasting personal facts or inside jokes worth remembering across sessions. Return JSON only.',
          ...(modelToUse === 'gemini-4-hydrogen' || modelToUse === 'gemini-4-neon'
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                fact: { type: Type.STRING },
                category: {
                  type: Type.STRING,
                  description:
                    'One of: user_preference, shared_event, inside_joke, relationship, opinion',
                },
                importance: {
                  type: Type.INTEGER,
                  description: '1 to 5',
                },
              },
              required: ['fact', 'category', 'importance'],
            },
          },
        },
      });

      const raw = (response.text ?? '[]').trim();
      const parsed = JSON.parse(raw) as Array<{
        fact?: string;
        category?: string;
        importance?: number;
      }>;
      const validCategories = new Set<MemoryCategory>([
        'user_preference',
        'shared_event',
        'inside_joke',
        'relationship',
        'opinion',
      ]);

      return (Array.isArray(parsed) ? parsed : [])
        .filter((item) => item && typeof item.fact === 'string' && item.fact.trim().length > 4)
        .slice(0, 3)
        .map((item) => ({
          fact: item.fact!.trim(),
          category: validCategories.has(item.category as MemoryCategory)
            ? (item.category as MemoryCategory)
            : 'shared_event',
          importance: Math.min(5, Math.max(1, Number(item.importance) || 3)),
        }));
    });
  }
}

export const geminiRateManager = new GeminiRateManager();
