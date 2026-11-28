import { useEffect, useState } from 'react';
import {
  Brain,
  Pin,
  Plus,
  Save,
  Search,
  Sparkles,
  Trash2,
  Volume2,
} from 'lucide-react';
import type {
  ActivityKind,
  CharacterProfile,
  CharacterVoiceConfig,
  EmotionType,
  GeminiPrebuiltVoice,
  MemoryCategory,
  MemoryEntry,
  ModelDefinition,
  PresenceStatus,
  ResponseStyle,
  RetroVoiceStyle,
  TTSVoiceOption,
} from '../../shared/types';
import { api } from '../api/client';

interface StudioViewProps {
  characters: CharacterProfile[];
  memories: MemoryEntry[];
  models: ModelDefinition[];
  ttsVoices: TTSVoiceOption[];
  selectedCharacterId: string;
  squadActive: boolean;
  onSelectCharacter: (id: string) => void;
  onPreviewVoice: (
    characterId: string,
    text?: string,
    options?: {
      emotion?: EmotionType;
      deliveryCue?: string;
      voiceConfig?: Partial<CharacterVoiceConfig>;
    }
  ) => void;
  onNotify: (msg: string, level?: 'info' | 'error') => void;
  onRefresh: () => Promise<void>;
}

type StudioTab = 'personality' | 'memories' | 'voice' | 'model';

const EMOTION_AUDITIONS: Array<{ value: EmotionType; label: string; sample: string }> = [
  { value: 'neutral', label: 'Natural', sample: '' },
  { value: 'happiness', label: 'Happiness', sample: 'Oh no way, that genuinely just made my whole night!' },
  { value: 'excitement', label: 'Excitement', sample: 'Wait, are you serious right now?! Tell me everything immediately!' },
  { value: 'sadness', label: 'Sadness', sample: 'Yeah... I kinda figured it was going to turn out like that.' },
  { value: 'anger', label: 'Anger', sample: 'Seriously? After we talked about this twice, you still did it?' },
  { value: 'fear', label: 'Fear', sample: 'Hold on, did you hear that noise too? Please tell me that was just the wind.' },
  { value: 'confusion', label: 'Confusion', sample: 'Wait... what? None of those numbers actually add up to what you said.' },
  { value: 'surprise', label: 'Surprise', sample: 'Whoa—wait, how long have you been standing right there?!' },
  { value: 'sarcasm', label: 'Sarcasm', sample: 'Oh yeah, brilliant plan. Because that worked out so wonderfully last time.' },
];

const GEMINI_VOICE_CHOICES: Array<{ value: GeminiPrebuiltVoice; label: string }> = [
  { value: 'Puck', label: 'Puck — Youthful, Energetic Masculine' },
  { value: 'Kore', label: 'Kore — Smooth, Lower Feminine / Androgynous' },
  { value: 'Charon', label: 'Charon — Soft, Low, Calm Masculine' },
  { value: 'Zephyr', label: 'Zephyr — Bright, Expressive Feminine' },
  { value: 'Fenrir', label: 'Fenrir — Bold, Resonant Masculine' },
];

const MEMORY_CATEGORIES: Array<{ value: MemoryCategory; label: string }> = [
  { value: 'user_preference', label: 'User Preference' },
  { value: 'shared_event', label: 'Shared Event' },
  { value: 'inside_joke', label: 'Inside Joke' },
  { value: 'relationship', label: 'Relationship' },
  { value: 'opinion', label: 'Opinion' },
];

export function StudioView({
  characters,
  memories,
  models,
  ttsVoices,
  selectedCharacterId,
  squadActive,
  onSelectCharacter,
  onPreviewVoice,
  onNotify,
  onRefresh,
}: StudioViewProps) {
  const activeChar =
    characters.find((c) => c.id === selectedCharacterId) ?? characters[0];

  const [tab, setTab] = useState<StudioTab>('personality');
  const [saving, setSaving] = useState(false);
  const [confirmDeleteChar, setConfirmDeleteChar] = useState(false);

  // Editable personality & mood draft
  const [name, setName] = useState('');
  const [tagline, setTagline] = useState('');
  const [bio, setBio] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [humorStyle, setHumorStyle] = useState('');
  const [quirks, setQuirks] = useState('');
  const [exampleDialogue, setExampleDialogue] = useState('');
  const [interestsText, setInterestsText] = useState('');
  const [chattiness, setChattiness] = useState(3);
  const [autonomousEnabled, setAutonomousEnabled] = useState(true);
  const [currentMood, setCurrentMood] = useState('');
  const [presenceStatus, setPresenceStatus] = useState<PresenceStatus>('online');
  const [activityType, setActivityType] = useState<ActivityKind>('Playing');
  const [activityText, setActivityText] = useState('');

  // Voice draft (active character)
  const [ttsProvider, setTtsProvider] = useState<'gemini' | 'edge'>('edge');
  const [retroStyle, setRetroStyle] = useState<RetroVoiceStyle>('kinito');
  const [robotMix, setRobotMix] = useState(55);
  const [geminiVoiceName, setGeminiVoiceName] = useState<GeminiPrebuiltVoice>('Puck');
  const [voicePersonaPrompt, setVoicePersonaPrompt] = useState('');
  const [voiceName, setVoiceName] = useState('');
  const [rate, setRate] = useState(0);
  const [pitch, setPitch] = useState(0);
  const [samplePhrase, setSamplePhrase] = useState('');
  const [auditionEmotion, setAuditionEmotion] = useState<EmotionType>('neutral');

  // Independent 4-character voice mixer drafts
  const [mixerDrafts, setMixerDrafts] = useState<
    Record<
      string,
      {
        voiceName: string;
        retroStyle: RetroVoiceStyle;
        robotMix: number;
        rate: number;
        pitch: number;
        ttsProvider: 'gemini' | 'edge';
      }
    >
  >({});
  const [savingMixerId, setSavingMixerId] = useState<string | null>(null);

  // Model draft
  const [modelId, setModelId] = useState('gemini-4-hydrogen');
  const [responseStyle, setResponseStyle] = useState<ResponseStyle>('balanced');
  const [customModelId, setCustomModelId] = useState('');
  const [customModelLabel, setCustomModelLabel] = useState('');
  const [customModelRpm, setCustomModelRpm] = useState(10);
  const [customModelRpd, setCustomModelRpd] = useState(250);

  // Memory state
  const [memSearch, setMemSearch] = useState('');
  const [newFact, setNewFact] = useState('');
  const [newCat, setNewCat] = useState<MemoryCategory>('shared_event');
  const [newImp, setNewImp] = useState(3);
  const [newPinned, setNewPinned] = useState(false);
  const [extractBusy, setExtractBusy] = useState(false);

  useEffect(() => {
    if (!activeChar) return;
    setName(activeChar.name);
    setTagline(activeChar.tagline);
    setBio(activeChar.bio);
    setSystemPrompt(activeChar.personality.systemPrompt);
    setHumorStyle(activeChar.personality.humorStyle);
    setQuirks(activeChar.personality.quirks);
    setExampleDialogue(activeChar.personality.exampleDialogue);
    setInterestsText(activeChar.personality.interests.join(', '));
    setChattiness(activeChar.personality.chattiness);
    setAutonomousEnabled(activeChar.personality.autonomousEnabled);
    setCurrentMood(activeChar.mood.currentMood);
    setPresenceStatus(activeChar.mood.presenceStatus);
    setActivityType(activeChar.mood.activityType);
    setActivityText(activeChar.mood.activityText);
    setTtsProvider(activeChar.voiceConfig.ttsProvider ?? 'edge');
    setRetroStyle(activeChar.voiceConfig.retroStyle ?? 'kinito');
    setRobotMix(activeChar.voiceConfig.robotMix ?? 55);
    setGeminiVoiceName(activeChar.voiceConfig.geminiVoiceName ?? 'Puck');
    setVoicePersonaPrompt(activeChar.voiceConfig.voicePersonaPrompt ?? '');
    setVoiceName(activeChar.voiceConfig.voiceName);
    setRate(activeChar.voiceConfig.rate);
    setPitch(activeChar.voiceConfig.pitch);
    setSamplePhrase(activeChar.personality.exampleDialogue);
    setModelId(activeChar.modelConfig.modelId);
    setResponseStyle(activeChar.modelConfig.responseStyle);
    setConfirmDeleteChar(false);
  }, [activeChar?.id, activeChar?.updatedAt]);

  useEffect(() => {
    const next: Record<
      string,
      {
        voiceName: string;
        retroStyle: RetroVoiceStyle;
        robotMix: number;
        rate: number;
        pitch: number;
        ttsProvider: 'gemini' | 'edge';
      }
    > = {};
    for (const c of characters) {
      next[c.id] = {
        voiceName: c.voiceConfig.voiceName,
        retroStyle: c.voiceConfig.retroStyle ?? 'kinito',
        robotMix: c.voiceConfig.robotMix ?? 55,
        rate: c.voiceConfig.rate ?? 0,
        pitch: c.voiceConfig.pitch ?? 0,
        ttsProvider: c.voiceConfig.ttsProvider ?? 'edge',
      };
    }
    setMixerDrafts(next);
  }, [characters]);

  if (!activeChar) return null;

  const charMemories = memories
    .filter((m) => m.characterId === activeChar.id)
    .filter((m) =>
      memSearch.trim()
        ? m.fact.toLowerCase().includes(memSearch.toLowerCase()) ||
          m.category.toLowerCase().includes(memSearch.toLowerCase())
        : true
    );

  async function saveCharacterChanges() {
    setSaving(true);
    try {
      const selectedVoice = ttsVoices.find((v) => v.voiceName === voiceName);
      await api.updateCharacter(activeChar.id, {
        name: name.trim() || activeChar.name,
        tagline: tagline.trim(),
        bio: bio.trim(),
        personality: {
          systemPrompt: systemPrompt.trim(),
          humorStyle: humorStyle.trim(),
          quirks: quirks.trim(),
          exampleDialogue: exampleDialogue.trim(),
          interests: interestsText
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          chattiness,
          autonomousEnabled,
        },
        mood: {
          currentMood: currentMood.trim(),
          presenceStatus,
          activityType,
          activityText: activityText.trim(),
        },
        voiceConfig: {
          ttsProvider,
          retroStyle,
          robotMix,
          geminiVoiceName,
          voicePersonaPrompt: voicePersonaPrompt.trim(),
          voiceName,
          accentLabel:
            ttsProvider === 'gemini'
              ? `Gemini ${geminiVoiceName}`
              : `${retroStyle} · ${selectedVoice?.label.split(' ')[0] ?? activeChar.voiceConfig.accentLabel}`,
          rate,
          pitch,
          googleFallbackLang:
            selectedVoice?.googleLang ?? activeChar.voiceConfig.googleFallbackLang,
        },
        modelConfig: {
          modelId,
          responseStyle,
        },
      });
      onNotify(`Saved ${name.trim() || activeChar.name}'s settings.`);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleAddMemory(e: React.FormEvent) {
    e.preventDefault();
    if (!newFact.trim()) return;
    try {
      await api.addMemory(activeChar.id, {
        fact: newFact.trim(),
        category: newCat,
        importance: newImp,
        pinned: newPinned,
      });
      setNewFact('');
      setNewPinned(false);
      onNotify(`Added memory for ${activeChar.name}.`);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed adding memory', 'error');
    }
  }

  async function handleExtractMemories() {
    setExtractBusy(true);
    try {
      const res = await api.extractMemories(activeChar.id, 'group-lounge');
      onNotify(
        res.added > 0
          ? `${activeChar.name} distilled ${res.added} new memory item(s).`
          : 'No brand-new notable facts found in recent messages yet.'
      );
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Memory extraction failed', 'error');
    } finally {
      setExtractBusy(false);
    }
  }

  async function handleAddCustomModel(e: React.FormEvent) {
    e.preventDefault();
    if (!customModelId.trim() || !customModelLabel.trim()) return;
    try {
      const created = await api.addCustomModel({
        id: customModelId.trim(),
        label: customModelLabel.trim(),
        rpmLimit: customModelRpm,
        rpdLimit: customModelRpd,
        description: 'Custom Gemini model profile',
      });
      setModelId(created.id);
      setCustomModelId('');
      setCustomModelLabel('');
      onNotify(`Added ${created.label} to Model Registry.`);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed adding model', 'error');
    }
  }

  return (
    <div className="space-y-5">
      {/* Character Selector Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-[#1E293B] p-3">
        <div className="flex flex-wrap gap-2">
          {characters.map((c) => {
            const active = c.id === activeChar.id;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onSelectCharacter(c.id)}
                className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-medium transition-colors ${
                  active
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-900/60 text-slate-300 hover:bg-slate-800'
                }`}
              >
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: c.avatarColor }}
                />
                {c.name}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={saveCharacterChanges}
          disabled={saving}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50 whitespace-nowrap"
        >
          <Save className="h-4 w-4" />
          {saving ? 'Saving...' : 'Save Changes'}
        </button>
      </div>

      {/* Sub-Tabs */}
      <div className="flex gap-1 overflow-x-auto rounded-xl border border-slate-800 bg-[#1E293B] p-1">
        {(
          [
            { id: 'personality', label: 'Personality & Mood' },
            { id: 'memories', label: `Memories (${charMemories.length})` },
            { id: 'voice', label: 'Voice & Accents' },
            { id: 'model', label: 'AI Model Registry' },
          ] as Array<{ id: StudioTab; label: string }>
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`min-h-[44px] flex-1 rounded-lg px-4 py-2 text-xs font-medium transition-colors whitespace-nowrap md:text-sm ${
              tab === item.id
                ? 'bg-[#0F172A] text-slate-100'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Tab 1: Personality & Mood */}
      {tab === 'personality' && (
        <div className="space-y-5 rounded-2xl border border-slate-800 bg-[#1E293B] p-5">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="block space-y-1.5 text-sm">
              <span className="text-slate-300">Display Name</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </label>
            <label className="block space-y-1.5 text-sm">
              <span className="text-slate-300">Tagline</span>
              <input
                type="text"
                value={tagline}
                onChange={(e) => setTagline(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </label>
          </div>

          <label className="block space-y-1.5 text-sm">
            <span className="text-slate-300">Character Bio</span>
            <input
              type="text"
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
          </label>

          <label className="block space-y-1.5 text-sm">
            <span className="text-slate-300">Personality & System Prompt</span>
            <textarea
              rows={4}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-[#0F172A] p-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
          </label>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="block space-y-1.5 text-sm">
              <span className="text-slate-300">Humor Style</span>
              <input
                type="text"
                value={humorStyle}
                onChange={(e) => setHumorStyle(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </label>
            <label className="block space-y-1.5 text-sm">
              <span className="text-slate-300">Speech Quirks</span>
              <input
                type="text"
                value={quirks}
                onChange={(e) => setQuirks(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="block space-y-1.5 text-sm">
              <span className="text-slate-300">Example Dialogue</span>
              <input
                type="text"
                value={exampleDialogue}
                onChange={(e) => setExampleDialogue(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </label>
            <label className="block space-y-1.5 text-sm">
              <span className="text-slate-300">Interests (comma separated)</span>
              <input
                type="text"
                value={interestsText}
                onChange={(e) => setInterestsText(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-4 border-t border-slate-800 pt-4 md:grid-cols-4">
            <label className="block space-y-1.5 text-sm">
              <span className="text-slate-300">Current Mood</span>
              <input
                type="text"
                value={currentMood}
                onChange={(e) => setCurrentMood(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </label>

            <label className="block space-y-1.5 text-sm">
              <span className="text-slate-300">Discord Status</span>
              <select
                value={presenceStatus}
                onChange={(e) => setPresenceStatus(e.target.value as PresenceStatus)}
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-slate-100 focus:border-indigo-500 focus:outline-none"
              >
                <option value="online">Online</option>
                <option value="idle">Idle</option>
                <option value="dnd">Do Not Disturb</option>
              </select>
            </label>

            <label className="block space-y-1.5 text-sm">
              <span className="text-slate-300">Activity Type</span>
              <select
                value={activityType}
                onChange={(e) => setActivityType(e.target.value as ActivityKind)}
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-slate-100 focus:border-indigo-500 focus:outline-none"
              >
                <option value="Playing">Playing</option>
                <option value="Listening">Listening</option>
                <option value="Watching">Watching</option>
                <option value="Competing">Competing</option>
                <option value="Custom">Custom</option>
              </select>
            </label>

            <label className="block space-y-1.5 text-sm">
              <span className="text-slate-300">Activity Text</span>
              <input
                type="text"
                value={activityText}
                onChange={(e) => setActivityText(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-800 pt-4">
            <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2.5 text-sm text-slate-300">
              <input
                type="checkbox"
                checked={autonomousEnabled}
                onChange={(e) => setAutonomousEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-[#0F172A] text-indigo-600"
              />
              Allow autonomous conversation starts & mood shifts
            </label>

            <div className="flex items-center gap-3 text-sm text-slate-300">
              <span>Chattiness ({chattiness}/5)</span>
              <input
                type="range"
                min={1}
                max={5}
                value={chattiness}
                onChange={(e) => setChattiness(Number(e.target.value))}
                className="accent-indigo-500"
              />
            </div>
          </div>

          {!activeChar.isCoreFriend && (
            <div className="flex justify-end border-t border-slate-800 pt-4">
              {confirmDeleteChar ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await api.deleteCharacter(activeChar.id);
                      onNotify(`Deleted ${activeChar.name}.`);
                      onSelectCharacter('berrybaked');
                      await onRefresh();
                    }}
                    className="min-h-[44px] rounded-xl bg-rose-600 px-4 py-2 text-xs font-medium text-white"
                  >
                    Confirm Delete Character
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteChar(false)}
                    className="min-h-[44px] rounded-xl border border-slate-700 px-4 py-2 text-xs text-slate-300"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteChar(true)}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-rose-500/40 px-4 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/10"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete Custom Character
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Long-Term Memory Manager */}
      {tab === 'memories' && (
        <div className="space-y-5 rounded-2xl border border-slate-800 bg-[#1E293B] p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={memSearch}
                onChange={(e) => setMemSearch(e.target.value)}
                placeholder={`Search ${activeChar.name}'s memories...`}
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] pl-10 pr-4 text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </div>
            <button
              type="button"
              disabled={extractBusy}
              onClick={handleExtractMemories}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-indigo-500/40 bg-indigo-500/15 px-4 py-2 text-xs font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50 whitespace-nowrap"
            >
              <Sparkles className="h-4 w-4" />
              {extractBusy ? 'Distilling...' : 'Extract from Recent Chat'}
            </button>
          </div>

          <form
            onSubmit={handleAddMemory}
            className="grid grid-cols-1 gap-3 border-y border-slate-800 py-4 md:grid-cols-[1fr_170px_110px_auto]"
          >
            <input
              type="text"
              value={newFact}
              onChange={(e) => setNewFact(e.target.value)}
              placeholder={`Add a persistent fact or inside joke for ${activeChar.name}...`}
              className="min-h-[44px] rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
            <select
              value={newCat}
              onChange={(e) => setNewCat(e.target.value as MemoryCategory)}
              className="min-h-[44px] rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
            >
              {MEMORY_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
            <select
              value={newImp}
              onChange={(e) => setNewImp(Number(e.target.value))}
              className="min-h-[44px] rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
            >
              <option value={5}>Priority 5</option>
              <option value={4}>Priority 4</option>
              <option value={3}>Priority 3</option>
              <option value={2}>Priority 2</option>
              <option value={1}>Priority 1</option>
            </select>
            <button
              type="submit"
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-500"
            >
              <Plus className="h-4 w-4" />
              Add
            </button>
          </form>

          <div className="divide-y divide-slate-800">
            {charMemories.length === 0 ? (
              <div className="py-10 text-center text-sm text-slate-400">
                <Brain className="mx-auto mb-2 h-6 w-6 text-slate-500" />
                No matching memories stored for {activeChar.name} yet.
              </div>
            ) : (
              charMemories.map((mem) => (
                <div
                  key={mem.id}
                  className="flex flex-col gap-2 py-3.5 md:flex-row md:items-center md:justify-between"
                >
                  <div className="space-y-1">
                    <p className="text-sm text-slate-200">{mem.fact}</p>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                      <span>{mem.category.replace('_', ' ')}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">Importance {mem.importance}/5</span>
                      <span aria-hidden="true">·</span>
                      <span>{mem.source === 'auto' ? 'Auto-learned' : 'Manual'}</span>
                      {mem.pinned && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-indigo-300">Pinned</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        await api.updateMemory(mem.id, { pinned: !mem.pinned });
                        await onRefresh();
                      }}
                      className={`inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border px-2.5 text-xs ${
                        mem.pinned
                          ? 'border-indigo-500/40 bg-indigo-500/15 text-indigo-200'
                          : 'border-slate-700 text-slate-400 hover:text-slate-200'
                      }`}
                      title="Pin memory so it always stays in context"
                    >
                      <Pin className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteMemory(mem.id);
                        await onRefresh();
                      }}
                      className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border border-slate-700 text-slate-400 hover:border-rose-500/40 hover:text-rose-300"
                      title="Delete memory"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Tab 3: Retro Computer Voices & Independent 4-Friend Mixer */}
      {tab === 'voice' && (
        <div className="space-y-6">
          {/* Independent 4-Character Voice Customizer & Previewer */}
          <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#1E293B] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-100">
                  All 4 Squad Voices — Retro Computer Assistant Mixer
                </h3>
                <p className="text-xs text-slate-400">
                  Unlimited &amp; fast cute old-computer voices (KinitoPET / Microsoft Sam style) with subtle 15% emotion inflection only when characters feel emotion. Customize each friend independently and tap Preview immediately.
                </p>
              </div>
              <button
                type="button"
                disabled={savingMixerId === 'all'}
                onClick={async () => {
                  setSavingMixerId('all');
                  try {
                    for (const c of characters) {
                      const d = mixerDrafts[c.id];
                      if (!d) continue;
                      const picked = ttsVoices.find((v) => v.voiceName === d.voiceName);
                      await api.updateCharacter(c.id, {
                        voiceConfig: {
                          ...c.voiceConfig,
                          ttsProvider: d.ttsProvider,
                          voiceName: d.voiceName,
                          retroStyle: d.retroStyle,
                          robotMix: d.robotMix,
                          rate: d.rate,
                          pitch: d.pitch,
                          accentLabel: `${d.retroStyle} · ${picked?.label.split(' ')[0] ?? c.name}`,
                          googleFallbackLang: picked?.googleLang ?? c.voiceConfig.googleFallbackLang,
                        },
                      });
                    }
                    onNotify('Saved all 4 character voices!');
                    await onRefresh();
                  } catch (err) {
                    onNotify(err instanceof Error ? err.message : 'Failed saving voices', 'error');
                  } finally {
                    setSavingMixerId(null);
                  }
                }}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {savingMixerId === 'all' ? 'Saving All...' : 'Save All 4 Voices'}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {characters.map((c) => {
                const draft = mixerDrafts[c.id] ?? {
                  voiceName: c.voiceConfig.voiceName,
                  retroStyle: c.voiceConfig.retroStyle ?? 'kinito',
                  robotMix: c.voiceConfig.robotMix ?? 55,
                  rate: c.voiceConfig.rate ?? 0,
                  pitch: c.voiceConfig.pitch ?? 0,
                  ttsProvider: c.voiceConfig.ttsProvider ?? 'edge',
                };
                const updateDraft = (patch: Partial<typeof draft>) =>
                  setMixerDrafts((prev) => ({
                    ...prev,
                    [c.id]: { ...draft, ...patch },
                  }));

                return (
                  <div
                    key={c.id}
                    className="space-y-3 rounded-xl border border-slate-800 bg-[#0F172A]/80 p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className="h-3 w-3 rounded-full"
                          style={{ backgroundColor: c.avatarColor }}
                        />
                        <span className="font-semibold text-slate-100">{c.name}</span>
                      </div>
                      <span className="font-mono text-[11px] text-emerald-300">
                        {draft.ttsProvider === 'edge' ? 'Unlimited Retro' : 'Gemini + Retro'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <label className="block space-y-1 text-xs">
                        <span className="text-slate-400">Computer Voice Tone</span>
                        <select
                          value={draft.voiceName}
                          onChange={(e) => updateDraft({ voiceName: e.target.value })}
                          className="min-h-[40px] w-full rounded-lg border border-slate-700 bg-[#1E293B] px-2.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                        >
                          {ttsVoices.map((v) => (
                            <option key={v.voiceName} value={v.voiceName}>
                              {v.label}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="block space-y-1 text-xs">
                        <span className="text-slate-400">Retro Assistant Style</span>
                        <select
                          value={draft.retroStyle}
                          onChange={(e) =>
                            updateDraft({ retroStyle: e.target.value as RetroVoiceStyle })
                          }
                          className="min-h-[40px] w-full rounded-lg border border-slate-700 bg-[#1E293B] px-2.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                        >
                          <option value="kinito">Cute Buddy (KinitoPET-style)</option>
                          <option value="ms-sam">Classic PC (Microsoft Sam-style)</option>
                          <option value="retro-synth">Soft Retro Synth</option>
                          <option value="clean">Clean Voice (Minimal Robot)</option>
                        </select>
                      </label>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                      <label className="block text-xs">
                        <span className="text-slate-300 tabular-nums">
                          Pitch ({draft.pitch >= 0 ? `+${draft.pitch}` : draft.pitch}Hz)
                        </span>
                        <input
                          type="range"
                          min={-20}
                          max={25}
                          value={draft.pitch}
                          onChange={(e) => updateDraft({ pitch: Number(e.target.value) })}
                          className="mt-1.5 w-full accent-indigo-500"
                        />
                      </label>

                      <label className="block text-xs">
                        <span className="text-slate-300 tabular-nums">
                          Speed ({draft.rate >= 0 ? `+${draft.rate}` : draft.rate}%)
                        </span>
                        <input
                          type="range"
                          min={-30}
                          max={35}
                          value={draft.rate}
                          onChange={(e) => updateDraft({ rate: Number(e.target.value) })}
                          className="mt-1.5 w-full accent-indigo-500"
                        />
                      </label>

                      <label className="block text-xs">
                        <span className="text-slate-300 tabular-nums">
                          Robot ({draft.robotMix}%)
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={draft.robotMix}
                          onChange={(e) => updateDraft({ robotMix: Number(e.target.value) })}
                          className="mt-1.5 w-full accent-emerald-500"
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() =>
                          onPreviewVoice(c.id, c.personality.exampleDialogue, {
                            emotion: 'neutral',
                            voiceConfig: {
                              ...c.voiceConfig,
                              ttsProvider: draft.ttsProvider,
                              voiceName: draft.voiceName,
                              retroStyle: draft.retroStyle,
                              robotMix: draft.robotMix,
                              rate: draft.rate,
                              pitch: draft.pitch,
                            },
                          })
                        }
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs font-medium text-slate-100 hover:bg-slate-800"
                      >
                        <Volume2 className="h-3.5 w-3.5 text-indigo-400" />
                        Preview {c.name}
                      </button>

                      <button
                        type="button"
                        disabled={savingMixerId === c.id}
                        onClick={async () => {
                          setSavingMixerId(c.id);
                          try {
                            const picked = ttsVoices.find((v) => v.voiceName === draft.voiceName);
                            await api.updateCharacter(c.id, {
                              voiceConfig: {
                                ...c.voiceConfig,
                                ttsProvider: draft.ttsProvider,
                                voiceName: draft.voiceName,
                                retroStyle: draft.retroStyle,
                                robotMix: draft.robotMix,
                                rate: draft.rate,
                                pitch: draft.pitch,
                                accentLabel: `${draft.retroStyle} · ${picked?.label.split(' ')[0] ?? c.name}`,
                                googleFallbackLang:
                                  picked?.googleLang ?? c.voiceConfig.googleFallbackLang,
                              },
                            });
                            onNotify(`Saved ${c.name}'s voice.`);
                            await onRefresh();
                          } catch (err) {
                            onNotify(
                              err instanceof Error ? err.message : 'Save failed',
                              'error'
                            );
                          } finally {
                            setSavingMixerId(null);
                          }
                        }}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3 text-xs font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50"
                      >
                        <Save className="h-3.5 w-3.5" />
                        {savingMixerId === c.id ? 'Saving...' : 'Save'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Fine-Tuning & Discord Voice Test for Selected Character */}
          <div className="space-y-5 rounded-2xl border border-slate-800 bg-[#1E293B] p-5">
            <h3 className="text-base font-semibold text-slate-100">
              {activeChar.name} — Custom Test Line &amp; Discord Call Test
            </h3>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <label className="block space-y-1.5 text-sm">
                <span className="text-slate-300">Primary Voice Engine</span>
                <select
                  value={ttsProvider}
                  onChange={(e) => setTtsProvider(e.target.value as 'gemini' | 'edge')}
                  className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-slate-100 focus:border-indigo-500 focus:outline-none"
                >
                  <option value="edge">Unlimited Retro PC Voice (0 AI Quota)</option>
                  <option value="gemini">Gemini 3.8 Flash TTS (Acting · Auto Fallback)</option>
                </select>
              </label>

              <label className="block space-y-1.5 text-sm">
                <span className="text-slate-300">Retro Style</span>
                <select
                  value={retroStyle}
                  onChange={(e) => setRetroStyle(e.target.value as RetroVoiceStyle)}
                  className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-slate-100 focus:border-indigo-500 focus:outline-none"
                >
                  <option value="kinito">Cute Buddy (KinitoPET-style)</option>
                  <option value="ms-sam">Classic PC (Microsoft Sam-style)</option>
                  <option value="retro-synth">Soft Retro Synth</option>
                  <option value="clean">Clean Voice (Minimal Robot)</option>
                </select>
              </label>

              <label className="block space-y-1.5 text-sm">
                <span className="text-slate-300">Optional Gemini Voice (if Gemini selected)</span>
                <select
                  value={geminiVoiceName}
                  onChange={(e) => setGeminiVoiceName(e.target.value as GeminiPrebuiltVoice)}
                  className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-slate-100 focus:border-indigo-500 focus:outline-none"
                >
                  {GEMINI_VOICE_CHOICES.map((v) => (
                    <option key={v.value} value={v.value}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="grid grid-cols-1 gap-4 border-t border-slate-800 pt-4 md:grid-cols-4">
              <label className="block space-y-1.5 text-sm">
                <span className="text-slate-300">Base Voice Tone</span>
                <select
                  value={voiceName}
                  onChange={(e) => setVoiceName(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-slate-100 focus:border-indigo-500 focus:outline-none"
                >
                  {ttsVoices.map((v) => (
                    <option key={v.voiceName} value={v.voiceName}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1.5 text-sm">
                <span className="text-slate-300 tabular-nums">
                  Speed ({rate >= 0 ? `+${rate}` : rate}%)
                </span>
                <input
                  type="range"
                  min={-30}
                  max={35}
                  value={rate}
                  onChange={(e) => setRate(Number(e.target.value))}
                  className="mt-3 w-full accent-indigo-500"
                />
              </label>

              <label className="block space-y-1.5 text-sm">
                <span className="text-slate-300 tabular-nums">
                  Pitch ({pitch >= 0 ? `+${pitch}` : pitch}Hz)
                </span>
                <input
                  type="range"
                  min={-20}
                  max={25}
                  value={pitch}
                  onChange={(e) => setPitch(Number(e.target.value))}
                  className="mt-3 w-full accent-indigo-500"
                />
              </label>

              <label className="block space-y-1.5 text-sm">
                <span className="text-slate-300 tabular-nums">
                  Robotic Feel ({robotMix}%)
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={robotMix}
                  onChange={(e) => setRobotMix(Number(e.target.value))}
                  className="mt-3 w-full accent-emerald-500"
                />
              </label>
            </div>

            <div className="space-y-4 border-t border-slate-800 pt-4">
              <div className="space-y-2">
                <span className="block text-sm text-slate-300">
                  Subtle Emotion Hint (~15% gentle shift only when feeling emotion)
                </span>
                <div className="flex flex-wrap gap-2">
                  {EMOTION_AUDITIONS.map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => {
                        setAuditionEmotion(item.value);
                        if (item.sample) {
                          setSamplePhrase(item.sample);
                        } else {
                          setSamplePhrase(activeChar.personality.exampleDialogue);
                        }
                      }}
                      className={`min-h-[38px] rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors ${
                        auditionEmotion === item.value
                          ? 'border-indigo-500 bg-indigo-600/25 text-indigo-200'
                          : 'border-slate-700 bg-[#0F172A] text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="block space-y-1.5 text-sm">
                <span className="text-slate-300">Sample Line to Preview</span>
                <input
                  type="text"
                  value={samplePhrase}
                  onChange={(e) => setSamplePhrase(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </label>

              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() =>
                    onPreviewVoice(activeChar.id, samplePhrase, {
                      emotion: auditionEmotion,
                      voiceConfig: {
                        ...activeChar.voiceConfig,
                        ttsProvider,
                        retroStyle,
                        robotMix,
                        voiceName,
                        rate,
                        pitch,
                        geminiVoiceName,
                      },
                    })
                  }
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-700 bg-slate-900/70 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800"
                >
                  <Volume2 className="h-4 w-4" />
                  Preview Voice Live
                </button>

                {squadActive && (
                  <button
                    type="button"
                    onClick={() =>
                      api
                        .speakInDiscordVoice(activeChar.id, samplePhrase || activeChar.name, {
                          emotion: auditionEmotion,
                        })
                        .then(() =>
                          onNotify(
                            `Queued Discord voice line for ${activeChar.name}.`
                          )
                        )
                        .catch((e) =>
                          onNotify(e instanceof Error ? e.message : 'Discord voice error', 'error')
                        )
                    }
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-indigo-500/40 bg-indigo-500/15 px-4 py-2 text-sm font-medium text-indigo-200 hover:bg-indigo-500/25"
                  >
                    Speak in Discord Voice Channel
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab 4: AI Model Registry */}
      {tab === 'model' && (
        <div className="space-y-6 rounded-2xl border border-slate-800 bg-[#1E293B] p-5">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="block space-y-1.5 text-sm">
              <span className="text-slate-300">Model for {activeChar.name}</span>
              <select
                value={modelId}
                onChange={(e) => setModelId(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-slate-100 focus:border-indigo-500 focus:outline-none"
              >
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.rpmLimit} RPM · {m.rpdLimit}/day)
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1.5 text-sm">
              <span className="text-slate-300">Response Length & Style</span>
              <select
                value={responseStyle}
                onChange={(e) => setResponseStyle(e.target.value as ResponseStyle)}
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-slate-100 focus:border-indigo-500 focus:outline-none"
              >
                <option value="concise">Concise (1–2 snappy sentences)</option>
                <option value="balanced">Balanced (1–3 conversational sentences)</option>
                <option value="expressive">Expressive (2–4 vivid sentences)</option>
              </select>
            </label>
          </div>

          <div className="space-y-3 border-t border-slate-800 pt-4">
            <h3 className="text-sm font-semibold text-slate-200">Registered AI Models</h3>
            <div className="divide-y divide-slate-800">
              {models.map((m) => (
                <div
                  key={m.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
                >
                  <div>
                    <div className="font-medium text-slate-200">
                      {m.label}{' '}
                      <span className="font-mono text-xs text-slate-400">({m.id})</span>
                    </div>
                    <p className="text-xs text-slate-400">
                      {m.description} · Limit: {m.rpmLimit} RPM / {m.rpdLimit} RPD
                    </p>
                  </div>
                  {m.isCustom && (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteCustomModel(m.id);
                        await onRefresh();
                      }}
                      className="min-h-[38px] rounded-lg border border-slate-700 px-3 text-xs text-rose-300 hover:bg-rose-500/10"
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <form
            onSubmit={handleAddCustomModel}
            className="space-y-3 border-t border-slate-800 pt-4"
          >
            <h3 className="text-sm font-semibold text-slate-200">Add Future Gemini Model</h3>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <input
                type="text"
                value={customModelId}
                onChange={(e) => setCustomModelId(e.target.value)}
                placeholder="Model ID (e.g. gemini-4-hydrogen)"
                className="min-h-[44px] rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-sm text-slate-100"
              />
              <input
                type="text"
                value={customModelLabel}
                onChange={(e) => setCustomModelLabel(e.target.value)}
                placeholder="Display Name"
                className="min-h-[44px] rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-sm text-slate-100"
              />
              <input
                type="number"
                min={1}
                max={120}
                value={customModelRpm}
                onChange={(e) => setCustomModelRpm(Number(e.target.value))}
                placeholder="RPM limit"
                className="min-h-[44px] rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-sm text-slate-100 tabular-nums"
              />
              <button
                type="submit"
                className="min-h-[44px] rounded-xl border border-indigo-500/40 bg-indigo-500/15 px-4 text-sm font-medium text-indigo-200 hover:bg-indigo-500/25"
              >
                Register Model
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
