import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Compass,
  Copy,
  Hammer,
  Pickaxe,
  Power,
  Save,
  Shield,
  Sparkles,
  Trees,
  Upload,
  UserCheck,
} from 'lucide-react';
import type {
  CharacterProfile,
  MinecraftAutonomyRole,
  MinecraftWorldEvent,
  SquadSettings,
} from '../../shared/types';
import { api } from '../api/client';

interface MinecraftViewProps {
  characters: CharacterProfile[];
  settings: SquadSettings;
  minecraftActive: boolean;
  mcWatchStatus: 'off' | 'waiting' | 'active';
  hasMcAuthPassword: boolean;
  minecraftEvents: MinecraftWorldEvent[];
  onNotify: (msg: string, level?: 'info' | 'error') => void;
  onRefresh: () => Promise<void>;
}

function SkinHeadPreview({
  filename,
  fallbackColor,
  fallbackInitials,
}: {
  filename: string | null;
  fallbackColor: string;
  fallbackInitials: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setLoaded(false);
    if (!filename) return;

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const scale = img.width >= 128 ? 2 : 1;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingEnabled = false;
      // Draw head base (8x8 at x=8, y=8)
      ctx.drawImage(img, 8 * scale, 8 * scale, 8 * scale, 8 * scale, 0, 0, 48, 48);
      // Draw hat/hair overlay (8x8 at x=40, y=8)
      ctx.drawImage(img, 40 * scale, 8 * scale, 8 * scale, 8 * scale, 0, 0, 48, 48);
      setLoaded(true);
    };
    img.src = `/api/skins/${encodeURIComponent(filename)}`;
  }, [filename]);

  if (!filename) {
    return (
      <div
        className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-sm font-bold text-slate-950"
        style={{ backgroundColor: fallbackColor }}
      >
        {fallbackInitials}
      </div>
    );
  }

  return (
    <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-xl border border-slate-700 bg-[#0F172A]">
      <canvas ref={canvasRef} width={48} height={48} className="h-12 w-12 block" />
      {!loaded && (
        <div
          className="absolute inset-0 flex items-center justify-center text-sm font-bold text-slate-950"
          style={{ backgroundColor: fallbackColor }}
        >
          {fallbackInitials}
        </div>
      )}
    </div>
  );
}

const ROLE_OPTIONS: Array<{ value: MinecraftAutonomyRole; label: string }> = [
  { value: 'builder', label: 'Builder (shelters & base)' },
  { value: 'gatherer', label: 'Gatherer (wood & food)' },
  { value: 'explorer', label: 'Explorer (villages & caves)' },
  { value: 'miner', label: 'Miner (coal, iron & diamonds)' },
];

export function MinecraftView({
  characters,
  settings,
  minecraftActive,
  mcWatchStatus,
  hasMcAuthPassword,
  minecraftEvents,
  onNotify,
  onRefresh,
}: MinecraftViewProps) {
  const [host, setHost] = useState(settings.mcServerHost);
  const [javaPort, setJavaPort] = useState(settings.mcServerPort);
  const [bedrockPort, setBedrockPort] = useState(settings.mcBedrockPort);
  const [version, setVersion] = useState(settings.mcVersion);
  const [gamertag, setGamertag] = useState(settings.mcPlayerGamertag);
  const [authPassword, setAuthPassword] = useState('');
  const [autoApplySkins, setAutoApplySkins] = useState(settings.mcAutoApplySkins);
  const [autonomousAi, setAutonomousAi] = useState(settings.mcAutonomousAi);
  const [syncDiscordStatus, setSyncDiscordStatus] = useState(settings.mcSyncDiscordStatus);
  const [onlyWhenOwnerOnline, setOnlyWhenOwnerOnline] = useState(settings.mcOnlyWhenOwnerOnline);
  const [autoJoinWithOwner, setAutoJoinWithOwner] = useState(settings.mcAutoJoinWithOwner);

  const [savingServer, setSavingServer] = useState(false);
  const [squadBusy, setSquadBusy] = useState(false);
  const [busyBotId, setBusyBotId] = useState<string | null>(null);
  const [uploadingSkinId, setUploadingSkinId] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [drafts, setDrafts] = useState<
    Record<
      string,
      {
        username: string;
        skinModel: 'classic' | 'slim';
        autonomyRole: MinecraftAutonomyRole;
        customDiscordMcStatus: string;
        enabled: boolean;
      }
    >
  >({});

  useEffect(() => {
    setHost(settings.mcServerHost);
    setJavaPort(settings.mcServerPort);
    setBedrockPort(settings.mcBedrockPort);
    setVersion(settings.mcVersion);
    setGamertag(settings.mcPlayerGamertag);
    setAutoApplySkins(settings.mcAutoApplySkins);
    setAutonomousAi(settings.mcAutonomousAi);
    setSyncDiscordStatus(settings.mcSyncDiscordStatus);
    setOnlyWhenOwnerOnline(settings.mcOnlyWhenOwnerOnline);
    setAutoJoinWithOwner(settings.mcAutoJoinWithOwner);
  }, [settings]);

  useEffect(() => {
    const nextDrafts: typeof drafts = {};
    for (const c of characters) {
      nextDrafts[c.id] = {
        username: c.minecraftConfig.username,
        skinModel: c.minecraftConfig.skinModel,
        autonomyRole: c.minecraftConfig.autonomyRole,
        customDiscordMcStatus: c.minecraftConfig.customDiscordMcStatus,
        enabled: c.minecraftConfig.enabled,
      };
    }
    setDrafts(nextDrafts);
  }, [characters]);

  const onlineMcCount = characters.filter(
    (c) => c.minecraftRuntime.status === 'online'
  ).length;

  const setupCommands = [
    ...characters
      .filter((c) => c.minecraftConfig.enabled)
      .map((c) => `whitelist add ${c.minecraftConfig.username}`),
    ...(gamertag.trim() ? [`whitelist add .${gamertag.trim()}`] : []),
    ...characters
      .filter((c) => c.minecraftConfig.enabled)
      .map((c) => `lp user ${c.minecraftConfig.username} permission set skinsrestorer.command.skin.url true`),
  ].join('\n');

  async function handleSaveServer(e: React.FormEvent) {
    e.preventDefault();
    setSavingServer(true);
    try {
      await api.saveMinecraftSettings({
        mcServerHost: host.trim(),
        mcServerPort: Number(javaPort) || 25565,
        mcBedrockPort: Number(bedrockPort) || 19132,
        mcVersion: version.trim() || 'auto',
        mcPlayerGamertag: gamertag.trim(),
        mcAutoApplySkins: autoApplySkins,
        mcAutonomousAi: autonomousAi,
        mcSyncDiscordStatus: syncDiscordStatus,
        mcOnlyWhenOwnerOnline: onlyWhenOwnerOnline,
        mcAutoJoinWithOwner: autoJoinWithOwner,
        ...(authPassword.trim() ? { mcAuthPassword: authPassword.trim() } : {}),
      });
      setAuthPassword('');
      onNotify('Saved Minecraft settings & auto-follow behavior.');
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed saving server settings', 'error');
    } finally {
      setSavingServer(false);
    }
  }

  async function handleToggleSquad() {
    setSquadBusy(true);
    try {
      if (minecraftActive) {
        await api.stopMinecraft();
        onNotify('Disconnected all friends from Minecraft.');
      } else {
        const res = await api.startMinecraft();
        if (res.started.length === 0) {
          onNotify(
            res.errors[0]?.error || 'No Minecraft bots could connect. Check server status & host.',
            'error'
          );
        } else if (res.errors.length > 0) {
          onNotify(
            `Joined ${res.started.length} friend(s). ${res.errors.length} failed: ${res.errors[0].error}`,
            'error'
          );
        } else {
          onNotify(`All ${res.started.length} AI friends spawned into Minecraft!`);
        }
      }
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed starting Minecraft squad', 'error');
    } finally {
      setSquadBusy(false);
    }
  }

  async function handleToggleBot(char: CharacterProfile) {
    setBusyBotId(char.id);
    try {
      if (char.minecraftRuntime.status === 'online' || char.minecraftRuntime.status === 'connecting') {
        await api.stopMinecraftBot(char.id);
        onNotify(`${char.name} left Minecraft.`);
      } else {
        await api.startMinecraftBot(char.id);
        onNotify(`${char.name} joined Minecraft!`);
      }
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : `Failed toggling ${char.name}`, 'error');
    } finally {
      setBusyBotId(null);
    }
  }

  async function handleSaveCharConfig(char: CharacterProfile) {
    const draft = drafts[char.id];
    if (!draft) return;
    setBusyBotId(char.id);
    try {
      await api.updateCharacter(char.id, {
        minecraftConfig: {
          ...char.minecraftConfig,
          username: draft.username.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 16),
          skinModel: draft.skinModel,
          autonomyRole: draft.autonomyRole,
          customDiscordMcStatus: draft.customDiscordMcStatus.trim(),
          enabled: draft.enabled,
        },
      });
      onNotify(`Saved ${char.name}'s Minecraft username, role, and Discord status.`);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed saving character config', 'error');
    } finally {
      setBusyBotId(null);
    }
  }

  async function handleUploadSkin(char: CharacterProfile, file: File) {
    const draft = drafts[char.id];
    const skinModel = draft?.skinModel ?? char.minecraftConfig.skinModel;
    setUploadingSkinId(char.id);
    try {
      const base64Png = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read PNG file.'));
        reader.readAsDataURL(file);
      });

      const res = await api.uploadCharacterSkin(char.id, { base64Png, skinModel });
      if (res.warning) {
        onNotify(
          `Uploaded ${res.width}x${res.height} PNG for ${char.name}. ${res.warning}`
        );
      } else {
        onNotify(
          `Uploaded & signed ${char.name}'s ${res.width}x${res.height} skin via MineSkin${
            res.appliedInGame ? ' and applied in-game!' : '!'
          }`
        );
      }
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed uploading PNG skin', 'error');
    } finally {
      setUploadingSkinId(null);
    }
  }

  async function handleOrder(
    order: 'follow' | 'explore' | 'gather' | 'mine' | 'shelter' | 'stay' | 'auto'
  ) {
    try {
      const res = await api.orderMinecraftSquad(order);
      if (res.appliedTo.length === 0) {
        onNotify('Connect the Minecraft squad first before giving orders.', 'error');
      } else {
        onNotify(`Ordered ${res.appliedTo.length} friend(s): ${order}`);
      }
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed issuing order', 'error');
    }
  }

  async function handleCopyCommands() {
    try {
      await navigator.clipboard.writeText(setupCommands);
      setCopiedCmd(true);
      onNotify('Copied server console setup commands.');
      setTimeout(() => setCopiedCmd(false), 2000);
    } catch {
      onNotify('Copy failed—select and copy the box text manually.', 'error');
    }
  }

  return (
    <div className="space-y-6">
      {/* Top Launch & Tactical Bar */}
      <section className="flex flex-col gap-4 rounded-2xl border border-slate-800 bg-[#1E293B] p-5 md:flex-row md:items-center md:justify-between">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-slate-100 md:text-2xl">
            Minecraft Bedrock Squad & Custom Skins
          </h1>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-slate-400">
            <span className="tabular-nums">
              {onlineMcCount}/{characters.length} friends in-world
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-xs text-slate-300">
              {host ? `${host}:${javaPort}` : 'Server address not set yet'}
            </span>
            <span aria-hidden="true">·</span>
            <span
              className={
                mcWatchStatus === 'active'
                  ? 'text-emerald-300'
                  : mcWatchStatus === 'waiting'
                    ? 'text-indigo-300'
                    : 'text-slate-400'
              }
            >
              {mcWatchStatus === 'active'
                ? 'Active with you in-world'
                : mcWatchStatus === 'waiting'
                  ? 'Waiting for you to join Minecraft'
                  : 'Offline · Auto-watch off'}
            </span>
          </div>
        </div>

        <button
          type="button"
          disabled={squadBusy}
          onClick={handleToggleSquad}
          className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-5 py-2 text-sm font-medium text-white transition-colors whitespace-nowrap shrink-0 ${
            minecraftActive
              ? 'bg-rose-600 hover:bg-rose-500'
              : 'bg-emerald-600 hover:bg-emerald-500'
          } disabled:opacity-60`}
        >
          <Power className="h-4 w-4" />
          {squadBusy
            ? 'Connecting Squad...'
            : minecraftActive
              ? 'Disconnect MC Squad'
              : 'Connect MC Squad'}
        </button>
      </section>

      {/* Squad Orders Bar */}
      <section className="rounded-2xl border border-slate-800 bg-[#1E293B] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-200">
            Quick Squad Actions (or type &quot;follow me&quot; / &quot;explore&quot; in Minecraft chat)
          </h2>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void handleOrder('follow')}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-xs font-medium text-slate-200 hover:border-indigo-500/60 hover:bg-slate-900"
          >
            <UserCheck className="h-4 w-4 text-indigo-400" />
            Follow Me
          </button>
          <button
            type="button"
            onClick={() => void handleOrder('explore')}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-xs font-medium text-slate-200 hover:border-indigo-500/60 hover:bg-slate-900"
          >
            <Compass className="h-4 w-4 text-cyan-400" />
            Explore
          </button>
          <button
            type="button"
            onClick={() => void handleOrder('gather')}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-xs font-medium text-slate-200 hover:border-indigo-500/60 hover:bg-slate-900"
          >
            <Trees className="h-4 w-4 text-emerald-400" />
            Gather Wood
          </button>
          <button
            type="button"
            onClick={() => void handleOrder('mine')}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-xs font-medium text-slate-200 hover:border-indigo-500/60 hover:bg-slate-900"
          >
            <Pickaxe className="h-4 w-4 text-amber-400" />
            Mine Ores
          </button>
          <button
            type="button"
            onClick={() => void handleOrder('shelter')}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-xs font-medium text-slate-200 hover:border-indigo-500/60 hover:bg-slate-900"
          >
            <Hammer className="h-4 w-4 text-orange-400" />
            Build Shelter
          </button>
          <button
            type="button"
            onClick={() => void handleOrder('auto')}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-xs font-medium text-slate-200 hover:border-indigo-500/60 hover:bg-slate-900"
          >
            <Sparkles className="h-4 w-4 text-violet-400" />
            Autonomous Roles
          </button>
          <button
            type="button"
            onClick={() => void handleOrder('stay')}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-xs font-medium text-slate-300 hover:border-rose-500/50 hover:bg-slate-900"
          >
            <Shield className="h-4 w-4 text-rose-400" />
            Stay Put
          </button>
        </div>
      </section>

      {/* Character Minecraft Usernames, PNG Skin Uploads & Discord Statuses */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {characters.map((char) => {
          const draft = drafts[char.id] ?? {
            username: char.minecraftConfig.username,
            skinModel: char.minecraftConfig.skinModel,
            autonomyRole: char.minecraftConfig.autonomyRole,
            customDiscordMcStatus: char.minecraftConfig.customDiscordMcStatus,
            enabled: char.minecraftConfig.enabled,
          };
          const rt = char.minecraftRuntime;
          const isOnline = rt.status === 'online';

          return (
            <article
              key={char.id}
              className="flex flex-col justify-between space-y-4 rounded-2xl border border-slate-800 bg-[#1E293B] p-5"
            >
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <SkinHeadPreview
                      filename={char.minecraftConfig.skinFilename}
                      fallbackColor={char.avatarColor}
                      fallbackInitials={char.name.slice(0, 2).toUpperCase()}
                    />
                    <div className="min-w-0">
                      <h2 className="truncate text-base font-semibold text-slate-100">
                        {char.name}
                      </h2>
                      <p className="truncate text-xs text-slate-400">{rt.currentAction}</p>
                    </div>
                  </div>

                  <span
                    className={`shrink-0 text-xs font-medium ${
                      isOnline
                        ? 'text-emerald-400'
                        : rt.status === 'connecting'
                          ? 'text-amber-300'
                          : rt.status === 'error'
                            ? 'text-rose-400'
                            : 'text-slate-400'
                    }`}
                  >
                    {rt.status === 'online'
                      ? 'In-Game'
                      : rt.status === 'connecting'
                        ? 'Joining...'
                        : rt.status === 'error'
                          ? 'Error'
                          : 'Offline'}
                  </span>
                </div>

                {isOnline && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-300 tabular-nums">
                    <span>HP {rt.health}/20</span>
                    <span aria-hidden="true">·</span>
                    <span>Food {rt.food}/20</span>
                    {rt.position && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-slate-400">
                          ({rt.position.x}, {rt.position.y}, {rt.position.z})
                        </span>
                      </>
                    )}
                  </div>
                )}

                {rt.lastError && (
                  <p className="text-xs text-rose-400">{rt.lastError}</p>
                )}

                {/* Editable Minecraft Profile */}
                <div className="grid grid-cols-1 gap-3 border-t border-slate-800/80 pt-3 sm:grid-cols-2">
                  <label className="block space-y-1 text-xs">
                    <span className="text-slate-400">Minecraft Username (max 16)</span>
                    <input
                      type="text"
                      maxLength={16}
                      value={draft.username}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [char.id]: { ...draft, username: e.target.value },
                        }))
                      }
                      className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                    />
                  </label>

                  <label className="block space-y-1 text-xs">
                    <span className="text-slate-400">Autonomy Role</span>
                    <select
                      value={draft.autonomyRole}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [char.id]: {
                            ...draft,
                            autonomyRole: e.target.value as MinecraftAutonomyRole,
                          },
                        }))
                      }
                      className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                    >
                      {ROLE_OPTIONS.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <label className="block space-y-1 text-xs">
                  <span className="text-slate-400">
                    Discord Status When Playing Minecraft (text status)
                  </span>
                  <input
                    type="text"
                    maxLength={80}
                    value={draft.customDiscordMcStatus}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [char.id]: { ...draft, customDiscordMcStatus: e.target.value },
                      }))
                    }
                    placeholder="e.g. Hunting diamonds in caves"
                    className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </label>

                {/* PNG Skin Uploader */}
                <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0F172A]/70 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-300">
                      64×64 PNG Skin ({char.minecraftConfig.skinFilename ? 'Custom PNG saved' : 'Default skin'})
                    </span>
                    <div className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() =>
                          setDrafts((prev) => ({
                            ...prev,
                            [char.id]: { ...draft, skinModel: 'classic' },
                          }))
                        }
                        className={`min-h-[32px] rounded-lg px-2.5 ${
                          draft.skinModel === 'classic'
                            ? 'bg-indigo-600 text-white'
                            : 'border border-slate-700 text-slate-400'
                        }`}
                      >
                        Classic
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDrafts((prev) => ({
                            ...prev,
                            [char.id]: { ...draft, skinModel: 'slim' },
                          }))
                        }
                        className={`min-h-[32px] rounded-lg px-2.5 ${
                          draft.skinModel === 'slim'
                            ? 'bg-indigo-600 text-white'
                            : 'border border-slate-700 text-slate-400'
                        }`}
                      >
                        Slim
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex min-h-[44px] flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl border border-slate-700 bg-[#1E293B] px-3 text-xs font-medium text-slate-200 hover:bg-slate-800">
                      <Upload className="h-3.5 w-3.5" />
                      {uploadingSkinId === char.id ? 'Uploading Skin...' : 'Upload Skin PNG'}
                      <input
                        type="file"
                        accept="image/png,.png"
                        disabled={uploadingSkinId === char.id}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            void handleUploadSkin(char, file);
                          }
                          e.target.value = '';
                        }}
                        className="hidden"
                      />
                    </label>

                    {isOnline && char.minecraftConfig.skinUrl && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const r = await api.applyMinecraftSkin(char.id);
                            onNotify(r.message);
                          } catch (err) {
                            onNotify(
                              err instanceof Error ? err.message : 'Failed applying skin',
                              'error'
                            );
                          }
                        }}
                        className="min-h-[44px] rounded-xl border border-slate-700 px-3 text-xs text-slate-200 hover:bg-slate-800"
                      >
                        Re-apply
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
                <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={draft.enabled}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [char.id]: { ...draft, enabled: e.target.checked },
                      }))
                    }
                    className="h-4 w-4 rounded border-slate-600 text-indigo-600"
                  />
                  Include in Squad
                </label>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyBotId === char.id}
                    onClick={() => void handleSaveCharConfig(char)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/70 px-3.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                  >
                    <Save className="h-3.5 w-3.5" />
                    Save
                  </button>
                  <button
                    type="button"
                    disabled={busyBotId === char.id}
                    onClick={() => void handleToggleBot(char)}
                    className={`min-h-[44px] rounded-xl px-4 text-xs font-medium ${
                      isOnline
                        ? 'border border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                        : 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                    }`}
                  >
                    {busyBotId === char.id ? '...' : isOnline ? 'Leave MC' : 'Join MC'}
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </section>

      {/* Server Connection & Free Aternos Bedrock Guide */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <form
          onSubmit={handleSaveServer}
          className="space-y-4 rounded-2xl border border-slate-800 bg-[#1E293B] p-5"
        >
          <div>
            <h2 className="text-lg font-semibold text-slate-100">
              Minecraft Server Connection Settings
            </h2>
            <p className="text-xs text-slate-400">
              Your AI friends connect to the Java/Paper port, while you play unmodified Minecraft
              Bedrock on your tablet using the GeyserMC Bedrock port.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-xs sm:col-span-2">
              <span className="text-slate-300">Server Address (e.g. yourserver.aternos.me)</span>
              <input
                type="text"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="yourserver.aternos.me"
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </label>

            <label className="block space-y-1 text-xs">
              <span className="text-slate-300">Java Port (for AI Bots)</span>
              <input
                type="number"
                min={1}
                max={65535}
                value={javaPort}
                onChange={(e) => setJavaPort(Number(e.target.value))}
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 font-mono text-xs text-slate-100 tabular-nums"
              />
            </label>

            <label className="block space-y-1 text-xs">
              <span className="text-slate-300">Bedrock Port (for Tablet)</span>
              <input
                type="number"
                min={1}
                max={65535}
                value={bedrockPort}
                onChange={(e) => setBedrockPort(Number(e.target.value))}
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 font-mono text-xs text-slate-100 tabular-nums"
              />
            </label>

            <label className="block space-y-1 text-xs">
              <span className="text-slate-300">Your Bedrock Gamertag (Follow Target)</span>
              <input
                type="text"
                value={gamertag}
                onChange={(e) => setGamertag(e.target.value)}
                placeholder="Your Xbox / Bedrock Gamertag"
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </label>

            <label className="block space-y-1 text-xs">
              <span className="text-slate-300">MC Version (&quot;auto&quot; or 1.21.4)</span>
              <input
                type="text"
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                placeholder="auto"
                className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 font-mono text-xs text-slate-100"
              />
            </label>
          </div>

          <label className="block space-y-1 text-xs">
            <span className="text-slate-300">
              Optional AuthMe Login Password ({hasMcAuthPassword ? 'Saved on server' : 'Not set'})
            </span>
            <input
              type="password"
              autoComplete="off"
              value={authPassword}
              onChange={(e) => setAuthPassword(e.target.value)}
              placeholder={
                hasMcAuthPassword
                  ? 'Leave blank to keep existing, or enter new password'
                  : 'Only needed if your server uses /login password'
              }
              className="min-h-[44px] w-full rounded-xl border border-slate-700 bg-[#0F172A] px-3.5 font-mono text-xs text-slate-100"
            />
          </label>

          <div className="space-y-2 pt-1 text-xs text-slate-200">
            <label className="flex min-h-[40px] cursor-pointer items-center gap-2.5">
              <input
                type="checkbox"
                checked={autoJoinWithOwner}
                onChange={(e) => setAutoJoinWithOwner(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 text-indigo-600"
              />
              Auto-join automatically as soon as I enter Minecraft
            </label>
            <label className="flex min-h-[40px] cursor-pointer items-center gap-2.5">
              <input
                type="checkbox"
                checked={onlyWhenOwnerOnline}
                onChange={(e) => setOnlyWhenOwnerOnline(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 text-indigo-600"
              />
              Only play while I&apos;m online (bots automatically leave when I log off)
            </label>
            <label className="flex min-h-[40px] cursor-pointer items-center gap-2.5">
              <input
                type="checkbox"
                checked={autoApplySkins}
                onChange={(e) => setAutoApplySkins(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 text-indigo-600"
              />
              Auto-apply uploaded PNG skins via SkinsRestorer on spawn
            </label>
            <label className="flex min-h-[40px] cursor-pointer items-center gap-2.5">
              <input
                type="checkbox"
                checked={autonomousAi}
                onChange={(e) => setAutonomousAi(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 text-indigo-600"
              />
              Let friends explore, chop wood, mine &amp; build alongside me without micromanaging
            </label>
            <label className="flex min-h-[40px] cursor-pointer items-center gap-2.5">
              <input
                type="checkbox"
                checked={syncDiscordStatus}
                onChange={(e) => setSyncDiscordStatus(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 text-indigo-600"
              />
              Update Discord Playing statuses dynamically while in Minecraft
            </label>
          </div>

          <div className="flex flex-wrap justify-between gap-2 pt-2">
            {hasMcAuthPassword && (
              <button
                type="button"
                onClick={async () => {
                  await api.saveMinecraftSettings({ clearMcAuthPassword: true });
                  onNotify('Cleared saved AuthMe password.');
                  await onRefresh();
                }}
                className="min-h-[44px] rounded-xl border border-slate-700 px-3 text-xs text-rose-300 hover:bg-rose-500/10"
              >
                Clear AuthMe Password
              </button>
            )}
            <button
              type="submit"
              disabled={savingServer}
              className="ml-auto inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-indigo-600 px-5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              {savingServer ? 'Saving...' : 'Save Server Config'}
            </button>
          </div>
        </form>

        {/* Zero-Click Auto-Wake Hosting & Existing World Guide + Live Feed */}
        <div className="space-y-6">
          <div className="space-y-3 rounded-2xl border border-slate-800 bg-[#1E293B] p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-100">
                No Manual Start: Free Auto-Wake Setup (Or Keep Aternos)
              </h2>
              <button
                type="button"
                onClick={() => void handleCopyCommands()}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-700 bg-[#0F172A] px-3 text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                {copiedCmd ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedCmd ? 'Copied' : 'Copy Console Commands'}
              </button>
            </div>
            <p className="text-xs leading-relaxed text-slate-300">
              SquadLounge automatically stays inactive until you join Minecraft, joins you within
              ~15 seconds, and logs all 4 bots out when you leave.
            </p>
            <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-slate-300">
              <li>
                <strong>Skip manual Aternos starts:</strong> Free hosts like{' '}
                <strong>PowerupStack</strong> or <strong>MCServerHost</strong> support{' '}
                <strong>Auto-Start on Join</strong> — tapping the server inside Minecraft Bedrock
                wakes it automatically with zero dashboard clicks. (Or use your existing Aternos
                server whenever you open it.)
              </li>
              <li>
                <strong>Use your existing Bedrock world:</strong> Convert your tablet&apos;s{' '}
                <span className="font-mono">.mcworld</span> export in your browser using{' '}
                <strong>chunker.app</strong> and upload it to the server once.
              </li>
              <li>
                <strong>Plugins needed (once):</strong> PaperMC + <strong>GeyserMC</strong> +{' '}
                <strong>Floodgate</strong> + <strong>SkinsRestorer</strong> +{' '}
                <strong>LuckPerms</strong>, with Cracked ON &amp; Whitelist ON, then paste these
                commands once in the server Console:
              </li>
            </ol>
            <pre className="overflow-x-auto rounded-xl border border-slate-800 bg-[#0F172A] p-3 font-mono text-[11px] leading-relaxed text-slate-200">
              {setupCommands}
            </pre>
            <p className="text-[11px] text-slate-400">
              Why not direct Xbox Friends? Direct Bedrock friend worlds require 4 separate Microsoft
              accounts and lack full pathfinding, mining, and building AI. Paper + GeyserMC gives
              full smart AI companions + your uploaded 64×64 PNG skins automatically when you join.
            </p>
          </div>

          <div className="space-y-3 rounded-2xl border border-slate-800 bg-[#1E293B] p-5">
            <h2 className="text-base font-semibold text-slate-100">Live Adventure Feed</h2>
            {minecraftEvents.length === 0 ? (
              <p className="text-xs text-slate-400">
                No world events yet. Connect the squad to start exploring together!
              </p>
            ) : (
              <div className="max-h-60 space-y-2 overflow-y-auto pr-1 text-xs">
                {minecraftEvents.slice(0, 25).map((ev) => (
                  <div
                    key={ev.id}
                    className="flex items-start justify-between gap-3 rounded-xl border border-slate-800/80 bg-[#0F172A]/70 px-3 py-2"
                  >
                    <span
                      className={
                        ev.kind === 'danger' || ev.kind === 'error'
                          ? 'text-rose-300'
                          : ev.kind === 'discovery'
                            ? 'text-amber-300'
                            : ev.kind === 'join'
                              ? 'text-emerald-300'
                              : 'text-slate-200'
                      }
                    >
                      {ev.message}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-slate-500 tabular-nums">
                      {new Date(ev.timestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
