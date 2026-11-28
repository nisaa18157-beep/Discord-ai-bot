import type { CharacterProfile, MemoryCategory } from '../shared/types.ts';
import { eventBus } from './eventBus.ts';
import { store } from './store.ts';

interface ExtractedLocalFact {
  fact: string;
  category: MemoryCategory;
  importance: number;
}

const DURABLE_PATTERNS: Array<{
  regex: RegExp;
  category: MemoryCategory;
  importance: number;
  prefix: string;
}> = [
  {
    regex: /\b(?:my favorite|my fav)\s+([^.!?\n;]{3,80})/i,
    category: 'user_preference',
    importance: 4,
    prefix: 'User favorite: ',
  },
  {
    regex: /\b(?:i really love|i love|i adore|i enjoy)\s+([^.!?\n;]{3,80})/i,
    category: 'user_preference',
    importance: 4,
    prefix: 'User loves ',
  },
  {
    regex: /\b(?:i hate|i dislike|i really hate|i can't stand)\s+([^.!?\n;]{3,80})/i,
    category: 'user_preference',
    importance: 4,
    prefix: 'User dislikes ',
  },
  {
    regex: /\b(?:call me|my name is|you can call me)\s+([^.!?\n;,]{2,36})/i,
    category: 'relationship',
    importance: 5,
    prefix: 'User goes by ',
  },
  {
    regex: /\bremember(?:\s+that)?\s+([^.!?\n;]{5,90})/i,
    category: 'shared_event',
    importance: 4,
    prefix: 'Remembered: ',
  },
  {
    regex: /\b(?:we found|i found|discovered)\s+(diamonds?|a village|ancient city|spawner|stronghold|nether fortress|a spooky cave|a lush cave|a cave)/i,
    category: 'shared_event',
    importance: 4,
    prefix: 'Minecraft adventure: found ',
  },
];

function trimAtClauseBoundary(raw: string, maxLen = 75): string {
  const clauseStop = raw.split(/\s+(?:and\s+(?:we|i|they|he|she|you|it|my|our|now|then)|but|because|so)\b/i)[0] ?? raw;
  const cleaned = clauseStop.replace(/[,:;.\s!?]+$/g, '').trim();
  if (cleaned.length <= maxLen) return cleaned;
  const cut = cleaned.slice(0, maxLen);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 20 ? cut.slice(0, lastSpace) : cut).trim();
}

const MOOD_CUES: Array<{
  keywords: RegExp;
  perChar: Record<string, { currentMood: string; activityText?: string }>;
}> = [
  {
    keywords: /\b(diamond|diamonds|emerald|treasure|loot|chest|village)\b/i,
    perChar: {
      berrybaked: { currentMood: 'Hyped & celebration-ready' },
      vee: { currentMood: 'Quietly impressed' },
      astro: { currentMood: 'Wide-eyed & curious' },
      shelly: { currentMood: 'Bright & treasure-hyped' },
    },
  },
  {
    keywords: /\b(creeper|zombie|skeleton|lava|died|dead|scary|dark|cave)\b/i,
    perChar: {
      berrybaked: { currentMood: 'Startled & dramatic' },
      vee: { currentMood: 'Dryly unfazed' },
      astro: { currentMood: 'Cautious & alert' },
      shelly: { currentMood: 'Protective & watchful' },
    },
  },
  {
    keywords: /\b(bake|cake|bread|cookie|snack|food|hungry|tea|coffee|pastry)\b/i,
    perChar: {
      berrybaked: { currentMood: 'Cozy & snack-motivated', activityText: 'midnight pastry testing' },
      vee: { currentMood: 'Tea-snob cozy' },
      astro: { currentMood: 'Warm & relaxed' },
      shelly: { currentMood: 'Wholesome & hungry' },
    },
  },
  {
    keywords: /\b(star|stars|space|moon|planet|galaxy|sci-fi|music|synth)\b/i,
    perChar: {
      berrybaked: { currentMood: 'Dreamy & vibing' },
      vee: { currentMood: 'Synth-focused cool', activityText: 'modular synth sketches' },
      astro: { currentMood: 'Starstruck & curious', activityText: 'deep sky telemetry' },
      shelly: { currentMood: 'Peaceful & dreamy' },
    },
  },
];

function extractCandidateFacts(speakerName: string, text: string): ExtractedLocalFact[] {
  const clean = text.trim();
  if (clean.length < 6) return [];

  const results: ExtractedLocalFact[] = [];
  for (const rule of DURABLE_PATTERNS) {
    const match = clean.match(rule.regex);
    if (!match?.[1]) continue;
    const snippet = trimAtClauseBoundary(match[1], 75);
    if (snippet.length < 3) continue;
    const fact = `${rule.prefix}${snippet}${speakerName.includes('[MC]') ? ' (in Minecraft)' : ''}`;
    results.push({
      fact,
      category: rule.category,
      importance: rule.importance,
    });
  }
  return results.slice(0, 2);
}

class LocalCharacterEngine {
  /**
   * 100% local zero-API memory distiller: saves durable preferences & adventure milestones
   * without spending any Gemini API calls.
   */
  extractMemoriesLocally(
    characterIds: string[],
    speakerName: string,
    messageText: string
  ): number {
    const facts = extractCandidateFacts(speakerName, messageText);
    if (facts.length === 0) return 0;

    let added = 0;
    const now = new Date().toISOString();

    for (const charId of characterIds) {
      const existing = store.getMemories(charId);
      for (const item of facts) {
        const duplicate = existing.some(
          (m) => m.fact.toLowerCase() === item.fact.toLowerCase()
        );
        if (!duplicate) {
          store.addMemory({
            id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            characterId: charId,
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
    }

    return added;
  }

  /**
   * 100% local zero-API mood engine: updates character moods organically from chat context
   * and time of day without burning Gemini API quota.
   */
  updateMoodsLocally(text: string, characterIds: string[]): void {
    if (!text.trim()) return;
    for (const cue of MOOD_CUES) {
      if (!cue.keywords.test(text)) continue;
      for (const charId of characterIds) {
        const nextMood = cue.perChar[charId];
        if (!nextMood) continue;
        const current = store.getCharacter(charId);
        if (!current || current.mood.currentMood === nextMood.currentMood) continue;
        const updated = store.updateCharacter(charId, (prev) => ({
          ...prev,
          mood: {
            ...prev.mood,
            currentMood: nextMood.currentMood,
            ...(nextMood.activityText ? { activityText: nextMood.activityText } : {}),
          },
        }));
        if (updated) {
          eventBus.emit({ type: 'character_updated', payload: updated });
        }
      }
      break;
    }
  }

  /**
   * 100% local zero-API responder picker: scores characters by interest match, chattiness,
   * and cooldown so the most fitting friends naturally join the conversation.
   */
  pickBestResponders(params: {
    text: string;
    candidates: CharacterProfile[];
    lastReplyAtByChar: Map<string, number>;
    cooldownMs: number;
    desiredCount?: number;
  }): CharacterProfile[] {
    const { text, candidates, lastReplyAtByChar, cooldownMs } = params;
    if (candidates.length === 0) return [];

    const lower = text.toLowerCase();
    const mentioned = candidates.filter((c) => lower.includes(c.name.toLowerCase()));
    if (mentioned.length > 0) {
      return mentioned;
    }

    const now = Date.now();
    const scored = candidates.map((char) => {
      let score = char.personality.chattiness * 2 + Math.random() * 4;
      const lastReply = lastReplyAtByChar.get(char.id) ?? 0;
      if (now - lastReply >= cooldownMs) {
        score += 6;
      } else {
        score -= 4;
      }

      for (const interest of char.personality.interests) {
        const words = interest.toLowerCase().split(/\s+/).filter((w) => w.length > 3);
        if (words.some((w) => lower.includes(w))) {
          score += 5;
        }
      }

      return { char, score };
    });

    scored.sort((a, b) => b.score - a.score);
    const count =
      params.desiredCount ??
      (scored.length > 1 && (lower.includes('?') || lower.length > 28 || Math.random() < 0.45)
        ? 2
        : 1);

    return scored.slice(0, Math.min(count, scored.length)).map((s) => s.char);
  }
}

export const localCharacterEngine = new LocalCharacterEngine();
