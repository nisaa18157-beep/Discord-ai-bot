import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import {
  AudioPlayerStatus,
  createAudioResource,
  StreamType,
  type AudioPlayer,
} from '@discordjs/voice';
import ffmpegStatic from 'ffmpeg-static';
import * as googleTTS from 'google-tts-api';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import type {
  CharacterVoiceConfig,
  EmotionType,
  RetroVoiceStyle,
  VoiceQueueState,
} from '../shared/types.ts';
import { eventBus } from './eventBus.ts';
import { geminiRateManager } from './geminiRateManager.ts';
import { store } from './store.ts';

if (ffmpegStatic && !process.env.FFMPEG_PATH) {
  process.env.FFMPEG_PATH = ffmpegStatic;
}

const EMOTION_ACTING_STYLE: Record<EmotionType, string> = {
  neutral: 'steady retro computer-assistant delivery',
  happiness: 'slightly brighter, upbeat computer-assistant tone (subtle 15% lift)',
  excitement: 'slightly faster, eager computer-assistant tone (subtle 15% lift)',
  sadness: 'slightly quieter, softer computer-assistant tone (subtle 15% dip)',
  anger: 'slightly sharper, clipped computer-assistant tone (subtle 15% edge)',
  fear: 'slightly hesitant, tense computer-assistant tone (subtle 15% urgency)',
  confusion: 'gentle upward question inflection (subtle 15% curiosity)',
  surprise: 'brief bright perk-up (subtle 15% surprise)',
  sarcasm: 'dry flat computer-assistant deadpan (subtle 15% irony)',
};

// Subtle ~15% emotion prosody: stays true to each character's signature pitch/speed,
// nudging gently ONLY when they actually feel a non-neutral emotion.
const EMOTION_PROSODY_SUBTLE: Record<EmotionType, { rateDelta: number; pitchDelta: number }> = {
  neutral: { rateDelta: 0, pitchDelta: 0 },
  happiness: { rateDelta: 2, pitchDelta: 1 },
  excitement: { rateDelta: 3, pitchDelta: 2 },
  sadness: { rateDelta: -3, pitchDelta: -1 },
  anger: { rateDelta: 2, pitchDelta: -1 },
  fear: { rateDelta: 2, pitchDelta: 2 },
  confusion: { rateDelta: -1, pitchDelta: 1 },
  surprise: { rateDelta: 3, pitchDelta: 2 },
  sarcasm: { rateDelta: -2, pitchDelta: -1 },
};

function formatRate(rate: number): string {
  const clamped = Math.max(-45, Math.min(45, Math.round(rate)));
  return `${clamped >= 0 ? '+' : ''}${clamped}%`;
}

function formatPitch(pitch: number): string {
  const clamped = Math.max(-25, Math.min(30, Math.round(pitch)));
  return `${clamped >= 0 ? '+' : ''}${clamped}Hz`;
}

function stripTagsForFallback(text: string): string {
  return text
    .replace(/<(laugh|gasp|breath|sigh)>/gi, '')
    .replace(/\|([^|]+)\|/g, '$1')
    .replace(/[*_`~#>]/g, '')
    .trim();
}

function buildRetroFilterChain(style: RetroVoiceStyle, robotMix: number): string | null {
  if (style === 'clean' || robotMix <= 0 || !ffmpegStatic) {
    return null;
  }

  const intensity = Math.max(0.1, Math.min(1, robotMix / 100));
  const crushMix = (0.18 + intensity * 0.42).toFixed(2);
  const combDecay = (0.12 + intensity * 0.24).toFixed(2);

  switch (style) {
    case 'kinito': {
      // Cute 2000s computer assistant: tiny upward formant lift + crisp PC speaker midrange + subtle metallic sheen
      const formantScale = (1 + intensity * 0.065).toFixed(4);
      const tempoFix = (1 / (1 + intensity * 0.065)).toFixed(4);
      return [
        `asetrate=24000*${formantScale}`,
        'aresample=24000',
        `atempo=${tempoFix}`,
        'highpass=f=240',
        'lowpass=f=4800',
        `acrusher=bits=12:mode=log:mix=${crushMix}`,
        `aecho=0.88:0.78:9:${combDecay}`,
      ].join(',');
    }
    case 'ms-sam': {
      // Classic Windows/SAPI4 desktop assistant: dry nasal midrange + slight 10-bit PC synthesizer crunch + tight comb
      return [
        'highpass=f=270',
        'lowpass=f=3900',
        `acrusher=bits=10:mode=log:mix=${crushMix}`,
        `aecho=0.84:0.72:11:${combDecay}`,
      ].join(',');
    }
    case 'retro-synth': {
      // Soft dreamy old-computer companion: gentle vocoder-like chorus shimmer + rounded PC warmth
      const chorusDepth = (0.15 + intensity * 0.25).toFixed(2);
      return [
        'highpass=f=200',
        'lowpass=f=4500',
        `chorus=0.65:0.85:22|28:${chorusDepth}|${chorusDepth}:0.22|0.28:1.8|2.1`,
        `acrusher=bits=13:mode=log:mix=${(0.12 + intensity * 0.28).toFixed(2)}`,
      ].join(',');
    }
    default:
      return null;
  }
}

async function applyRetroComputerFilter(
  inputBuffer: Buffer,
  style: RetroVoiceStyle,
  robotMix: number
): Promise<Buffer> {
  const filterChain = buildRetroFilterChain(style, robotMix);
  const ffmpegBin = ffmpegStatic;
  if (!filterChain || !ffmpegBin) {
    return inputBuffer;
  }

  return new Promise<Buffer>((resolve) => {
    const proc = spawn(ffmpegBin, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      'pipe:0',
      '-af',
      filterChain,
      '-ar',
      '24000',
      '-ac',
      '1',
      '-b:a',
      '64k',
      '-f',
      'mp3',
      'pipe:1',
    ]);

    const chunks: Buffer[] = [];
    let settled = false;
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve(inputBuffer);
      }
    }, 5000);

    proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    proc.on('error', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        resolve(inputBuffer);
      }
    });
    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      const out = Buffer.concat(chunks);
      if (code === 0 && out.length > 256) {
        resolve(out);
      } else {
        resolve(inputBuffer);
      }
    });

    proc.stdin.end(inputBuffer);
  });
}

export async function synthesizeSpeechBuffer(
  text: string,
  voice: CharacterVoiceConfig,
  options?: {
    emotion?: EmotionType;
    deliveryCue?: string;
    characterId?: string;
  }
): Promise<{
  buffer: Buffer;
  mimeType: 'audio/wav' | 'audio/mpeg';
  engineUsed: 'gemini-tts' | 'gemini-lite-tts' | 'edge' | 'google';
}> {
  const rawScript = text.replace(/[*_`~#>]/g, '').trim().slice(0, 600);
  if (!rawScript) {
    throw new Error('Cannot synthesize empty text.');
  }

  const emotion: EmotionType = options?.emotion ?? 'neutral';
  const actingDirection = options?.deliveryCue
    ? `${EMOTION_ACTING_STYLE[emotion]} (${options.deliveryCue})`
    : EMOTION_ACTING_STYLE[emotion];
  const fullStylePrompt = `${voice.voicePersonaPrompt}. Deliver this line with ${actingDirection}.`;

  // 1. Optional Gemini Expressive Voice Engine (only when character explicitly selects 'gemini')
  if (voice.ttsProvider === 'gemini') {
    if (!geminiRateManager.isModelCoolingDown('gemini-3.8-flash-tts')) {
      try {
        const wavBuffer = await geminiRateManager.synthesizeGeminiSpeech({
          text: rawScript,
          voiceName: voice.geminiVoiceName || 'Puck',
          stylePrompt: fullStylePrompt,
          characterId: options?.characterId,
          useLiteFallback: false,
        });
        if (wavBuffer.length > 44) {
          return { buffer: wavBuffer, mimeType: 'audio/wav', engineUsed: 'gemini-tts' };
        }
      } catch (err) {
        console.warn('[TTS] Gemini 3.8 Flash TTS fallback:', err instanceof Error ? err.message : err);
      }
    }

    if (!geminiRateManager.isModelCoolingDown('gemini-3.8-flash-lite-tts')) {
      try {
        const wavLite = await geminiRateManager.synthesizeGeminiSpeech({
          text: rawScript,
          voiceName: voice.geminiVoiceName || 'Puck',
          stylePrompt: fullStylePrompt,
          characterId: options?.characterId,
          useLiteFallback: true,
        });
        if (wavLite.length > 44) {
          return { buffer: wavLite, mimeType: 'audio/wav', engineUsed: 'gemini-lite-tts' };
        }
      } catch (liteErr) {
        console.warn(
          '[TTS] Gemini Lite TTS fallback to Edge:',
          liteErr instanceof Error ? liteErr.message : liteErr
        );
      }
    }
  }

  const cleanText = stripTagsForFallback(rawScript);
  const prosodyShift = EMOTION_PROSODY_SUBTLE[emotion];
  const retroStyle: RetroVoiceStyle = voice.retroStyle ?? 'kinito';
  const robotMix = typeof voice.robotMix === 'number' ? voice.robotMix : 55;

  // 2. Primary Unlimited Free Voice Engine: Edge Neural TTS + Optional Retro Computer Assistant Shaping
  try {
    const tts = new MsEdgeTTS();
    await tts.setMetadata(
      voice.voiceName || 'en-US-AndrewNeural',
      OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3
    );

    const { audioStream } = tts.toStream(cleanText, {
      rate: formatRate((voice.rate || 0) + prosodyShift.rateDelta),
      pitch: formatPitch((voice.pitch || 0) + prosodyShift.pitchDelta),
    });

    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Edge TTS stream timed out')), 12_000);
      audioStream.on('data', (chunk: Buffer | Uint8Array) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      audioStream.on('end', () => {
        clearTimeout(timeout);
        resolve();
      });
      audioStream.on('error', (err: Error) => {
        clearTimeout(timeout);
        reject(err);
      });
    });

    const rawMp3 = Buffer.concat(chunks);
    if (rawMp3.length > 0) {
      const shaped = await applyRetroComputerFilter(rawMp3, retroStyle, robotMix);
      return { buffer: shaped, mimeType: 'audio/mpeg', engineUsed: 'edge' };
    }
  } catch (edgeErr) {
    console.warn('[TTS] Edge TTS fallback triggered:', edgeErr);
  }

  // 3. Final Unlimited Free Backup: Google Translate TTS + Retro Filter
  const parts = await googleTTS.getAllAudioBase64(cleanText, {
    lang: voice.googleFallbackLang || 'en',
    slow: voice.rate < -15,
    host: 'https://translate.google.com',
    timeout: 10_000,
  });

  const buffers = parts.map((p) => Buffer.from(p.base64, 'base64'));
  const combined = Buffer.concat(buffers);
  if (combined.length === 0) {
    throw new Error('All TTS engines failed to produce audio.');
  }
  const shaped = await applyRetroComputerFilter(combined, retroStyle, robotMix);
  return { buffer: shaped, mimeType: 'audio/mpeg', engineUsed: 'google' };
}

interface VoiceJob {
  characterId: string;
  characterName: string;
  text: string;
  emotion?: EmotionType;
  deliveryCue?: string;
  voice: CharacterVoiceConfig;
  getPlayer: () => AudioPlayer | null;
  prefetchedPromise?: Promise<{ buffer: Buffer; mimeType: 'audio/wav' | 'audio/mpeg'; engineUsed: string }>;
  onStart?: () => void;
  onFinish?: () => void;
}

class VoiceTurnQueue {
  private queue: VoiceJob[] = [];
  private speakingCharacterId: string | null = null;
  private speakingName: string | null = null;
  private speakingEmotion: EmotionType | null = null;
  private lastSpokenAt: string | null = null;
  private processing = false;
  private listenerStatusProvider:
    | (() => { isListening: boolean; listeningBotName: string | null })
    | null = null;

  registerVoiceListenerStatusProvider(
    provider: () => { isListening: boolean; listeningBotName: string | null }
  ): void {
    this.listenerStatusProvider = provider;
  }

  getState(): VoiceQueueState {
    const listener = this.listenerStatusProvider?.() ?? {
      isListening: false,
      listeningBotName: null,
    };
    return {
      currentlySpeakingCharacterId: this.speakingCharacterId,
      currentlySpeakingName: this.speakingName,
      currentlySpeakingEmotion: this.speakingEmotion,
      isListening: listener.isListening,
      listeningBotName: listener.listeningBotName,
      pendingCount: this.queue.length,
      lastSpokenAt: this.lastSpokenAt,
    };
  }

  private broadcast(): void {
    eventBus.emit({ type: 'voice_updated', payload: this.getState() });
  }

  private startPrefetch(job: VoiceJob | undefined): void {
    if (!job || job.prefetchedPromise) return;
    job.prefetchedPromise = synthesizeSpeechBuffer(job.text, job.voice, {
      emotion: job.emotion,
      deliveryCue: job.deliveryCue,
      characterId: job.characterId,
    });
    // Avoid unhandled rejection if playback aborts before consuming it
    job.prefetchedPromise.catch(() => {});
  }

  enqueue(job: VoiceJob): void {
    if (this.queue.length >= 6) {
      this.queue.shift();
    }
    this.queue.push(job);
    // Start pre-synthesizing immediately if another bot is already speaking so next turn has zero delay
    if (this.processing && this.queue.length === 1) {
      this.startPrefetch(this.queue[0]);
    }
    this.broadcast();
    void this.process();
  }

  clear(): void {
    this.queue = [];
    this.speakingCharacterId = null;
    this.speakingName = null;
    this.speakingEmotion = null;
    this.broadcast();
  }

  private async process(): Promise<void> {
    if (this.processing) return;
    this.processing = true;

    try {
      while (this.queue.length > 0) {
        const job = this.queue.shift()!;
        const player = job.getPlayer();
        if (!player) {
          continue;
        }

        // Prefetch the very next queued bot's speech while this bot speaks
        if (this.queue.length > 0) {
          this.startPrefetch(this.queue[0]);
        }

        this.speakingCharacterId = job.characterId;
        this.speakingName = job.characterName;
        this.speakingEmotion = job.emotion ?? 'neutral';
        store.updateCharacterRuntime(job.characterId, { runtimeStatus: 'speaking' });
        this.broadcast();
        eventBus.emit({
          type: 'character_updated',
          payload: store.getCharacter(job.characterId),
        });
        job.onStart?.();

        try {
          const { buffer } = await (job.prefetchedPromise ??
            synthesizeSpeechBuffer(job.text, job.voice, {
              emotion: job.emotion,
              deliveryCue: job.deliveryCue,
              characterId: job.characterId,
            }));
          const stream = Readable.from(buffer);
          const resource = createAudioResource(stream, {
            inputType: StreamType.Arbitrary,
          });

          await new Promise<void>((resolve) => {
            const safetyTimer = setTimeout(() => {
              player.stop(true);
              resolve();
            }, 30_000);

            const handleIdle = () => {
              clearTimeout(safetyTimer);
              player.off(AudioPlayerStatus.Idle, handleIdle);
              player.off('error', handleError);
              resolve();
            };

            const handleError = (err: Error) => {
              console.error(`[VoiceQueue] Player error for ${job.characterName}:`, err);
              clearTimeout(safetyTimer);
              player.off(AudioPlayerStatus.Idle, handleIdle);
              player.off('error', handleError);
              resolve();
            };

            player.on(AudioPlayerStatus.Idle, handleIdle);
            player.on('error', handleError);
            player.play(resource);
          });

          this.lastSpokenAt = new Date().toISOString();
        } catch (err) {
          console.error(`[VoiceQueue] Failed speaking for ${job.characterName}:`, err);
        } finally {
          const char = store.getCharacter(job.characterId);
          if (char && char.discordBinding.runtimeStatus === 'speaking') {
            store.updateCharacterRuntime(job.characterId, { runtimeStatus: 'online' });
            eventBus.emit({
              type: 'character_updated',
              payload: store.getCharacter(job.characterId),
            });
          }
          job.onFinish?.();
        }

        // Crisp 120ms turn handoff so friends bounce off each other fast in calls
        await new Promise((r) => setTimeout(r, 120));
      }
    } finally {
      this.speakingCharacterId = null;
      this.speakingName = null;
      this.speakingEmotion = null;
      this.processing = false;
      this.broadcast();
    }
  }
}

export const voiceTurnQueue = new VoiceTurnQueue();
