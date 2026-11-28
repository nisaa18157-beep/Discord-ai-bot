import { useState } from 'react';
import {
  MessageSquare,
  Mic,
  Plus,
  Power,
  RefreshCw,
  SlidersHorizontal,
  Volume2,
  X,
} from 'lucide-react';
import type {
  CharacterProfile,
  EmotionType,
  GeminiPrebuiltVoice,
  MemoryEntry,
  ModelDefinition,
  SquadSettings,
  TokenStatus,
  TTSVoiceOption,
  VoiceQueueState,
} from '../../shared/types';
import { api } from '../api/client';

interface RosterViewProps {
  characters: CharacterProfile[];
  memories: MemoryEntry[];
  models: ModelDefinition[];
  ttsVoices: TTSVoiceOption[];
  tokenStatus: Record<string, TokenStatus>;
  settings: SquadSettings;
  squadActive: boolean;
  voiceQueue: VoiceQueueState;
  onInspectCharacter: (characterId: string) => void;
  onOpenDm: (characterId: string) => void;
  onOpenSystem: () => void;
  onPreviewVoice: (
    characterId: string,
    text?: string,
    options?: { emotion?: EmotionType; deliveryCue?: string }
  ) => void;
  onNotify: (msg: string, level?: 'info' | 'error') => void;
  onRefresh: () => Promise<void>;
}

const AVATAR_PALETTE = [
  '#F59E0B',
  '#06B6D4',
  '#818CF8',
  '#10B981',
  '#F43F5E',
  '#A855F7',
  '#EC4899',
];

export function RosterView({
  characters,
  memories,
  models,
  ttsVoices,
  tokenStatus,
  settings,
  squadActive,
  voiceQueue,
  onInspectCharacter,
  onOpenDm,
  onOpenSystem,
  onPreviewVoice,
  onNotify,
  onRefresh,
}: RosterViewProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [squadBusy, setSquadBusy] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);

  // Create character form state
  const [newName, setNewName] = useState('');
  const [newTagline, setNewTagline] = useState('');
  const [newBio, setNewBio] = useState('');
  const [newPrompt, setNewPrompt] = useState('');
  const [newHumor, setNewHumor] = useState('Witty, warm & conversational');
  const [newQuirks, setNewQuirks] = useState('Casual Discord texting style');
  const [newExample, setNewExample] = useState('');
  const [newColor, setNewColor] = useState(AVATAR_PALETTE[4]);
  const [newModelId, setNewModelId] = useState('gemini-4-hydrogen');
  const [newGeminiVoice, setNewGeminiVoice] = useState<GeminiPrebuiltVoice>('Puck');
  const [newVoiceName, setNewVoiceName] = useState(ttsVoices[0]?.voiceName ?? 'en-US-AndrewNeural');
  const [creating, setCreating] = useState(false);

  const onlineCount = characters.filter(
    (c) => c.discordBinding.runtimeStatus === 'online' || c.discordBinding.runtimeStatus === 'speaking'
  ).length;
  const configuredTokenCount = characters.filter((c) => tokenStatus[c.id]?.hasToken).length;

  async function handleToggleSquad() {
    setSquadBusy(true);
    try {
      if (squadActive) {
        await api.stopSquad();
        onNotify('Discord squad disconnected.');
      } else {
        const res = await api.startSquad();
        if (res.started.length === 0) {
          onNotify(
            res.errors[0]?.error ||
              'No bot tokens configured yet. Add your 4 Discord bot tokens in System.',
            'error'
          );
        } else if (res.errors.length > 0) {
          onNotify(
            `Started ${res.started.length} bot(s). ${res.errors.length} failed: ${res.errors[0].error}`,
            'error'
          );
        } else {
          onNotify(`Connected ${res.started.length} Discord friend(s)!`);
        }
      }
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to toggle squad', 'error');
    } finally {
      setSquadBusy(false);
    }
  }

  async function handleToggleBot(char: CharacterProfile) {
    setBusyId(char.id);
    try {
      const isUp =
        char.discordBinding.runtimeStatus === 'online' ||
        char.discordBinding.runtimeStatus === 'speaking' ||
        char.discordBinding.runtimeStatus === 'connecting';
      if (isUp) {
        await api.stopBot(char.id);
        onNotify(`${char.name} disconnected from Discord.`);
      } else {
        await api.startBot(char.id);
        onNotify(`${char.name} is online in Discord.`);
      }
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : `Failed toggling ${char.name}`, 'error');
    } finally {
      setBusyId(null);
    }
  }

  async function handleSyncBotCommands(char: CharacterProfile) {
    setSyncingId(char.id);
    try {
      const res = await api.syncBotCommands(char.id);
      onNotify(
        `Cleared old commands and synced ${char.name}'s new slash commands across ${res.guildsSynced} server(s).`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : `Command sync failed for ${char.name}`, 'error');
    } finally {
      setSyncingId(null);
    }
  }

  async function handleSyncSquadCommands() {
    setSyncingAll(true);
    try {
      const res = await api.syncSquadCommands();
      if (res.synced.length === 0) {
        onNotify(res.errors[0]?.error || 'No bot tokens saved to sync.', 'error');
      } else if (res.errors.length > 0) {
        onNotify(
          `Synced ${res.synced.length} bot(s), ${res.errors.length} failed: ${res.errors[0].error}`,
          'error'
        );
      } else {
        onNotify(`Cleared old commands and synced slash menus for ${res.synced.length} bot(s).`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Squad command sync failed', 'error');
    } finally {
      setSyncingAll(false);
    }
  }

  async function handleCreateCharacter(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) {
      onNotify('Please give your new character a name.', 'error');
      return;
    }
    setCreating(true);
    try {
      const created = await api.createCharacter({
        name: newName.trim(),
        tagline: newTagline.trim() || 'Custom AI friend',
        bio: newBio.trim() || `${newName.trim()} joined SquadLounge.`,
        avatarColor: newColor,
        personality: {
          systemPrompt:
            newPrompt.trim() ||
            `You are ${newName.trim()}, a genuine, conversational friend hanging out in SquadLounge.`,
          humorStyle: newHumor.trim(),
          quirks: newQuirks.trim(),
          exampleDialogue:
            newExample.trim() || `hey everyone, what did I miss while I was making tea?`,
          interests: ['late-night chats', 'music', 'games'],
          autonomousEnabled: true,
          chattiness: 3,
        },
        modelConfig: {
          modelId: newModelId,
          responseStyle: 'balanced',
        },
        voiceConfig: {
          ttsProvider: 'gemini',
          geminiVoiceName: newGeminiVoice,
          voicePersonaPrompt: `Natural expressive ${newGeminiVoice} character voice`,
          voiceName: newVoiceName,
          accentLabel: `Gemini ${newGeminiVoice}`,
          rate: 0,
          pitch: 0,
          googleFallbackLang:
            ttsVoices.find((v) => v.voiceName === newVoiceName)?.googleLang || 'en-US',
        },
      });
      setShowCreateModal(false);
      setNewName('');
      setNewTagline('');
      setNewBio('');
      setNewPrompt('');
      setNewExample('');
      onNotify(`Created ${created.name}!`);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed creating character', 'error');
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Top Summary & Squad Control Strip */}
      <section className="flex flex-col gap-4 rounded-2xl border border-slate-800 bg-[#1E293B] p-5 md:flex-row md:items-center md:justify-between">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-slate-100 md:text-2xl">
            Character Roster & Discord Squad
          </h1>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-slate-400">
            <span className="tabular-nums">
              {onlineCount}/{characters.length} online in Discord
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{configuredTokenCount} bot tokens saved</span>
            <span aria-hidden="true">·</span>
            <span>
              {settings.ownerDiscordId
                ? `Voice auto-follow active`
                : 'Owner Discord ID needed for voice auto-follow'}
            </span>
          </div>
          {voiceQueue.currentlySpeakingName && (
            <p className="pt-1 text-xs font-medium text-indigo-300">
              Speaking in Discord voice: {voiceQueue.currentlySpeakingName}
              {voiceQueue.currentlySpeakingEmotion &&
              voiceQueue.currentlySpeakingEmotion !== 'neutral'
                ? ` (${voiceQueue.currentlySpeakingEmotion})`
                : ''}
              {voiceQueue.pendingCount > 0 ? ` · ${voiceQueue.pendingCount} waiting` : ''}
            </p>
          )}
          {!voiceQueue.currentlySpeakingName &&
            voiceQueue.isListening &&
            voiceQueue.listeningBotName && (
              <p className="pt-1 text-xs font-medium text-emerald-300">
                Listening in Discord voice via {voiceQueue.listeningBotName}
              </p>
            )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-700 bg-slate-900/70 px-4 py-2 text-sm font-medium text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            New Character
          </button>

          {configuredTokenCount > 0 && (
            <button
              type="button"
              onClick={handleSyncSquadCommands}
              disabled={syncingAll}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-700 bg-slate-900/70 px-4 py-2 text-sm font-medium text-slate-200 transition-colors hover:border-slate-600 hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap shrink-0"
              title="Wipe old slash commands and register SquadLounge commands"
            >
              <RefreshCw className={`h-4 w-4 ${syncingAll ? 'animate-spin' : ''}`} />
              {syncingAll ? 'Syncing...' : 'Sync Slash Commands'}
            </button>
          )}

          {configuredTokenCount === 0 ? (
            <button
              type="button"
              onClick={onOpenSystem}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-indigo-500 whitespace-nowrap shrink-0"
            >
              Configure Bot Tokens
            </button>
          ) : (
            <button
              type="button"
              onClick={handleToggleSquad}
              disabled={squadBusy}
              className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl px-5 py-2 text-sm font-medium text-white transition-colors whitespace-nowrap shrink-0 ${
                squadActive
                  ? 'bg-rose-600 hover:bg-rose-500'
                  : 'bg-indigo-600 hover:bg-indigo-500'
              } disabled:opacity-60`}
            >
              <Power className="h-4 w-4" />
              {squadBusy
                ? 'Working...'
                : squadActive
                  ? 'Stop Discord Squad'
                  : 'Start Discord Squad'}
            </button>
          )}
        </div>
      </section>

      {/* Character Cards Grid */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {characters.map((char) => {
          const charMemories = memories.filter((m) => m.characterId === char.id);
          const tokenInfo = tokenStatus[char.id];
          const status = char.discordBinding.runtimeStatus;
          const isOnline = status === 'online' || status === 'speaking';
          const statusLabel =
            status === 'speaking'
              ? 'Speaking'
              : status === 'online'
                ? 'Online'
                : status === 'connecting'
                  ? 'Connecting'
                  : status === 'error'
                    ? 'Error'
                    : 'Offline';

          return (
            <article
              key={char.id}
              className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-[#1E293B] p-5 transition-colors hover:border-slate-700"
            >
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-base font-semibold text-slate-950"
                      style={{ backgroundColor: char.avatarColor }}
                    >
                      {char.name.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <h2 className="truncate text-lg font-semibold text-slate-100">
                        {char.name}
                      </h2>
                      <p className="truncate text-sm text-slate-400">{char.tagline}</p>
                    </div>
                  </div>

                  <span
                    className={`shrink-0 text-xs font-medium ${
                      status === 'speaking'
                        ? 'text-indigo-300'
                        : isOnline
                          ? 'text-emerald-400'
                          : status === 'error'
                            ? 'text-rose-400'
                            : 'text-slate-400'
                    }`}
                  >
                    {statusLabel}
                  </span>
                </div>

                {/* Unboxed metadata row (zero-pill discipline) */}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
                  <span className="font-mono text-slate-300">{char.modelConfig.modelId}</span>
                  <span aria-hidden="true">·</span>
                  <span>{char.voiceConfig.accentLabel}</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{charMemories.length} memories</span>
                  <span aria-hidden="true">·</span>
                  <span
                    className={
                      char.minecraftRuntime.status === 'online'
                        ? 'text-emerald-300'
                        : 'text-slate-400'
                    }
                  >
                    MC: {char.minecraftConfig.username}
                    {char.minecraftRuntime.status === 'online' ? ' (In-game)' : ''}
                  </span>
                  {char.discordBinding.voiceChannelName && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 text-emerald-300">
                        <Mic className="h-3 w-3" />
                        {char.discordBinding.voiceChannelName}
                      </span>
                    </>
                  )}
                </div>

                {/* Mood & Activity */}
                <div className="space-y-1 border-t border-slate-800/80 pt-3 text-sm">
                  <p className="text-slate-300">
                    <span className="text-slate-400">Mood: </span>
                    {char.mood.currentMood}
                  </p>
                  <p className="text-slate-400">
                    {char.mood.activityType} {char.mood.activityText}
                  </p>
                  {char.discordBinding.lastError && (
                    <p className="pt-1 text-xs text-rose-400">{char.discordBinding.lastError}</p>
                  )}
                </div>
              </div>

              {/* Action Row (44px+ touch targets for Android tablet) */}
              <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-4">
                <button
                  type="button"
                  onClick={() => onInspectCharacter(char.id)}
                  className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 whitespace-nowrap"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  Edit & Memory
                </button>

                <button
                  type="button"
                  onClick={() => onOpenDm(char.id)}
                  className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 whitespace-nowrap"
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  1-on-1 Chat
                </button>

                <button
                  type="button"
                  onClick={() => onPreviewVoice(char.id)}
                  title="Preview voice on this device"
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-700 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800"
                >
                  <Volume2 className="h-4 w-4" />
                </button>

                {tokenInfo?.hasToken ? (
                  <>
                    <button
                      type="button"
                      disabled={syncingId === char.id}
                      onClick={() => handleSyncBotCommands(char)}
                      title="Wipe old slash commands & sync SquadLounge commands"
                      className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-slate-700 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-300 transition-colors hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${syncingId === char.id ? 'animate-spin' : ''}`}
                      />
                      Sync /
                    </button>
                    <button
                      type="button"
                      disabled={busyId === char.id}
                      onClick={() => handleToggleBot(char)}
                      className={`inline-flex min-h-[44px] items-center justify-center rounded-xl px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                        isOnline
                          ? 'border border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                          : 'border border-indigo-500/40 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25'
                      } disabled:opacity-50`}
                    >
                      {busyId === char.id ? '...' : isOnline ? 'Disconnect' : 'Connect'}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={onOpenSystem}
                    className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-700/80 px-3 py-2 text-xs font-medium text-slate-400 transition-colors hover:text-slate-200 whitespace-nowrap"
                  >
                    Add Token
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </section>

      {/* Create Character Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 backdrop-blur-sm md:items-center md:p-6">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-t-3xl border border-slate-700 bg-[#1E293B] p-6 md:rounded-2xl">
            <div className="mb-5 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold text-slate-100">Create New AI Character</h2>
                <p className="text-xs text-slate-400">
                  Add a new persona with its own memory, model, and voice preset.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleCreateCharacter} className="space-y-4">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <label className="block space-y-1.5 text-sm">
                  <span className="text-slate-300">Character Name</span>
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="e.g. Pixel"
                    className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </label>

                <label className="block space-y-1.5 text-sm">
                  <span className="text-slate-300">Tagline</span>
                  <input
                    type="text"
                    value={newTagline}
                    onChange={(e) => setNewTagline(e.target.value)}
                    placeholder="Short one-line vibe"
                    className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </label>
              </div>

              <div className="space-y-1.5 text-sm">
                <span className="text-slate-300">Avatar Accent Color</span>
                <div className="flex flex-wrap gap-2.5 pt-1">
                  {AVATAR_PALETTE.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => setNewColor(hex)}
                      className={`h-9 w-9 rounded-full border-2 transition-transform ${
                        newColor === hex ? 'scale-110 border-white' : 'border-transparent'
                      }`}
                      style={{ backgroundColor: hex }}
                      aria-label={`Select color ${hex}`}
                    />
                  ))}
                </div>
              </div>

              <label className="block space-y-1.5 text-sm">
                <span className="text-slate-300">Bio</span>
                <input
                  type="text"
                  value={newBio}
                  onChange={(e) => setNewBio(e.target.value)}
                  placeholder="Who are they and how do they fit into the friend group?"
                  className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </label>

              <label className="block space-y-1.5 text-sm">
                <span className="text-slate-300">Personality & System Instructions</span>
                <textarea
                  rows={3}
                  value={newPrompt}
                  onChange={(e) => setNewPrompt(e.target.value)}
                  placeholder="Describe their voice, temperament, boundaries, and how they talk..."
                  className="w-full rounded-xl border border-slate-700 bg-[#0F172A] p-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <label className="block space-y-1.5 text-sm">
                  <span className="text-slate-300">Humor Style</span>
                  <input
                    type="text"
                    value={newHumor}
                    onChange={(e) => setNewHumor(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </label>
                <label className="block space-y-1.5 text-sm">
                  <span className="text-slate-300">Speech Quirks</span>
                  <input
                    type="text"
                    value={newQuirks}
                    onChange={(e) => setNewQuirks(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </label>
              </div>

              <label className="block space-y-1.5 text-sm">
                <span className="text-slate-300">Example Line</span>
                <input
                  type="text"
                  value={newExample}
                  onChange={(e) => setNewExample(e.target.value)}
                  placeholder="A sample message showing how they naturally sound"
                  className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <label className="block space-y-1.5 text-sm">
                  <span className="text-slate-300">AI Model</span>
                  <select
                    value={newModelId}
                    onChange={(e) => setNewModelId(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-slate-100 focus:border-indigo-500 focus:outline-none"
                  >
                    {models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label} ({m.id})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1.5 text-sm">
                  <span className="text-slate-300">Emotional AI Voice</span>
                  <select
                    value={newGeminiVoice}
                    onChange={(e) => {
                      const chosen = e.target.value as GeminiPrebuiltVoice;
                      setNewGeminiVoice(chosen);
                      const fallbackMap: Record<GeminiPrebuiltVoice, string> = {
                        Puck: 'en-US-AndrewNeural',
                        Kore: 'en-GB-SoniaNeural',
                        Charon: 'en-GB-RyanNeural',
                        Zephyr: 'en-US-AvaNeural',
                        Fenrir: 'en-AU-WilliamNeural',
                      };
                      setNewVoiceName(fallbackMap[chosen]);
                    }}
                    className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-slate-100 focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="Puck">Puck — Youthful Energetic Masculine</option>
                    <option value="Kore">Kore — Smooth Lower Feminine/Androgynous</option>
                    <option value="Charon">Charon — Soft Low Calm Masculine</option>
                    <option value="Zephyr">Zephyr — Bright Expressive Feminine</option>
                    <option value="Fenrir">Fenrir — Bold Resonant Masculine</option>
                  </select>
                </label>
              </div>

              <div className="flex justify-end gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="min-h-[44px] rounded-xl border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="min-h-[44px] rounded-xl bg-indigo-600 px-5 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  {creating ? 'Creating...' : 'Create Character'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
