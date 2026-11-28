import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Download,
  KeyRound,
  Save,
  Smartphone,
  Upload,
} from 'lucide-react';
import type {
  CharacterProfile,
  QuotaTelemetry,
  SquadSettings,
  TokenStatus,
} from '../../shared/types';
import { api } from '../api/client';

interface SystemViewProps {
  characters: CharacterProfile[];
  settings: SquadSettings;
  tokenStatus: Record<string, TokenStatus>;
  quota: QuotaTelemetry;
  onNotify: (msg: string, level?: 'info' | 'error') => void;
  onRefresh: () => Promise<void>;
}

export function SystemView({
  characters,
  settings,
  tokenStatus,
  quota,
  onNotify,
  onRefresh,
}: SystemViewProps) {
  const [ownerDiscordId, setOwnerDiscordId] = useState(settings.ownerDiscordId);
  const [primaryGuildId, setPrimaryGuildId] = useState(settings.primaryGuildId);
  const [primaryTextChannelId, setPrimaryTextChannelId] = useState(settings.primaryTextChannelId);
  const [primaryVoiceChannelId, setPrimaryVoiceChannelId] = useState(
    settings.primaryVoiceChannelId || ''
  );
  const [tokenInputs, setTokenInputs] = useState<Record<string, string>>({});
  const [savingCreds, setSavingCreds] = useState(false);
  const [joiningVoice, setJoiningVoice] = useState(false);

  const [autoJoinVoice, setAutoJoinVoice] = useState(settings.autoJoinVoice);
  const [speakReplies, setSpeakReplies] = useState(settings.speakDiscordTextReplies);
  const [listenInVoice, setListenInVoice] = useState(settings.listenInVoice);
  const [voiceListenerCharacterId, setVoiceListenerCharacterId] = useState(
    settings.voiceListenerCharacterId || 'berrybaked'
  );
  const [autonomousEnabled, setAutonomousEnabled] = useState(settings.autonomousEnabled);
  const [autonomousInterval, setAutonomousInterval] = useState(settings.autonomousIntervalMinutes);
  const [maxAiTurns, setMaxAiTurns] = useState(settings.maxAiToAiTurns);
  const [minCooldown, setMinCooldown] = useState(settings.minReplyCooldownSec);
  const [savingBehavior, setSavingBehavior] = useState(false);

  useEffect(() => {
    setOwnerDiscordId(settings.ownerDiscordId);
    setPrimaryGuildId(settings.primaryGuildId);
    setPrimaryTextChannelId(settings.primaryTextChannelId);
    setPrimaryVoiceChannelId(settings.primaryVoiceChannelId || '');
    setAutoJoinVoice(settings.autoJoinVoice);
    setSpeakReplies(settings.speakDiscordTextReplies);
    setListenInVoice(settings.listenInVoice);
    setVoiceListenerCharacterId(settings.voiceListenerCharacterId || 'berrybaked');
    setAutonomousEnabled(settings.autonomousEnabled);
    setAutonomousInterval(settings.autonomousIntervalMinutes);
    setMaxAiTurns(settings.maxAiToAiTurns);
    setMinCooldown(settings.minReplyCooldownSec);
  }, [settings]);

  async function handleSaveCredentials(e: React.FormEvent) {
    e.preventDefault();
    setSavingCreds(true);
    try {
      await api.saveCredentials({
        tokens: tokenInputs,
        ownerDiscordId,
        primaryGuildId,
        primaryTextChannelId,
        primaryVoiceChannelId,
      });
      setTokenInputs({});
      onNotify('Discord IDs & bot tokens saved securely on server.');
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed saving credentials', 'error');
    } finally {
      setSavingCreds(false);
    }
  }

  async function handleJoinVoiceNow() {
    setJoiningVoice(true);
    try {
      const res = await api.joinSquadVoice();
      onNotify(`Squad joined voice call "${res.channelName || 'voice'}"!`);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed joining voice call', 'error');
    } finally {
      setJoiningVoice(false);
    }
  }

  async function handleSaveBehavior() {
    setSavingBehavior(true);
    try {
      await api.updateSettings({
        autoJoinVoice,
        speakDiscordTextReplies: speakReplies,
        listenInVoice,
        voiceListenerCharacterId,
        autonomousEnabled,
        autonomousIntervalMinutes: autonomousInterval,
        maxAiToAiTurns: maxAiTurns,
        minReplyCooldownSec: minCooldown,
      });
      onNotify('Saved voice, autonomy, and anti-loop settings.');
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed saving settings', 'error');
    } finally {
      setSavingBehavior(false);
    }
  }

  async function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      await api.importWorkspace(parsed);
      onNotify('Imported workspace characters, memories, and chat history!');
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Invalid backup file', 'error');
    } finally {
      e.target.value = '';
    }
  }

  return (
    <div className="space-y-6">
      {/* Section 1: Discord Bot Tokens & IDs */}
      <section className="rounded-2xl border border-slate-800 bg-[#1E293B] p-5">
        <div className="mb-4 flex items-center gap-2.5">
          <KeyRound className="h-5 w-5 text-indigo-400" />
          <div>
            <h2 className="text-lg font-semibold text-slate-100">
              Discord Bot Credentials & Channel Targets
            </h2>
            <p className="text-xs text-slate-400">
              Tokens are saved exclusively on your Node.js server and never sent back to the
              browser. Enable Developer Mode in Discord to copy User/Channel IDs.
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveCredentials} className="space-y-5">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
            <label className="block space-y-1.5 text-sm">
              <span className="text-slate-300">Your Discord User ID (for Voice Follow)</span>
              <input
                type="text"
                value={ownerDiscordId}
                onChange={(e) => setOwnerDiscordId(e.target.value)}
                placeholder="e.g. 123456789012345678"
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 font-mono text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </label>
            <label className="block space-y-1.5 text-sm">
              <span className="text-slate-300">Primary Text Channel ID</span>
              <input
                type="text"
                value={primaryTextChannelId}
                onChange={(e) => setPrimaryTextChannelId(e.target.value)}
                placeholder="Channel ID for squad chat"
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 font-mono text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </label>
            <label className="block space-y-1.5 text-sm">
              <span className="text-slate-300">Primary Voice Call ID</span>
              <input
                type="text"
                value={primaryVoiceChannelId}
                onChange={(e) => setPrimaryVoiceChannelId(e.target.value)}
                placeholder="Voice channel ID to auto-join"
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 font-mono text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </label>
            <label className="block space-y-1.5 text-sm">
              <span className="text-slate-300">Discord Server (Guild) ID</span>
              <input
                type="text"
                value={primaryGuildId}
                onChange={(e) => setPrimaryGuildId(e.target.value)}
                placeholder="Discord server ID"
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 font-mono text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </label>
          </div>

          <div className="divide-y divide-slate-800 border-t border-slate-800">
            {characters.map((char) => {
              const status = tokenStatus[char.id];
              return (
                <div
                  key={char.id}
                  className="grid grid-cols-1 gap-3 py-3.5 md:grid-cols-[200px_1fr_auto] md:items-center"
                >
                  <div>
                    <div className="font-medium text-slate-200">{char.name}</div>
                    <div className="text-xs text-slate-400">
                      {status?.hasToken
                        ? `Saved (${status.maskedTail})`
                        : 'No token saved'}
                    </div>
                  </div>

                  <input
                    type="password"
                    autoComplete="off"
                    value={tokenInputs[char.id] ?? ''}
                    onChange={(e) =>
                      setTokenInputs((prev) => ({ ...prev, [char.id]: e.target.value }))
                    }
                    placeholder={
                      status?.hasToken
                        ? 'Paste new token to replace existing...'
                        : `Paste ${char.name}'s Discord Bot Token...`
                    }
                    className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />

                  <div className="flex items-center gap-2">
                    <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 text-xs text-slate-300">
                      <input
                        type="checkbox"
                        checked={char.discordBinding.enabled}
                        onChange={async (e) => {
                          await api.updateCharacter(char.id, {
                            discordBinding: {
                              ...char.discordBinding,
                              enabled: e.target.checked,
                            },
                          });
                          await onRefresh();
                        }}
                        className="h-4 w-4 rounded border-slate-600 bg-[#0F172A] text-indigo-600"
                      />
                      Active
                    </label>
                    {status?.hasToken && (
                      <button
                        type="button"
                        onClick={async () => {
                          await api.clearBotToken(char.id);
                          onNotify(`Cleared token for ${char.name}.`);
                          await onRefresh();
                        }}
                        className="min-h-[40px] rounded-xl border border-slate-700 px-3 text-xs text-rose-300 hover:bg-rose-500/10"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap justify-end gap-2.5">
            <button
              type="button"
              disabled={joiningVoice}
              onClick={handleJoinVoiceNow}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-2 text-sm font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
            >
              {joiningVoice ? 'Joining Call...' : 'Join My Voice Call Now'}
            </button>
            <button
              type="submit"
              disabled={savingCreds}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              {savingCreds ? 'Saving...' : 'Save Discord Credentials'}
            </button>
          </div>
        </form>
      </section>

      {/* Section 2: Voice Follow, Autonomy & Anti-Loop Guards */}
      <section className="space-y-4 rounded-2xl border border-slate-800 bg-[#1E293B] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">
              Voice Follow, Autonomy & Anti-Loop Protection
            </h2>
            <p className="text-xs text-slate-400">
              Prevents bots from interrupting each other in voice or looping endlessly in chat.
            </p>
          </div>
          <button
            type="button"
            disabled={savingBehavior}
            onClick={handleSaveBehavior}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-indigo-500/40 bg-indigo-500/15 px-4 py-2 text-sm font-medium text-indigo-200 hover:bg-indigo-500/25"
          >
            {savingBehavior ? 'Saving...' : 'Save Behavior Rules'}
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#0F172A]/80 p-3.5">
          <div className="space-y-0.5">
            <div className="text-sm font-medium text-slate-200">
              Separated Voice Engine (Save AI Chat Quota)
            </div>
            <p className="text-xs text-slate-400">
              Voice output uses free Microsoft Edge Neural voices (unlimited, 0 Gemini quota), while background chores use Flash Lite and chats use Hydrogen.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={async () => {
                await api.setSquadTtsMode('edge');
                onNotify('All 4 friends switched to Unlimited Edge Neural voices (0 Gemini quota).');
                await onRefresh();
              }}
              className={`min-h-[40px] rounded-xl px-3.5 text-xs font-medium ${
                characters.every((c) => c.voiceConfig.ttsProvider === 'edge')
                  ? 'bg-emerald-600 text-white'
                  : 'border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
              }`}
            >
              Unlimited Edge Voices
            </button>
            <button
              type="button"
              onClick={async () => {
                await api.setSquadTtsMode('gemini');
                onNotify('All 4 friends switched to Gemini 3.8 Flash voice acting (with Edge fallback).');
                await onRefresh();
              }}
              className={`min-h-[40px] rounded-xl px-3.5 text-xs font-medium ${
                characters.some((c) => c.voiceConfig.ttsProvider !== 'edge')
                  ? 'bg-indigo-600 text-white'
                  : 'border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
              }`}
            >
              Gemini Acting Voices
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl border border-slate-800 bg-[#0F172A]/60 px-4 py-3 text-sm text-slate-200">
            <input
              type="checkbox"
              checked={autoJoinVoice}
              onChange={(e) => setAutoJoinVoice(e.target.checked)}
              className="h-4 w-4 rounded border-slate-600 text-indigo-600"
            />
            <span>Auto-join, switch, and leave voice channels with me</span>
          </label>

          <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl border border-slate-800 bg-[#0F172A]/60 px-4 py-3 text-sm text-slate-200">
            <input
              type="checkbox"
              checked={speakReplies}
              onChange={(e) => setSpeakReplies(e.target.checked)}
              className="h-4 w-4 rounded border-slate-600 text-indigo-600"
            />
            <span>Speak Discord text replies aloud via TTS turn queue</span>
          </label>

          <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl border border-slate-800 bg-[#0F172A]/60 px-4 py-3 text-sm text-slate-200">
            <input
              type="checkbox"
              checked={listenInVoice}
              onChange={(e) => setListenInVoice(e.target.checked)}
              className="h-4 w-4 rounded border-slate-600 text-indigo-600"
            />
            <span>Listen to me in Discord voice calls &amp; reply out loud</span>
          </label>

          <label className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl border border-slate-800 bg-[#0F172A]/60 px-4 py-3 text-sm text-slate-200">
            <input
              type="checkbox"
              checked={autonomousEnabled}
              onChange={(e) => setAutonomousEnabled(e.target.checked)}
              className="h-4 w-4 rounded border-slate-600 text-indigo-600"
            />
            <span>Enable autonomous conversation starters & mood shifts</span>
          </label>

          <label className="flex min-h-[44px] items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#0F172A]/60 px-4 py-2 text-sm text-slate-200 md:col-span-2">
            <span className="text-slate-300">Primary Discord Voice Listener Bot</span>
            <select
              value={voiceListenerCharacterId}
              onChange={(e) => setVoiceListenerCharacterId(e.target.value)}
              className="min-h-[38px] rounded-lg border border-slate-700 bg-[#1E293B] px-3 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
            >
              {characters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <label className="block space-y-1.5 text-sm">
            <span className="text-slate-300">Max AI-to-AI Turns Without Human</span>
            <input
              type="number"
              min={0}
              max={6}
              value={maxAiTurns}
              onChange={(e) => setMaxAiTurns(Number(e.target.value))}
              className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 tabular-nums"
            />
          </label>

          <label className="block space-y-1.5 text-sm">
            <span className="text-slate-300">Reply Cooldown per Bot (seconds)</span>
            <input
              type="number"
              min={2}
              max={120}
              value={minCooldown}
              onChange={(e) => setMinCooldown(Number(e.target.value))}
              className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 tabular-nums"
            />
          </label>

          <label className="block space-y-1.5 text-sm">
            <span className="text-slate-300">Autonomous Check Interval (min)</span>
            <input
              type="number"
              min={2}
              max={60}
              value={autonomousInterval}
              onChange={(e) => setAutonomousInterval(Number(e.target.value))}
              className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-slate-100 tabular-nums"
            />
          </label>
        </div>
      </section>

      {/* Section 3: Honest Gemini Rate-Limit & Quota Monitor */}
      <section className="space-y-4 rounded-2xl border border-slate-800 bg-[#1E293B] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">
              Gemini Free-Tier Quota & Rate-Limit Guard
            </h2>
            <p className="text-xs text-slate-400">
              Honest live tracking using server-side <span className="font-mono">GEMINI_API_KEY</span>.
            </p>
          </div>
          <span
            className={`text-xs font-medium ${
              quota.geminiKeyConfigured ? 'text-emerald-400' : 'text-amber-400'
            }`}
          >
            {quota.geminiKeyConfigured
              ? 'Server API Key Active'
              : 'GEMINI_API_KEY missing in server environment'}
          </span>
        </div>

        {!quota.geminiKeyConfigured && (
          <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              Set <span className="font-mono">GEMINI_API_KEY</span> in AI Studio{' '}
              <strong>Settings &gt; Secrets</strong> (or in your <span className="font-mono">.env</span>{' '}
              file when running on Android Termux / PC). No simulated fallback responses are faked.
            </p>
          </div>
        )}

        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-[#0F172A]/70 p-3.5">
            <div className="text-xs text-slate-400">RPM Window (60s)</div>
            <div className="mt-1 font-mono text-xl font-semibold text-slate-100 tabular-nums">
              {quota.rpmUsed} / {quota.rpmLimit}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#0F172A]/70 p-3.5">
            <div className="text-xs text-slate-400">Daily Requests</div>
            <div className="mt-1 font-mono text-xl font-semibold text-slate-100 tabular-nums">
              {quota.rpdUsed} / {quota.rpdLimit}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#0F172A]/70 p-3.5">
            <div className="text-xs text-slate-400">Queued Prompts</div>
            <div className="mt-1 font-mono text-xl font-semibold text-slate-100 tabular-nums">
              {quota.queueDepth}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#0F172A]/70 p-3.5">
            <div className="text-xs text-slate-400">Rate-Limit Status</div>
            <div className="mt-1 text-sm font-medium text-slate-200">
              {quota.activeBackoffUntil ? 'Cooldown Active' : 'Nominal'}
            </div>
          </div>
        </div>

        {(quota.backoffReason || quota.lastError) && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            {quota.backoffReason || quota.lastError}
          </div>
        )}

        {quota.recentEvents.length > 0 && (
          <div className="max-h-40 space-y-1.5 overflow-y-auto border-t border-slate-800 pt-3 text-xs">
            {quota.recentEvents.slice(0, 8).map((ev) => (
              <div key={ev.id} className="flex items-center justify-between gap-2 text-slate-400">
                <span
                  className={
                    ev.level === 'error'
                      ? 'text-rose-300'
                      : ev.level === 'warn'
                        ? 'text-amber-300'
                        : 'text-slate-300'
                  }
                >
                  {ev.message}
                </span>
                <span className="shrink-0 font-mono tabular-nums text-slate-500">
                  {new Date(ev.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Section 4: Portable Backup Export/Import & Android Tablet Termux Guide */}
      <section className="space-y-4 rounded-2xl border border-slate-800 bg-[#1E293B] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Smartphone className="h-5 w-5 text-indigo-400" />
            <div>
              <h2 className="text-lg font-semibold text-slate-100">
                Portable Export & Android Tablet (Termux) Hosting
              </h2>
              <p className="text-xs text-slate-400">
                Take your characters, memories, and chat history anywhere—no cloud lock-in.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2.5">
            <a
              href="/api/workspace/export"
              download="squadlounge-backup.json"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-700 bg-slate-900/70 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              <Download className="h-4 w-4" />
              Export Backup JSON
            </a>

            <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border border-slate-700 bg-slate-900/70 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800">
              <Upload className="h-4 w-4" />
              Import Backup
              <input type="file" accept=".json" onChange={handleImportFile} className="hidden" />
            </label>
          </div>
        </div>

        <div className="space-y-3 border-t border-slate-800 pt-4 text-sm text-slate-300">
          <p className="text-xs leading-relaxed text-slate-400">
            <strong>Honest Environment Note:</strong> In AI Studio&apos;s preview container, your
            Node.js backend and all four Discord bots stay online while your preview session is active,
            then go to sleep when the hosted container idles. To run the backend completely on your
            own Android tablet whenever you want:
          </p>
          <pre className="overflow-x-auto rounded-xl border border-slate-800 bg-[#0F172A] p-4 font-mono text-xs leading-relaxed text-slate-200">
{`# 1. Install Termux (from F-Droid) on your Android tablet, then run:
pkg update -y && pkg install -y nodejs-lts ffmpeg git

# 2. Inside the exported SquadLounge folder:
cp .env.example .env
# Edit .env and add your free GEMINI_API_KEY

# 3. Install & start on demand (or run: bash setup-termux.sh):
npm install
npm run dev

# 4. Open http://localhost:3000 in your tablet browser!`}
          </pre>
        </div>
      </section>
    </div>
  );
}
