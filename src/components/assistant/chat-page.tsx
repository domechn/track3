import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Link, useParams, useNavigate } from "react-router-dom";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronLeftIcon,
  HamburgerMenuIcon,
  ChevronRightIcon,
  GearIcon,
  RocketIcon,
  ChatBubbleIcon,
  PlusIcon,
  DashboardIcon,
} from "@radix-ui/react-icons";
import { useTranslation } from "@/i18n";
import { useChat } from "./use-chat";
import ChatThread from "./chat-thread";
import ChatComposer from "./chat-composer";
import QuickActions, {
  QUICK_ACTION_KEYS,
  quickActionPrompt,
} from "./quick-actions";
import {
  AIConfigMissingError,
  loadAIConfig,
} from "@/middlelayers/configuration";
import { DISPLAY_CURRENCY_CHANGED_EVENT, queryDisplayCurrency } from "@/middlelayers/display-currency";
import {
  appendMessages,
  generateTitle,
  loadSession,
  renameSession,
  onSessionUpdate,
  notifySessionUpdate,
} from "@/middlelayers/ai";
import SessionSidebar from "./session-sidebar";
import { useChatSessions } from "./use-chat-sessions";
import type { AIConfig, CurrencyRateDetail } from "@/middlelayers/types";
import { configuredSecretValues, redactSecrets } from "@/middlelayers/security/redact";
import type { ChatMessage, AssistantBlock } from "./use-chat";
import type { ConversationSummary } from "@/middlelayers/ai/history";
import type { ChatSessionMeta } from "@/middlelayers/ai";
import UsageLabel from "./usage-label";
import { isRequestError } from "./request-error";
import { ASSISTANT_APP_ACTION_EVENT } from "@/middlelayers/ai/actions";
import { takeInsightQuestion, persistedToRuntime, runtimeToPersisted } from "@/middlelayers/ui-state/chat-persist";
export * from "@/middlelayers/ui-state/chat-persist";
import { takePendingAssistantQuestion } from "@/middlelayers/ai/pending-question";
import { queryLastRefreshAt } from "@/middlelayers/charts";
import AssistantContextPanel, { useAssistantAttentionState } from "./context-panel";
import {
  ASSISTANT_CHATS_WIDTH,
  clampChatsWidth,
  maxChatsWidth,
  readAssistantChatsWidth,
  readAssistantPanes,
  writeAssistantChatsWidth,
  writeAssistantPanes,
} from "@/middlelayers/ui-state/assistant-panes";

/** Below this window width the chat list opens as a drawer over the chat. */
const INLINE_CHATS_MIN_WINDOW = 880;

/**
 * Records where the reader is in the thread (at its end, or which paragraph is at the top) and
 * returns a function that puts them back there after the chat's width changed.
 */
function captureThreadPosition(layout: HTMLElement | null): (() => void) | null {
  const viewport = layout?.querySelector<HTMLElement>('[data-testid="chat-card"] [data-radix-scroll-area-viewport]');
  if (!viewport) return null;
  const atBottom = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 5;
  const top = viewport.getBoundingClientRect().top;
  const message = [...viewport.querySelectorAll<HTMLElement>('[data-testid="user-bubble"], [data-testid="assistant-bubble"]')]
    .find((item) => item.getBoundingClientRect().bottom > top + 1);
  const anchor = [...(message?.querySelectorAll<HTMLElement>("p, li, pre, table") ?? [])]
    .find((item) => item.getBoundingClientRect().bottom > top + 1) ?? message;
  const offset = anchor ? anchor.getBoundingClientRect().top - top : 0;
  return () => {
    if (atBottom) viewport.scrollTop = viewport.scrollHeight;
    else if (anchor?.isConnected) {
      viewport.scrollTop += anchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top - offset;
    }
  };
}

type LoadState =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "ready"; config: AIConfig; baseCurrency: CurrencyRateDetail }
  | { status: "error"; message: string };

export default function ChatPage({ isProUser }: { isProUser: boolean }) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [refreshedAt, setRefreshedAt] = useState<string | undefined>();
  useEffect(() => {
    void queryLastRefreshAt().then(setRefreshedAt).catch(() => {});
  }, []);

  useEffect(() => {
    const refreshCurrency = () => {
      void queryDisplayCurrency().then((currency) => setState((previous) =>
        previous.status === "ready" ? { ...previous, baseCurrency: currency } : previous)).catch(() => {});
    };
    window.addEventListener(ASSISTANT_APP_ACTION_EVENT, refreshCurrency);
    window.addEventListener(DISPLAY_CURRENCY_CHANGED_EVENT, refreshCurrency);
    return () => {
      window.removeEventListener(ASSISTANT_APP_ACTION_EVENT, refreshCurrency);
      window.removeEventListener(DISPLAY_CURRENCY_CHANGED_EVENT, refreshCurrency);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [config, baseCurrency] = await Promise.all([
          loadAIConfig(),
          queryDisplayCurrency(),
        ]);
        if (cancelled) return;
        setState({ status: "ready", config, baseCurrency });
      } catch (err) {
        if (cancelled) return;
        if (err instanceof AIConfigMissingError) {
          setState({ status: "missing" });
          return;
        }
        setState({
          status: "error",
          message: redactSecrets((err as Error).message ?? String(err)),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!isProUser) {
    return <div className="t3-assistant-page"><AssistantPageHeading ready={false} isProUser={false} /><UpgradeCard /></div>;
  }

  if (state.status === "loading") {
    return <div className="t3-assistant-page"><AssistantPageHeading ready={false} isProUser /><LoadingCard /></div>;
  }

  if (state.status === "missing") {
    return <div className="t3-assistant-page"><AssistantPageHeading ready={false} isProUser /><NotConfiguredCard /></div>;
  }

  if (state.status === "error") {
    return <div className="t3-assistant-page"><AssistantPageHeading ready={false} isProUser /><ErrorCard message={state.message} /></div>;
  }

  return (
    <div className="t3-assistant-page"><AssistantPageHeading ready isProUser model={state.config.model} refreshedAt={refreshedAt} /><ReadyChat
      config={state.config}
      baseCurrency={state.baseCurrency}
    /></div>
  );
}

function AssistantPageHeading({ ready, isProUser, model, refreshedAt }: {
  ready: boolean; isProUser: boolean; model?: string; refreshedAt?: string;
}) {
  const { t } = useTranslation();
  return <header className="t3-assistant-page-heading t3-page-head">
    <div>
      <h1 className="t3-page-title">{t("nav.assistant")}</h1>
      <p>{t(ready ? "fidelity.assistant.subtitle" : "fidelity.assistant.subtitleNoKey")}</p>
    </div>
    <div className="t3-assistant-page-actions">
      {ready && <span className="t3-assistant-model"><span className="t3-assistant-model-dot" />{model}{refreshedAt ? ` · ${t("fidelity.assistant.dataAsOf")} ${new Date(refreshedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}` : ""}</span>}
      {isProUser && <span className={`t3-assistant-pro ${ready ? "" : "missing"}`}>{ready ? t("fidelity.assistant.proBadge") : t("fidelity.assistant.keyMissing")}</span>}
    </div>
  </header>;
}

function ReadyChat({
  config,
  baseCurrency,
}: {
  config: AIConfig;
  baseCurrency: CurrencyRateDetail;
}) {
  const { t } = useTranslation();
  const secrets = useMemo(() => configuredSecretValues(config), [config]);
  const { sessionId } = useParams();
  const navigate = useNavigate();
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);
  const [panes, setPanes] = useState(() => readAssistantPanes(window.innerWidth));
  const [chatsDrawer, setChatsDrawer] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const inlineChats = windowWidth >= INLINE_CHATS_MIN_WINDOW;
  const chatsOpen = chatsDrawer || (inlineChats && panes.chats);
  const sidebarOpen = chatsOpen;
  const layoutRef = useRef<HTMLDivElement>(null);
  const [layoutWidth, setLayoutWidth] = useState(0);
  const [storedChatsWidth, setStoredChatsWidth] = useState(readAssistantChatsWidth);
  const [resizing, setResizing] = useState(false);
  // An unmeasured layout (first render, tests without layout) does not limit the width.
  const chatsWidthMax = layoutWidth ? maxChatsWidth(layoutWidth) : ASSISTANT_CHATS_WIDTH.max;
  const chatsWidth = chatsDrawer && layoutWidth
    ? Math.max(ASSISTANT_CHATS_WIDTH.min, Math.min(storedChatsWidth, layoutWidth - 60))
    : Math.min(chatsWidthMax, storedChatsWidth);
  const restoreThreadRef = useRef<(() => void) | null>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number; width: number; restore: (() => void) | null } | null>(null);
  const stopScrollRestoreRef = useRef<(() => void) | null>(null);
  const chatsHeaderRef = useRef<HTMLButtonElement>(null);
  const chatsRailRef = useRef<HTMLButtonElement>(null);
  const focusChatsRef = useRef(false);
  const [processingSessionId, setProcessingSessionId] = useState<string | null>(null);
  const { sessions, isLoading, refresh, createNew, remove, pin, archive } =
    useChatSessions();
  const { attention: contextAttention, pendingSessionIds } = useAssistantAttentionState(sessions);
  const toggleChats = useCallback(() => {
    stopScrollRestoreRef.current?.();
    const restore = captureThreadPosition(layoutRef.current);
    if (restore) {
      // Follow the reflow through the pane's width transition.
      const element = layoutRef.current?.querySelector<HTMLElement>("#assistant-chats");
      let frame = 0;
      const stop = () => {
        restore();
        cancelAnimationFrame(frame);
        element?.removeEventListener("transitionend", onEnd);
        if (stopScrollRestoreRef.current === stop) stopScrollRestoreRef.current = null;
      };
      const onEnd = (event: TransitionEvent) => {
        if (event.target !== element || event.propertyName !== "width") return;
        stop();
      };
      const started = performance.now();
      const tick = () => {
        restore();
        if (performance.now() - started < 200) frame = requestAnimationFrame(tick);
        else stop();
      };
      element?.addEventListener("transitionend", onEnd);
      frame = requestAnimationFrame(tick);
      stopScrollRestoreRef.current = stop;
    }
    focusChatsRef.current = true;
    if (windowWidth < INLINE_CHATS_MIN_WINDOW) {
      setChatsDrawer((previous) => !previous);
      return;
    }
    setPanes((previous) => {
      const next = { chats: !previous.chats };
      writeAssistantPanes(next);
      return next;
    });
  }, [windowWidth]);
  const toggleContext = useCallback(() => {
    setChatsDrawer(false);
    setContextOpen((previous) => !previous);
  }, []);
  useEffect(() => () => stopScrollRestoreRef.current?.(), []);
  useEffect(() => {
    const onResize = () => {
      setWindowWidth(window.innerWidth);
      setChatsDrawer(false);
      const next = readAssistantPanes(window.innerWidth);
      setPanes((previous) => previous.chats === next.chats ? previous : next);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  useLayoutEffect(() => {
    const layout = layoutRef.current;
    if (!layout) return;
    setLayoutWidth(layout.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setLayoutWidth(layout.clientWidth));
    observer.observe(layout);
    return () => observer.disconnect();
  }, []);
  // Keep the reader's place in the thread while the chat list width changes.
  useLayoutEffect(() => {
    restoreThreadRef.current?.();
    restoreThreadRef.current = null;
  }, [chatsWidth]);
  const setChatsWidth = useCallback((width: number, persist: boolean) => {
    const next = clampChatsWidth(width, layoutWidth || Infinity);
    if (next !== chatsWidth) restoreThreadRef.current = dragRef.current?.restore ?? captureThreadPosition(layoutRef.current);
    setStoredChatsWidth(next);
    if (persist) writeAssistantChatsWidth(next);
  }, [layoutWidth, chatsWidth]);
  const endResize = useCallback(() => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    setResizing(false);
    writeAssistantChatsWidth(drag.width);
    drag.restore?.();
  }, []);
  useEffect(() => () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
  }, []);
  const onResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId, startX: event.clientX, startWidth: chatsWidth, width: chatsWidth,
      restore: captureThreadPosition(layoutRef.current),
    };
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    setResizing(true);
  };
  const onResizePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.width = clampChatsWidth(drag.startWidth + event.clientX - drag.startX, layoutWidth || Infinity);
    setChatsWidth(drag.width, false);
  };
  const onResizeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 50 : 10;
    const next = event.key === "ArrowLeft" ? chatsWidth - step
      : event.key === "ArrowRight" ? chatsWidth + step
        : event.key === "Home" ? ASSISTANT_CHATS_WIDTH.min
          : event.key === "End" ? ASSISTANT_CHATS_WIDTH.max
            : null;
    if (next === null) return;
    event.preventDefault();
    setChatsWidth(next, true);
  };
  useEffect(() => {
    if (!focusChatsRef.current) return;
    (chatsOpen ? chatsHeaderRef : chatsRailRef).current?.focus({ preventScroll: true });
    focusChatsRef.current = false;
  }, [chatsOpen]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return;
      if (document.activeElement?.closest('[role="dialog"], [role="alertdialog"]')) return;
      if (event.key === "[" || event.code === "BracketLeft") {
        event.preventDefault();
        toggleChats();
      } else if (event.key === "]" || event.code === "BracketRight") {
        event.preventDefault();
        toggleContext();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleChats, toggleContext]);
  const [initialMsgs, setInitialMsgs] = useState<ChatMessage[]>([]);
  const [initialTimes, setInitialTimes] = useState<Array<string | undefined>>([]);
  const [initialSummary, setInitialSummary] = useState<ConversationSummary | undefined>();
  const [loadedSessionId, setLoadedSessionId] = useState<string | null>(null);
  const [sessionLoadError, setSessionLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [sessionVersion, setSessionVersion] = useState(0);
  const [noSessionEpoch, setNoSessionEpoch] = useState(0);
  const noSessionEpochRef = useRef(0);
  const inNoSessionRef = useRef(!sessionId);
  const newSessionRef = useRef<Promise<string> | null>(null);
  const createdSessionIdRef = useRef<string | null>(null);
  const currentSessionIdRef = useRef(sessionId);
  currentSessionIdRef.current = sessionId;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (sessionId) {
      inNoSessionRef.current = false;
      setSessionLoadError(null);
      // The live chat already holds this session's messages. Reloading here
      // could replace a follow-up sent while the first exchange is saved.
      if (sessionId === createdSessionIdRef.current && loadedSessionId !== sessionId) {
        createdSessionIdRef.current = null;
        setLoadedSessionId(sessionId);
        return;
      }
      // Only clear messages when switching to a different session.
      // Avoid clearing on sessionVersion bumps (e.g. after stream
      // completion persistence), which would reset the scroll position
      // and cause an unwanted auto-scroll from top to bottom.
      if (sessionId !== loadedSessionId) {
        setInitialMsgs([]);
        setInitialTimes([]);
        setInitialSummary(undefined);
      }
      let cancelled = false;
      (async () => {
        let session;
        try {
          session = await loadSession(sessionId);
        } catch (error) {
          if (!cancelled) setSessionLoadError(redactSecrets((error as Error).message ?? String(error), secrets));
          return;
        }
        if (cancelled) return;
        if (session) {
          setInitialMsgs(session.messages.map(persistedToRuntime));
          setInitialTimes(session.messages.map((message) => message.at));
          setInitialSummary(session.summary);
        } else {
          // New or empty session — always reset so the previous session's
          // messages don't leak into the new chat.
          setInitialMsgs([]);
          setInitialTimes([]);
          setInitialSummary(undefined);
        }
        setLoadedSessionId(sessionId);
      })();
      return () => { cancelled = true; };
    } else {
      setSessionLoadError(null);
      if (!inNoSessionRef.current) {
        inNoSessionRef.current = true;
        setNoSessionEpoch(++noSessionEpochRef.current);
        newSessionRef.current = null;
        createdSessionIdRef.current = null;
      }
      // No sessionId — render a fresh empty chat without creating a
      // session.  A new session is created lazily when the user sends
      // their first message (see handleStreamComplete).
      setInitialMsgs([]);
      setInitialTimes([]);
      setInitialSummary(undefined);
      setLoadedSessionId(null);
    }
  }, [sessionId, sessionVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  // A save or delete failure belongs to the chat it happened in.
  useEffect(() => {
    setSaveError(null);
    setDeleteError(null);
  }, [sessionId]);

  // Subscribe to session update notifications from orphaned background
  // streams (e.g. when the user navigated away mid-stream and an old
  // send() completed after the new component mounted). Bump sessionVersion
  // to trigger a re-fetch of the session data via the effect above.
  useEffect(() => {
    if (!sessionId) return;
    return onSessionUpdate(sessionId, () => {
      setSessionVersion(v => v + 1);
    });
  }, [sessionId]);

  // The effect above loads session data and initializes initialMsgs.
  // The useChat hook's initialMessages watcher picks up the new
  // messages via reference comparison when loading completes.
  const handleStreamComplete = useCallback(
    async (newMessages: ChatMessage[], summary?: ConversationSummary) => {
      try {
        if (newMessages.length < 2) return;
        const last = newMessages[newMessages.length - 1];
        const before = newMessages[newMessages.length - 2];
        const exchange = before.role === "user" ? [before, last] : [last];
        const persistedExchange = exchange.map(runtimeToPersisted);

        let targetId = sessionId ?? undefined;
        if (!targetId) {
          // Concurrent completions from a new chat must share one session.
          const sessionPromise = noSessionEpoch === noSessionEpochRef.current
            ? (newSessionRef.current ??= createNew().then((meta) => meta.id))
            : createNew().then((meta) => meta.id);
          try {
            targetId = await sessionPromise;
          } catch (error) {
            if (newSessionRef.current === sessionPromise) newSessionRef.current = null;
            throw error;
          }
        }

        if (summary) await appendMessages(targetId, persistedExchange, summary, secrets);
        else await appendMessages(targetId, persistedExchange, undefined, secrets);
        if (mountedRef.current) setSaveError(null);
        const msgCount = newMessages.length;

        if (!sessionId && mountedRef.current && currentSessionIdRef.current == null && noSessionEpoch === noSessionEpochRef.current) {
          createdSessionIdRef.current = targetId;
          navigate(`/assistant/${targetId}`, { replace: true });
        }
        if (mountedRef.current) await refresh().catch(() => {});
        if (sessionId) {
          notifySessionUpdate(targetId);
        }

        // Title generation must not hold up navigation or the next send.
        if (msgCount === 2) {
          const firstUser = newMessages[0];
          const firstAssistant = newMessages[1];
          if (firstAssistant.role !== "assistant") return;
          const userContent =
            firstUser.role === "user" ? firstUser.content : "";
          const assistantText = (firstAssistant as { role: "assistant"; blocks: AssistantBlock[] }).blocks
            .filter((b: AssistantBlock): b is AssistantBlock & { kind: "text" } => b.kind === "text")
            .map((b) => b.text)
            .join("");
          if (userContent) {
            const titleSessionId = targetId;
            void generateTitle(config, userContent, assistantText)
              .then(async (title) => {
                if (title) await renameSession(titleSessionId, title, secrets);
                if (mountedRef.current) await refresh();
              })
              .catch((error) => console.error("Failed to name chat session:", redactSecrets(String(error), secrets)));
          }
        }
      } catch (err) {
        if (mountedRef.current) setSaveError(redactSecrets((err as Error).message ?? String(err), secrets));
      }
    },
    [sessionId, noSessionEpoch, navigate, refresh, config, createNew],
  );

  // Hooks must be before the conditional early return so hook ordering
  // is consistent across renders.
  const handleToggleSidebar = toggleChats;

  const handleStreamingChange = useCallback(
    (streaming: boolean) => {
      setProcessingSessionId(streaming ? (sessionId ?? null) : null);
    },
    [sessionId],
  );

  const handleNewChat = useCallback(async () => {
    const meta = await createNew();
    navigate(`/assistant/${meta.id}`);
  }, [createNew, navigate]);

  const handleSelectSession = useCallback(
    (id: string) => {
      navigate(`/assistant/${id}`);
    },
   [navigate],
 );

  const handleDeleteSession = useCallback(
    async (id: string) => {
      try {
        await remove(id);
        setDeleteError(null);
        // If the deleted session is the currently active one, navigate
        // back to the no-session state so the chat area resets to the
        // welcome/empty panel instead of showing stale messages.
        if (id === sessionId) {
          navigate(`/assistant`, { replace: true });
        }
      } catch (error) {
        setDeleteError(redactSecrets((error as Error).message ?? String(error), secrets));
      }
    },
    [remove, sessionId, navigate, secrets],
  );

  return (
    <div
      ref={layoutRef}
      className="t3-manage-assistant relative flex h-[calc(100vh-88px)] min-h-[560px] gap-4 overflow-hidden"
      data-testid="chat-session-layout"
      data-resizing={resizing ? "true" : undefined}
      data-state={sessionLoadError ? "load-error" : !sessionId ? "blank"
        : loadedSessionId !== sessionId && createdSessionIdRef.current !== sessionId ? "loading" : "ready"}
    >
      {deleteError && (
        <p role="alert" className="absolute right-4 top-4 z-10 rounded bg-card px-4 py-2 text-sm text-destructive">
          {t("assistant.chat.deleteFailed")}: {deleteError}
        </p>
      )}
      {chatsDrawer && <button type="button" className="absolute inset-0 z-[4] bg-black/40"
        data-testid="assistant-pane-scrim" aria-label={t("common.close")}
        onClick={toggleChats} />}
      <div className="t3-assistant-pane t3-assistant-chats-pane" id="assistant-chats"
        data-testid="chats-pane" data-collapsed={!chatsOpen} data-drawer={chatsDrawer}
        style={{ width: chatsOpen ? chatsWidth : 44 }}>
        {chatsOpen ? <div className="h-full" style={{ width: chatsWidth }}>
          <SessionSidebar
            sessions={sessions}
            activeId={sessionId ?? null}
            isLoading={isLoading}
            onSelect={handleSelectSession}
            onNew={handleNewChat}
            onDelete={handleDeleteSession}
            onPin={pin}
            onArchive={archive}
            pendingApprovalIds={pendingSessionIds}
            processingId={processingSessionId}
            onCollapse={toggleChats}
            collapseRef={chatsHeaderRef}
            controlsId="assistant-chats"
          />
        </div> : <div className="t3-assistant-pane-rail">
          <button type="button" onClick={toggleChats} ref={chatsRailRef}
            aria-label={t("assistant.panes.expandChats")} aria-expanded="false" aria-controls="assistant-chats"
            title={`${t("assistant.panes.expandChats")} (Ctrl/⌘+Shift+[)`} data-testid="chats-rail-toggle">
            <ChatBubbleIcon aria-hidden="true" />
          </button>
          <button type="button" onClick={() => void handleNewChat()} aria-label={t("ai.session.newChat")}
            title={t("ai.session.newChat")}><PlusIcon aria-hidden="true" /></button>
        </div>}
      </div>
      {chatsOpen && !chatsDrawer && <div className="t3-assistant-resize" role="separator" tabIndex={0}
        aria-orientation="vertical" aria-label={t("assistant.panes.resizeChats")} aria-controls="assistant-chats"
        aria-valuenow={chatsWidth} aria-valuemin={ASSISTANT_CHATS_WIDTH.min} aria-valuemax={chatsWidthMax}
        title={t("assistant.panes.resizeChatsHint")} data-testid="chats-resize-handle"
        onPointerDown={onResizePointerDown} onPointerMove={onResizePointerMove}
        onPointerUp={endResize} onPointerCancel={endResize} onLostPointerCapture={endResize}
        onKeyDown={onResizeKeyDown}
        onDoubleClick={() => setChatsWidth(ASSISTANT_CHATS_WIDTH.default, true)} />}
     {sessionLoadError ? (
       <div role="alert" className="flex-1 p-6 text-sm text-destructive">
         {t("assistant.chat.sessionLoadFailed")}: {sessionLoadError}
       </div>
     ) : sessionId && loadedSessionId !== sessionId && createdSessionIdRef.current !== sessionId ? (
       <div className="flex-1 p-6"><Skeleton className="h-24 w-full" /></div>
     ) : <ChatContent
       sessionId={sessionId ?? null}
       sessionTitle={sessions.find((session) => session.id === sessionId)?.title}
       config={config}
       baseCurrency={baseCurrency}
       initialMessages={initialMsgs}
       initialTimes={initialTimes}
       initialSummary={initialSummary}
       onStreamComplete={handleStreamComplete}
       saveError={saveError}
        onStreamingChange={handleStreamingChange}
       sidebarOpen={sidebarOpen}
        onToggleSidebar={handleToggleSidebar}
        contextOpen={contextOpen}
        contextAttention={contextAttention}
        onToggleContext={toggleContext}
     />}
      <DialogPrimitive.Root open={contextOpen} onOpenChange={setContextOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="t3-assistant-context-scrim" data-testid="context-drawer-scrim" />
          <DialogPrimitive.Content id="assistant-context" className="t3-assistant-context-drawer"
            data-testid="context-drawer" aria-describedby={undefined}
            onCloseAutoFocus={(event) => {
              // Return focus to the header button, also when a shortcut opened the drawer.
              const toggle = layoutRef.current?.querySelector<HTMLElement>('[data-testid="context-toggle"]');
              if (!toggle) return;
              event.preventDefault();
              toggle.focus({ preventScroll: true });
            }}>
            <AssistantContextPanel config={config} sessions={sessions} baseCurrency={baseCurrency}
              onClose={() => setContextOpen(false)}
              renderHeading={(heading) => <DialogPrimitive.Title asChild>{heading}</DialogPrimitive.Title>} />
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </div>
  );
}

function ChatContent({
  config,
  baseCurrency,
  sessionId,
  sessionTitle,
  initialMessages,
  initialTimes,
  initialSummary,
  onStreamComplete,
  saveError,
  onStreamingChange,
  sidebarOpen,
  onToggleSidebar,
  contextOpen,
  contextAttention,
  onToggleContext,
}: {
  config: AIConfig;
  baseCurrency: CurrencyRateDetail;
  sessionId?: string | null;
  sessionTitle?: string;
  initialMessages: ChatMessage[];
  initialTimes: Array<string | undefined>;
  initialSummary?: ConversationSummary;
  onStreamComplete?: (messages: ChatMessage[], summary?: ConversationSummary) => void;
  saveError?: string | null;
  onStreamingChange?: (streaming: boolean) => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  contextOpen: boolean;
  contextAttention: boolean;
  onToggleContext: () => void;
}) {
  const { t } = useTranslation();
  const chat = useChat({
    config,
    baseCurrency,
    contextSize: config.contextSize,
    sessionId,
    initialMessages,
    initialSummary,
    onStreamComplete,
    onStreamingChange,
  });
  useEffect(() => {
    try {
      if (!sessionId) {
        const pending = takePendingAssistantQuestion();
        if (pending) {
          if ("page" in pending) {
            void chat.send(pending.question, t("aiSetup.modelContext")
              .replace("{page}", t(`aiSetup.page.${pending.page}`))
              .replace("{summary}", pending.summary));
          } else {
            chat.setInput(pending.question);
          }
          return;
        }
      }
      const question = takeInsightQuestion();
      if (question) {
        chat.setInput(question);
      }
    } catch {
      // Assistant remains usable when session storage is unavailable.
    }
  }, [chat.setInput, chat.send, sessionId, t]);
  const lastMessage = chat.messages.at(-1);

  return (
    <Card
      data-testid="chat-card"
      data-state={chat.isStreaming ? "streaming" : "idle"}
      data-approved-view={chat.messages.some((message) => message.role === "assistant"
        && message.blocks.some((block) => block.kind === "pending_action" && block.status === "approved"))
        && chat.messages.length > 2 ? "true" : undefined}
      className="flex min-w-0 flex-1 flex-col overflow-hidden"
    >
      <ChatHeader config={config} contextTokens={chat.contextTokens} sessionUsage={chat.sessionUsage} sessionTitle={sessionTitle} replyCount={chat.messages.filter((message) => message.role === "assistant").length}
        requestFailed={lastMessage?.role === "assistant" && lastMessage.blocks.some(isRequestError)}
        sidebarOpen={sidebarOpen} onToggleSidebar={onToggleSidebar}
        contextOpen={contextOpen} contextAttention={contextAttention} onToggleContext={onToggleContext} />
      {saveError && (
        <p role="alert" className="px-4 py-2 text-sm text-destructive">
          {t("assistant.chat.saveFailed")}: {saveError}
        </p>
      )}
      <ChatThread
        messages={chat.messages}
        model={config.model}
        messageTimes={initialTimes}
        isStreaming={chat.isStreaming}
        pricePerMillionTokens={config.pricePerMillionTokens}
        inputPricePerMillionTokens={config.inputPricePerMillionTokens}
        outputPricePerMillionTokens={config.outputPricePerMillionTokens}
        onPickPrompt={(text) => void chat.send(text)}
        onRetry={(text) => void chat.send(text)}
        currency={baseCurrency}
        onDecideAction={(id, decision) => void chat.decideAction(id, decision)}
        canDecideAction={!!sessionId && config.allowActions !== false && !chat.isStreaming && !saveError}
      />
      <div className="t3-assistant-design-prompts">
        {(["summarize", "risks", "rebalance", "profit"] as const).map((key) =>
          <button key={key} type="button" disabled={chat.isStreaming}
            onClick={() => void chat.send(t(`fidelity.assistant.prompt.${key}`))}>
            {t(`fidelity.assistant.prompt.${key}`)}
          </button>)}
      </div>
      {chat.messages.length > 0 && (
        <QuickActions
          disabled={chat.isStreaming}
          onRun={(key) => {
            const k = key as keyof typeof QUICK_ACTION_KEYS;
            void chat.runQuickAction(k, quickActionPrompt(QUICK_ACTION_KEYS[k], t));
          }}
        />
      )}
      <ChatComposer
        value={chat.input}
        onChange={chat.setInput}
          onSend={(text) => void (text ? chat.send(text) : chat.send())}
        onStop={chat.stop}
        isStreaming={chat.isStreaming}
        disabled={false}
        placeholder={t("fidelity.assistant.composerPlaceholder")}
      />
    </Card>
  );
}

function ChatHeader({
  config, contextTokens, sessionUsage, sessionTitle, replyCount, requestFailed, sidebarOpen, onToggleSidebar,
  contextOpen, contextAttention, onToggleContext,
}: {
  config: AIConfig;
  contextTokens: number;
  sessionUsage: import("@/middlelayers/ai/budget").TokenUsage;
  sessionTitle?: string;
  replyCount: number;
  requestFailed: boolean;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  contextOpen: boolean;
  contextAttention: boolean;
  onToggleContext: () => void;
}) {
  const { t } = useTranslation();
  const percent = Math.min(100, Math.round(contextTokens / config.contextSize * 100));
  const sessionCost = (sessionUsage.promptTokens * (config.inputPricePerMillionTokens ?? config.pricePerMillionTokens ?? 0)
    + sessionUsage.completionTokens * (config.outputPricePerMillionTokens ?? config.pricePerMillionTokens ?? 0)) / 1_000_000;
  const meta = requestFailed ? t("fidelity.assistant.requestFailed")
    : replyCount ? `${replyCount} ${t(replyCount === 1 ? "fidelity.assistant.reply" : "fidelity.assistant.replies")} · $${sessionCost.toFixed(3)} · `
      : "Pro · ";
  return (
    <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0 border-b border-[var(--glass-border)] bg-card/40 px-5 py-3">
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onToggleSidebar}
          title={sidebarOpen ? t("ai.session.hide") : t("ai.session.show")}
          className="inline-flex touch:h-11 touch:w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring h-8 w-8"
          data-testid="sidebar-toggle"
        >
          {sidebarOpen ? (
            <ChevronLeftIcon className="h-4 w-4" />
          ) : (
            <HamburgerMenuIcon className="h-4 w-4" />
          )}
        </button>
        <span
          aria-hidden
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary"
        >
          <RocketIcon className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <CardTitle className="text-sm font-semibold leading-tight">
            {sessionTitle || t("fidelity.assistant.newChat")}
          </CardTitle>
          <p className="truncate text-xs text-muted-foreground">
            <span className="font-mono">{config.endpoint}</span>
          </p>
          <p className="t3-assistant-thread-meta" data-model={requestFailed ? undefined : config.model}
            aria-label={requestFailed ? meta : meta + config.model}>{meta}</p>
        </div>
      </div>
      <div className="ml-auto flex shrink-0 flex-col items-end gap-0.5">
        {contextTokens > 0 && (
          <span role="progressbar" aria-label={t("assistant.usage.context").replace("{percent}", String(percent))}
            aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}
            className="text-[11px] text-muted-foreground">
            {t("assistant.usage.context").replace("{percent}", String(percent))}
          </span>
        )}
        {(sessionUsage.promptTokens > 0 || sessionUsage.completionTokens > 0) && (
          <UsageLabel usage={sessionUsage} pricePerMillionTokens={config.pricePerMillionTokens} inputPricePerMillionTokens={config.inputPricePerMillionTokens} outputPricePerMillionTokens={config.outputPricePerMillionTokens} />
        )}
      </div>
      <button type="button" onClick={onToggleContext} className="t3-assistant-context-toggle"
        aria-haspopup="dialog" aria-expanded={contextOpen} aria-controls={contextOpen ? "assistant-context" : undefined}
        aria-description={contextAttention ? t("assistant.panes.attention") : undefined}
        title={`${t("fidelity.assistant.context")} (Ctrl/⌘+Shift+])${contextAttention ? ` · ${t("assistant.panes.attention")}` : ""}`}
        data-testid="context-toggle" data-attention={contextAttention ? "true" : undefined}>
        <DashboardIcon aria-hidden="true" />
        <span>{t("fidelity.assistant.context")}</span>
        {contextAttention && <span className="t3-assistant-attention" aria-hidden="true" />}
      </button>
      <Button
        asChild
        variant="ghost"
        size="sm"
        className="gap-1 text-muted-foreground hover:text-foreground"
        data-testid="chat-open-settings"
      >
        <Link to="/settings/assistant">
          <GearIcon className="h-3.5 w-3.5" />
          {t("settings.tab.assistant")}
        </Link>
      </Button>
    </CardHeader>
  );
}

function LoadingCard() {
  return (
    <Card data-testid="assistant-loading" className="t3-manage-assistant flex h-[calc(100vh-88px)] min-h-0 flex-col overflow-hidden md:min-h-[560px]">
      <div className="flex items-center gap-3 border-b border-[var(--glass-border)] bg-card/40 px-5 py-3">
        <Skeleton className="h-8 w-8 rounded-md" />
        <div className="space-y-1.5">
          <Skeleton className="h-3.5 w-24" />
          <Skeleton className="h-3 w-40" />
        </div>
      </div>
      <div className="flex-1 space-y-4 p-6">
        <Skeleton className="h-16 w-2/3 rounded-2xl" />
        <Skeleton className="h-24 w-3/4 rounded-2xl" />
        <Skeleton className="h-12 w-1/2 rounded-2xl" />
      </div>
      <div className="border-t border-[var(--glass-border)] p-3">
        <Skeleton className="h-10 w-full rounded-md" />
      </div>
    </Card>
  );
}

function NotConfiguredCard() {
  const { t } = useTranslation();
  const capabilities = [
    "assistant.chat.capabilities.summary",
    "assistant.chat.capabilities.history",
    "assistant.chat.capabilities.compare",
    "assistant.chat.capabilities.market",
    "assistant.chat.capabilities.health",
    "assistant.chat.capabilities.recent",
  ];
  return (
    <Card className="t3-manage-assistant overflow-hidden" data-testid="assistant-not-configured">
      <div className="t3-assistant-no-key">
        <div className="t3-assistant-no-key-head"><div><b>{t("nav.assistant")}</b><small>{t("fidelity.assistant.notConfigured")}</small></div><Link to="/settings/assistant" aria-label={t("fidelity.assistant.settings")}>···</Link></div>
        <div className="t3-assistant-no-key-body"><span className="t3-assistant-no-key-icon"><svg width="22" height="22" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="6" cy="11" r="3" /><path d="M8 9l6-6M12 5l1.5 1.5" /></svg></span><h2>{t("fidelity.assistant.addKey")}</h2><p>{t("fidelity.assistant.keyExplanation")}</p><Link to="/settings/assistant" className="t3-assistant-no-key-cta">{t("fidelity.assistant.openSettings")}<ChevronRightIcon aria-hidden="true" /></Link><small>{t("fidelity.assistant.settingsNote")}</small></div>
        <div className="t3-assistant-no-key-composer"><div>{t("fidelity.assistant.disabledPlaceholder")}<span><svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 9l12-5.5L11.5 15 9 10.5z" /></svg></span></div></div>
      </div>
      <div className="relative">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-32"
        />
        <CardHeader className="relative space-y-3 pb-2">
          <div className="flex items-center gap-2">
            <span
              aria-hidden
              className="flex h-9 w-9 items-center justify-center rounded-md bg-primary/10 text-primary"
            >
              <RocketIcon className="h-4 w-4" />
            </span>
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
              {t("assistant.phase6.syncBadge")}
            </span>
          </div>
          <CardTitle className="text-lg font-semibold tracking-tight">
            {t("assistant.empty.title")}
          </CardTitle>
          <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">
            {t("assistant.empty.description")}
          </p>
        </CardHeader>
        <CardContent className="space-y-5">
          <div>
            <p className="mb-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              {t("assistant.chat.capabilities.title")}
            </p>
            <ul className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2">
              {capabilities.map((c) => (
                <li
                  key={c}
                  className="flex items-center gap-2 text-sm text-foreground/80"
                >
                  <CapabilityDot />
                  {t(c)}
                </li>
              ))}
            </ul>
          </div>
          <div className="flex flex-col-reverse items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-muted-foreground">
              {t("assistant.phase6.privacy")}
            </p>
            <Button asChild className="gap-1.5">
              <Link to="/settings/assistant" data-testid="assistant-empty-cta">
                {t("assistant.empty.cta")}
                <ArrowRightIcon className="h-3.5 w-3.5" />
              </Link>
            </Button>
          </div>
        </CardContent>
      </div>
    </Card>
  );
}

function CapabilityDot() {
  return (
    <span
      aria-hidden
      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"
    >
      <CheckIcon className="h-2.5 w-2.5" />
    </span>
  );
}

function ErrorCard({ message }: { message: string }) {
  const { t } = useTranslation();
  return (
    <Card className="t3-manage-assistant" data-testid="assistant-error">
      <CardHeader className="space-y-2 pb-2">
        <CardTitle className="text-base">
          {t("assistant.chat.error.title")}
        </CardTitle>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {t("assistant.chat.error.network")}
        </p>
        {message ? (
          <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap rounded-md border border-destructive/20 bg-destructive/[0.04] p-2 font-mono text-[11px] text-destructive/80">
            {message}
          </pre>
        ) : null}
      </CardHeader>
      <CardContent>
        <Button asChild variant="outline" size="sm" className="gap-1.5">
          <Link to="/settings/assistant">
            {t("assistant.chat.error.openSettings")}
            <ChevronRightIcon className="h-3.5 w-3.5" />
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}

function UpgradeCard() {
  const { t } = useTranslation();
  const bullets = [
    "assistant.upgrade.bullet.endpoint",
    "assistant.upgrade.bullet.skills",
    "assistant.upgrade.bullet.charts",
    "assistant.phase6.upgradePrivacy",
  ];
  return (
    <Card className="t3-manage-assistant overflow-hidden" data-testid="assistant-upgrade">
      <div className="relative">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-40"
        />
        <CardHeader className="relative space-y-3 pb-2">
          <div className="flex items-center gap-2">
            <span
              aria-hidden
              className="flex h-9 w-9 items-center justify-center rounded-md bg-primary/10 text-primary"
            >
              <RocketIcon className="h-4 w-4" />
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
              Pro
            </span>
          </div>
          <CardTitle className="text-lg font-semibold tracking-tight">
            {t("assistant.upgrade.title")}
          </CardTitle>
          <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">
            {t("assistant.phase6.upgradeDescription")}
          </p>
        </CardHeader>
        <CardContent className="space-y-5">
          <ul className="space-y-2">
            {bullets.map((b) => (
              <li
                key={b}
                className="flex items-start gap-2.5 text-sm text-foreground/85"
              >
                <span
                  aria-hidden
                  className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"
                >
                  <CheckIcon className="h-2.5 w-2.5" />
                </span>
                <span>{t(b)}</span>
              </li>
            ))}
          </ul>
          <Button asChild className="gap-1.5">
            <Link to="/settings/systemInfo" data-testid="assistant-upgrade-cta">
              {t("assistant.upgrade.cta")}
              <ArrowRightIcon className="h-3.5 w-3.5" />
            </Link>
          </Button>
        </CardContent>
      </div>
    </Card>
  );
}
