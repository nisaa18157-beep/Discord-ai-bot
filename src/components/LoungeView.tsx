import { useEffect, useRef, useState } from 'react';
import {
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  Volume2,
} from 'lucide-react';
import type {
  CharacterProfile,
  ChatMessage,
  ChatThread,
  EmotionType,
  SquadSettings,
} from '../../shared/types';
import { api } from '../api/client';

interface LoungeViewProps {
  characters: CharacterProfile[];
  threads: ChatThread[];
  messages: ChatMessage[];
  activeThreadId: string;
  squadActive: boolean;
  settings: SquadSettings;
  onSelectThread: (threadId: string) => void;
  onPreviewVoice: (
    characterId: string,
    text?: string,
    options?: { emotion?: EmotionType; deliveryCue?: string }
  ) => void;
  onNotify: (msg: string, level?: 'info' | 'error') => void;
  onRefresh: () => Promise<void>;
}

export function LoungeView({
  characters,
  threads,
  messages,
  activeThreadId,
  squadActive,
  settings,
  onSelectThread,
  onPreviewVoice,
  onNotify,
  onRefresh,
}: LoungeViewProps) {
  const [draft, setDraft] = useState('');
  const [targetCharId, setTargetCharId] = useState<string>('');
  const [alsoDiscord, setAlsoDiscord] = useState(true);
  const [sending, setSending] = useState(false);
  const [triggerBusy, setTriggerBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  const activeThread = threads.find((t) => t.id === activeThreadId) ?? threads[0];
  const threadMessages = messages.filter((m) => m.threadId === activeThread?.id);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [threadMessages.length, activeThread?.id]);

  useEffect(() => {
    setConfirmClear(false);
    setTargetCharId('');
  }, [activeThread?.id]);

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim() || !activeThread || sending) return;
    const text = draft.trim();
    setDraft('');
    setSending(true);
    try {
      const res = await api.sendChat({
        threadId: activeThread.id,
        content: text,
        targetCharacterId: targetCharId || undefined,
        alsoSendToDiscord: activeThread.kind === 'group' && alsoDiscord,
      });
      if (res.errors.length > 0) {
        onNotify(res.errors[0], 'error');
      }
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Message failed', 'error');
    } finally {
      setSending(false);
    }
  }

  async function handleTriggerTurn(specificCharId?: string) {
    if (!activeThread || triggerBusy) return;
    setTriggerBusy(true);
    try {
      await api.triggerCharacterReply({
        threadId: activeThread.id,
        characterId: specificCharId,
        alsoSendToDiscord: activeThread.kind === 'group' && alsoDiscord,
      });
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not trigger reply', 'error');
    } finally {
      setTriggerBusy(false);
    }
  }

  async function handleRegenerate(messageId: string) {
    setRegeneratingId(messageId);
    try {
      await api.regenerateMessage(messageId);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Regenerate failed', 'error');
    } finally {
      setRegeneratingId(null);
    }
  }

  async function handleDeleteMessage(messageId: string) {
    try {
      await api.deleteMessage(messageId);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Delete failed', 'error');
    }
  }

  async function handleClearHistory() {
    if (!activeThread) return;
    try {
      await api.clearThread(activeThread.id);
      setConfirmClear(false);
      onNotify(`Cleared chat history for ${activeThread.title}.`);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Clear failed', 'error');
    }
  }

  function getChar(speakerId: string): CharacterProfile | undefined {
    return characters.find((c) => c.id === speakerId);
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[260px_1fr]">
      {/* Thread Selector (Horizontal scroll on tablet portrait, sidebar on desktop/landscape) */}
      <aside className="rounded-2xl border border-slate-800 bg-[#1E293B] p-3">
        <div className="mb-2 hidden px-2 text-xs font-medium text-slate-400 lg:block">
          Conversations
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
          {threads.map((thread) => {
            const isSelected = thread.id === activeThread?.id;
            const char = thread.kind === 'dm' ? getChar(thread.participantIds[0]) : undefined;
            return (
              <button
                key={thread.id}
                type="button"
                onClick={() => onSelectThread(thread.id)}
                className={`flex min-h-[44px] shrink-0 items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm transition-colors ${
                  isSelected
                    ? 'bg-indigo-600/20 text-indigo-200 ring-1 ring-indigo-500/40'
                    : 'text-slate-300 hover:bg-slate-800/80'
                }`}
              >
                <span
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-semibold text-slate-950"
                  style={{ backgroundColor: char?.avatarColor || '#6366F1' }}
                >
                  {thread.kind === 'group' ? 'SQ' : thread.title.slice(0, 2).toUpperCase()}
                </span>
                <div className="min-w-0">
                  <div className="truncate font-medium">{thread.title}</div>
                  <div className="hidden truncate text-[11px] text-slate-400 lg:block">
                    {thread.kind === 'group' ? 'Group & Discord' : '1-on-1 DM'}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Active Chat Panel */}
      <section className="flex min-h-[540px] flex-col rounded-2xl border border-slate-800 bg-[#1E293B]">
        {/* Chat Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-slate-100">
              {activeThread?.title ?? 'Lounge'}
            </h2>
            <p className="truncate text-xs text-slate-400">{activeThread?.description}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={triggerBusy}
              onClick={() => handleTriggerTurn(targetCharId || undefined)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/60 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
              {triggerBusy ? 'Thinking...' : 'Have Friend Chime In'}
            </button>

            {confirmClear ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleClearHistory}
                  className="min-h-[44px] rounded-xl bg-rose-600 px-3 py-2 text-xs font-medium text-white hover:bg-rose-500"
                >
                  Confirm Clear
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="min-h-[44px] rounded-xl border border-slate-700 px-3 py-2 text-xs text-slate-300"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-700 bg-slate-900/60 px-3 py-2 text-xs text-slate-400 hover:text-rose-300"
                title="Clear thread chat history"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* Messages Feed */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5 max-h-[55vh]">
          {threadMessages.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center text-center text-sm text-slate-400">
              <p>No messages in this thread yet.</p>
              <p className="mt-1 text-xs text-slate-500">
                Say hello below or tap &ldquo;Have Friend Chime In&rdquo; to start a conversation.
              </p>
            </div>
          ) : (
            threadMessages.map((msg) => {
              const char = getChar(msg.speakerId);
              const isUser = msg.speakerType === 'user';
              return (
                <div
                  key={msg.id}
                  className={`flex gap-3 ${isUser ? 'justify-end' : 'justify-start'}`}
                >
                  {!isUser && (
                    <div
                      className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-xs font-semibold text-slate-950"
                      style={{ backgroundColor: char?.avatarColor || '#6366F1' }}
                    >
                      {msg.speakerName.slice(0, 2).toUpperCase()}
                    </div>
                  )}

                  <div
                    className={`max-w-[85%] space-y-1.5 rounded-2xl border px-4 py-3 md:max-w-[75%] ${
                      isUser
                        ? 'border-indigo-500/30 bg-indigo-600/20 text-slate-100'
                        : 'border-slate-800 bg-[#0F172A]/80 text-slate-200'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400">
                      <span className="font-semibold text-slate-200">{msg.speakerName}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {new Date(msg.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">{msg.source}</span>
                      {msg.emotion && msg.emotion !== 'neutral' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="capitalize text-indigo-300">{msg.emotion}</span>
                        </>
                      )}
                      {msg.moodAtTime && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{msg.moodAtTime}</span>
                        </>
                      )}
                    </div>

                    <p className="whitespace-pre-wrap text-[15px] leading-relaxed">{msg.content}</p>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {!isUser && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              onPreviewVoice(msg.speakerId, msg.spokenText || msg.content, {
                                emotion: msg.emotion,
                                deliveryCue: msg.deliveryCue,
                              })
                            }
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                          >
                            <Volume2 className="h-3.5 w-3.5" />
                            Listen
                          </button>

                          {squadActive && settings.primaryTextChannelId && (
                            <button
                              type="button"
                              onClick={() =>
                                api
                                  .speakInDiscordVoice(
                                    msg.speakerId,
                                    msg.spokenText || msg.content,
                                    {
                                      emotion: msg.emotion,
                                      deliveryCue: msg.deliveryCue,
                                    }
                                  )
                                  .then(() =>
                                    onNotify(`Queued in Discord voice for ${msg.speakerName}.`)
                                  )
                                  .catch((e) =>
                                    onNotify(
                                      e instanceof Error ? e.message : 'Voice queue failed',
                                      'error'
                                    )
                                  )
                              }
                              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-400 hover:bg-slate-800 hover:text-indigo-300"
                            >
                              Speak in VC
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={regeneratingId === msg.id}
                            onClick={() => handleRegenerate(msg.id)}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`h-3.5 w-3.5 ${
                                regeneratingId === msg.id ? 'animate-spin' : ''
                              }`}
                            />
                            Regenerate
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDeleteMessage(msg.id)}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-500 hover:bg-slate-800 hover:text-rose-300"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
          <div ref={feedEndRef} />
        </div>

        {/* Composer */}
        <form onSubmit={handleSend} className="space-y-3 border-t border-slate-800 p-4">
          {activeThread?.kind === 'group' && (
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
              <div className="flex items-center gap-2">
                <span>Reply target:</span>
                <select
                  value={targetCharId}
                  onChange={(e) => setTargetCharId(e.target.value)}
                  className="min-h-[36px] rounded-lg border border-slate-700 bg-[#0F172A] px-2.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
                >
                  <option value="">Auto-pick 1–2 friends</option>
                  {characters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <label className="inline-flex min-h-[36px] cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={alsoDiscord}
                  onChange={(e) => setAlsoDiscord(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-600 bg-[#0F172A] text-indigo-600"
                />
                <span>
                  Sync replies to Discord{squadActive ? ' (Squad Online)' : ' (when online)'}
                </span>
              </label>
            </div>
          )}

          <div className="flex gap-2.5">
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={`Message ${activeThread?.title ?? 'the squad'}...`}
              className="min-h-[48px] flex-1 rounded-xl border border-slate-700 bg-[#0F172A] px-4 text-sm text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={sending || !draft.trim()}
              className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-indigo-600 px-5 text-sm font-medium text-white transition-colors hover:bg-indigo-500 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Send className="h-4 w-4" />
              {sending ? 'Sending...' : 'Send'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
