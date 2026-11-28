import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Gamepad2,
  MessageSquare,
  Radio,
  Settings,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import type {
  CharacterProfile,
  CharacterVoiceConfig,
  ChatMessage,
  EmotionType,
  MinecraftWorldEvent,
  PublicAppState,
  QuotaTelemetry,
  VoiceQueueState,
} from '../shared/types';
import { api } from './api/client';
import { LoungeView } from './components/LoungeView';
import { MinecraftView } from './components/MinecraftView';
import { RosterView } from './components/RosterView';
import { StudioView } from './components/StudioView';
import { SystemView } from './components/SystemView';

type NavView = 'roster' | 'lounge' | 'minecraft' | 'studio' | 'system';

interface ToastNotice {
  id: string;
  message: string;
  level: 'info' | 'error';
}

export default function App() {
  const [state, setState] = useState<PublicAppState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [view, setView] = useState<NavView>('roster');
  const [activeThreadId, setActiveThreadId] = useState('group-lounge');
  const [selectedCharId, setSelectedCharId] = useState('berrybaked');
  const [toasts, setToasts] = useState<ToastNotice[]>([]);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const notify = useCallback((message: string, level: 'info' | 'error' = 'info') => {
    const id = `t-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    setToasts((prev) => [...prev.slice(-2), { id, message, level }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const refreshState = useCallback(async () => {
    try {
      const next = await api.getState();
      setState(next);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load SquadLounge state');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  useEffect(() => {
    const source = new EventSource('/api/events');

    source.addEventListener('state_sync', (ev) => {
      const next = JSON.parse((ev as MessageEvent).data) as PublicAppState;
      setState(next);
    });

    source.addEventListener('character_updated', (ev) => {
      const updated = JSON.parse((ev as MessageEvent).data) as CharacterProfile | null;
      if (!updated) return;
      setState((prev) =>
        prev
          ? {
              ...prev,
              characters: prev.characters.map((c) => (c.id === updated.id ? updated : c)),
            }
          : prev
      );
    });

    source.addEventListener('message_created', (ev) => {
      const msg = JSON.parse((ev as MessageEvent).data) as ChatMessage;
      setState((prev) => {
        if (!prev) return prev;
        if (prev.messages.some((m) => m.id === msg.id)) return prev;
        return {
          ...prev,
          messages: [...prev.messages, msg].slice(-250),
        };
      });
    });

    source.addEventListener('message_updated', (ev) => {
      const msg = JSON.parse((ev as MessageEvent).data) as ChatMessage;
      setState((prev) =>
        prev
          ? {
              ...prev,
              messages: prev.messages.map((m) => (m.id === msg.id ? msg : m)),
            }
          : prev
      );
    });

    source.addEventListener('message_deleted', (ev) => {
      const { id } = JSON.parse((ev as MessageEvent).data) as { id: string };
      setState((prev) =>
        prev
          ? {
              ...prev,
              messages: prev.messages.filter((m) => m.id !== id),
            }
          : prev
      );
    });

    source.addEventListener('quota_updated', (ev) => {
      const quota = JSON.parse((ev as MessageEvent).data) as QuotaTelemetry;
      setState((prev) => (prev ? { ...prev, quota } : prev));
    });

    source.addEventListener('voice_updated', (ev) => {
      const voiceQueue = JSON.parse((ev as MessageEvent).data) as VoiceQueueState;
      setState((prev) => (prev ? { ...prev, voiceQueue } : prev));
    });

    source.addEventListener('minecraft_event', (ev) => {
      const mcEvent = JSON.parse((ev as MessageEvent).data) as MinecraftWorldEvent;
      setState((prev) => {
        if (!prev) return prev;
        if (prev.minecraftEvents.some((e) => e.id === mcEvent.id)) return prev;
        return {
          ...prev,
          minecraftEvents: [mcEvent, ...prev.minecraftEvents].slice(0, 80),
        };
      });
    });

    source.addEventListener('notice', (ev) => {
      const data = JSON.parse((ev as MessageEvent).data) as {
        level?: 'info' | 'error';
        message: string;
      };
      notify(data.message, data.level ?? 'info');
    });

    return () => {
      source.close();
    };
  }, [notify]);

  async function handlePreviewVoice(
    characterId: string,
    text?: string,
    options?: {
      emotion?: EmotionType;
      deliveryCue?: string;
      voiceConfig?: Partial<CharacterVoiceConfig>;
    }
  ) {
    try {
      const { blob } = await api.fetchTtsPreviewBlob(characterId, text, options);
      const url = URL.createObjectURL(blob);
      if (audioRef.current) {
        audioRef.current.pause();
      }
      const audio = new Audio(url);
      audioRef.current = audio;
      audio.onended = () => URL.revokeObjectURL(url);
      await audio.play();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not play voice preview', 'error');
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0F172A] p-6 text-sm text-slate-400">
        Loading SquadLounge...
      </div>
    );
  }

  if (loadError || !state) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#0F172A] p-6 text-center">
        <p className="text-sm text-rose-300">{loadError || 'Unable to connect to backend.'}</p>
        <button
          type="button"
          onClick={() => void refreshState()}
          className="min-h-[44px] rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white"
        >
          Retry Connection
        </button>
      </div>
    );
  }

  const navItems: Array<{ id: NavView; label: string; icon: typeof Users }> = [
    { id: 'roster', label: 'Roster', icon: Users },
    { id: 'lounge', label: 'Lounge', icon: MessageSquare },
    { id: 'minecraft', label: 'Minecraft', icon: Gamepad2 },
    { id: 'studio', label: 'Studio', icon: SlidersHorizontal },
    { id: 'system', label: 'System', icon: Settings },
  ];

  return (
    <div className="min-h-screen bg-[#0F172A] pb-24 text-slate-100 lg:pb-10">
      {/* Three-Zone Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-[#0F172A]/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-8 px-4 md:px-6">
          {/* Zone 1: Single-line Wordmark */}
          <button
            type="button"
            onClick={() => setView('roster')}
            className="text-lg font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0"
          >
            SquadLounge
          </button>

          {/* Zone 2: Clean Single-Line Nav Links */}
          <nav className="hidden items-center gap-6 md:flex">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={`text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                  view === item.id
                    ? 'text-indigo-400 underline decoration-indigo-500 underline-offset-8'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* Zone 3: 1 Primary Action */}
          <div className="shrink-0">
            <button
              type="button"
              onClick={() => setView('lounge')}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500 whitespace-nowrap shrink-0"
            >
              <Radio className="h-3.5 w-3.5" />
              {state.squadActive ? 'Live Lounge' : 'Open Lounge'}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="mx-auto max-w-6xl px-4 py-5 md:px-6 md:py-7">
        {view === 'roster' && (
          <RosterView
            characters={state.characters}
            memories={state.memories}
            models={state.models}
            ttsVoices={state.ttsVoices}
            tokenStatus={state.tokenStatus}
            settings={state.settings}
            squadActive={state.squadActive}
            voiceQueue={state.voiceQueue}
            onInspectCharacter={(id) => {
              setSelectedCharId(id);
              setView('studio');
            }}
            onOpenDm={(id) => {
              setActiveThreadId(`dm-${id}`);
              setView('lounge');
            }}
            onOpenSystem={() => setView('system')}
            onPreviewVoice={handlePreviewVoice}
            onNotify={notify}
            onRefresh={refreshState}
          />
        )}

        {view === 'lounge' && (
          <LoungeView
            characters={state.characters}
            threads={state.threads}
            messages={state.messages}
            activeThreadId={activeThreadId}
            squadActive={state.squadActive}
            settings={state.settings}
            onSelectThread={setActiveThreadId}
            onPreviewVoice={handlePreviewVoice}
            onNotify={notify}
            onRefresh={refreshState}
          />
        )}

        {view === 'minecraft' && (
          <MinecraftView
            characters={state.characters}
            settings={state.settings}
            minecraftActive={state.minecraftActive}
            mcWatchStatus={state.mcWatchStatus}
            hasMcAuthPassword={state.hasMcAuthPassword}
            minecraftEvents={state.minecraftEvents}
            onNotify={notify}
            onRefresh={refreshState}
          />
        )}

        {view === 'studio' && (
          <StudioView
            characters={state.characters}
            memories={state.memories}
            models={state.models}
            ttsVoices={state.ttsVoices}
            selectedCharacterId={selectedCharId}
            squadActive={state.squadActive}
            onSelectCharacter={setSelectedCharId}
            onPreviewVoice={handlePreviewVoice}
            onNotify={notify}
            onRefresh={refreshState}
          />
        )}

        {view === 'system' && (
          <SystemView
            characters={state.characters}
            settings={state.settings}
            tokenStatus={state.tokenStatus}
            quota={state.quota}
            onNotify={notify}
            onRefresh={refreshState}
          />
        )}
      </main>

      {/* Mobile / Portrait Tablet Bottom Thumb Bar (< 768px) */}
      <nav className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-800 bg-[#0F172A]/95 backdrop-blur-md pb-safe md:hidden">
        <div className="grid h-16 grid-cols-5 items-center">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={`flex h-full flex-col items-center justify-center gap-1 text-[11px] font-medium ${
                  active ? 'text-indigo-400' : 'text-slate-400'
                }`}
              >
                <Icon className="h-5 w-5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Toast Notifications */}
      {toasts.length > 0 && (
        <div className="fixed bottom-20 right-4 z-50 flex max-w-sm flex-col gap-2 md:bottom-6">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-xs shadow-lg ${
                t.level === 'error'
                  ? 'border-rose-500/40 bg-rose-950/90 text-rose-100'
                  : 'border-slate-700 bg-[#1E293B] text-slate-100'
              }`}
            >
              <span>{t.message}</span>
              <button
                type="button"
                onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
                className="text-slate-400 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
