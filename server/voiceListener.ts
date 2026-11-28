import { createRequire } from 'node:module';
import {
  EndBehaviorType,
  type VoiceConnection,
} from '@discordjs/voice';
import { conversationEngine } from './conversationEngine.ts';
import { eventBus } from './eventBus.ts';
import { geminiRateManager } from './geminiRateManager.ts';
import { store } from './store.ts';
import { voiceTurnQueue } from './ttsService.ts';

const require = createRequire(import.meta.url);
// prism-media is CommonJS
const prism = require('prism-media') as {
  opus: {
    Decoder: new (opts: { frameSize: number; channels: number; rate: number }) => NodeJS.ReadWriteStream;
  };
};

function createWavHeader(pcmByteLength: number, sampleRate = 48000, channels = 2, bitsPerSample = 16): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmByteLength, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM format chunk size
  header.writeUInt16LE(1, 20); // PCM = 1
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmByteLength, 40);
  return header;
}

function computePcmRms(pcm: Buffer): number {
  const sampleCount = Math.floor(pcm.length / 2);
  if (sampleCount === 0) return 0;
  let sumSq = 0;
  const step = Math.max(1, Math.floor(sampleCount / 4000));
  let counted = 0;
  for (let i = 0; i < sampleCount; i += step) {
    const sample = pcm.readInt16LE(i * 2);
    sumSq += sample * sample;
    counted++;
  }
  return Math.sqrt(sumSq / Math.max(1, counted));
}

class DiscordVoiceListener {
  private activeCharacterId: string | null = null;
  private activeConnection: VoiceConnection | null = null;
  private activeUserStreams = new Set<string>();
  private lastTranscribedAt = 0;
  private attachedConnections = new WeakSet<VoiceConnection>();

  getStatus(): { isListening: boolean; listeningBotName: string | null } {
    const settings = store.getSettings();
    if (!settings.listenInVoice || !this.activeCharacterId || !this.activeConnection) {
      return { isListening: false, listeningBotName: null };
    }
    const char = store.getCharacter(this.activeCharacterId);
    return {
      isListening: true,
      listeningBotName: char?.name ?? null,
    };
  }

  attach(
    characterId: string,
    connection: VoiceConnection,
    resolveSpeakerName: (userId: string) => string
  ): void {
    const settings = store.getSettings();
    const preferredId = settings.voiceListenerCharacterId || 'berrybaked';

    // Keep one primary listener bot so we don't transcribe the user 4x simultaneously
    if (this.activeCharacterId && this.activeCharacterId !== characterId && this.activeCharacterId === preferredId) {
      return;
    }
    if (this.activeCharacterId && this.activeCharacterId !== characterId && characterId !== preferredId) {
      return;
    }

    this.activeCharacterId = characterId;
    this.activeConnection = connection;

    if (this.attachedConnections.has(connection)) {
      return;
    }
    this.attachedConnections.add(connection);

    connection.receiver.speaking.on('start', (userId) => {
      const currentSettings = store.getSettings();
      if (!currentSettings.listenInVoice) return;
      if (this.activeCharacterId !== characterId) return;

      // Ignore all our squad bots so bots never transcribe each other
      const isSquadBot = store
        .getCharacters()
        .some((c) => c.discordBinding.botUserId && c.discordBinding.botUserId === userId);
      if (isSquadBot) return;

      // If ownerDiscordId is set, prioritize listening to owner directly
      if (currentSettings.ownerDiscordId && userId !== currentSettings.ownerDiscordId.trim()) {
        return;
      }

      // Skip if a squad bot is actively speaking to prevent tablet speaker echo
      if (voiceTurnQueue.getState().currentlySpeakingCharacterId) {
        return;
      }

      if (this.activeUserStreams.has(userId)) {
        return;
      }
      if (Date.now() - this.lastTranscribedAt < 1000) {
        return;
      }

      this.activeUserStreams.add(userId);
      const opusStream = connection.receiver.subscribe(userId, {
        end: {
          behavior: EndBehaviorType.AfterSilence,
          duration: 800,
        },
      });

      const decoder = new prism.opus.Decoder({
        frameSize: 960,
        channels: 2,
        rate: 48000,
      });

      const pcmChunks: Buffer[] = [];
      let totalBytes = 0;
      const maxCaptureBytes = 48000 * 2 * 2 * 12; // max 12s per utterance

      opusStream.on('error', (err) => {
        console.warn('[VoiceListener] Opus stream error:', err instanceof Error ? err.message : err);
        this.activeUserStreams.delete(userId);
      });

      decoder.on('data', (chunk: Buffer) => {
        if (totalBytes < maxCaptureBytes) {
          pcmChunks.push(chunk);
          totalBytes += chunk.length;
        }
      });

      decoder.on('error', () => {
        this.activeUserStreams.delete(userId);
      });

      decoder.on('end', () => {
        this.activeUserStreams.delete(userId);
        const pcm = Buffer.concat(pcmChunks);
        void this.processCapturedUtterance(
          pcm,
          userId,
          resolveSpeakerName(userId),
          currentSettings.primaryTextChannelId
        );
      });

      opusStream.pipe(decoder);
    });

    eventBus.emit({ type: 'voice_updated', payload: voiceTurnQueue.getState() });
  }

  detach(characterId: string): void {
    if (this.activeCharacterId === characterId) {
      this.activeCharacterId = null;
      this.activeConnection = null;
      this.activeUserStreams.clear();
      eventBus.emit({ type: 'voice_updated', payload: voiceTurnQueue.getState() });
    }
  }

  private async processCapturedUtterance(
    pcm: Buffer,
    userId: string,
    speakerName: string,
    targetChannelId: string
  ): Promise<void> {
    // Require at least ~0.55s of stereo 48kHz PCM (48000 * 4 * 0.55 = 105,600 bytes)
    if (pcm.length < 100_000) return;
    if (computePcmRms(pcm) < 320) return;
    if (Date.now() - this.lastTranscribedAt < 1000) return;

    this.lastTranscribedAt = Date.now();
    const wav = Buffer.concat([createWavHeader(pcm.length, 48000, 2, 16), pcm]);

    try {
      const transcript = await geminiRateManager.transcribeSpeechAudio(wav);
      if (!transcript || transcript.length < 2) return;

      const mentionedCharacterIds = store
        .getCharacters()
        .filter((c) => transcript.toLowerCase().includes(c.name.toLowerCase()))
        .map((c) => c.id);

      await conversationEngine.handleDiscordInboundMessage({
        channelId: targetChannelId,
        authorId: userId,
        authorName: `${speakerName} (Voice)`,
        isSquadBot: false,
        content: transcript,
        mentionedCharacterIds,
        viaVoiceCall: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[VoiceListener] Transcription skipped:', msg);
    }
  }
}

export const discordVoiceListener = new DiscordVoiceListener();
