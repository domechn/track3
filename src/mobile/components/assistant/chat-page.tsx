import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useParams, useNavigate, useLocation } from "react-router-dom";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/mobile/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/mobile/components/ui/skeleton";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronLeftIcon,
  HamburgerMenuIcon,
  ChevronRightIcon,
  GearIcon,
  RocketIcon,
  DashboardIcon,
} from "@radix-ui/react-icons";
import { useTranslation } from "@/mobile/i18n";
import { FidelityIcon } from "@/mobile/components/fidelity-icon";
import { useChat } from "@/components/assistant/use-chat";
import ChatThread from "@/mobile/components/assistant/chat-thread";
import ChatComposer from "@/mobile/components/assistant/chat-composer";
import QuickActions, {
  QUICK_ACTION_KEYS,
  quickActionPrompt,
} from "@/mobile/components/assistant/quick-actions";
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
import SessionSidebar from "@/mobile/components/assistant/session-sidebar";
import { useChatSessions } from "@/components/assistant/use-chat-sessions";
import type { AIConfig, CurrencyRateDetail } from "@/middlelayers/types";
import { configuredSecretValues, redactSecrets } from "@/middlelayers/security/redact";
import type { ChatMessage, AssistantBlock } from "@/components/assistant/use-chat";
import type { ConversationSummary } from "@/middlelayers/ai/history";
import UsageLabel from "@/components/assistant/usage-label";
import { isRequestError } from "@/components/assistant/request-error";
import { ASSISTANT_APP_ACTION_EVENT } from "@/middlelayers/ai/actions";
import { takeInsightQuestion, persistedToRuntime, runtimeToPersisted } from "@/middlelayers/ui-state/chat-persist";
export * from "@/middlelayers/ui-state/chat-persist";
import { takePendingAssistantQuestion } from "@/middlelayers/ai/pending-question";
import { isIOS, usePlatform } from "@/utils/platform";
import { SplitView, useSizeClass } from "@/mobile/components/mobile";
import { ModalPage } from "@/mobile/components/mobile/overlays";
import AssistantContextPanel, { useAssistantAttentionState } from "@/components/assistant/context-panel";

type LoadState =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "ready"; config: AIConfig; baseCurrency: CurrencyRateDetail }
  | { status: "error"; message: string };

export default function ChatPage({ isProUser }: { isProUser: boolean }) {
  const [state, setState] = useState<LoadState>({ status: "loading" });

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
    return <UpgradeCard />;
  }

  if (state.status === "loading") {
    return <LoadingCard />;
  }

  if (state.status === "missing") {
    return <NotConfiguredCard />;
  }

  if (state.status === "error") {
    return <ErrorCard message={state.message} />;
  }

  return (
    <ReadyChat
      config={state.config}
      baseCurrency={state.baseCurrency}
    />
  );
}

function ReadyChat({
  config,
  baseCurrency,
}: {
  config: AIConfig;
  baseCurrency: CurrencyRateDetail;
}) {
  const { t } = useTranslation();
  const { keyboardHeight } = usePlatform();
  const mobile = isIOS();
  const layoutRef = useRef<HTMLDivElement>(null);
  const [mobileHeight, setMobileHeight] = useState<number>();
  const { sessionId } = useParams();
  const location = useLocation();
  const startedHere = (location.state as { liveNewChat?: boolean } | null)?.liveNewChat === true;
  const [sidebarOpen, setSidebarOpen] = useState(false);
  useLayoutEffect(() => {
    if (!mobile) return;
    const visual = window.visualViewport;
    const update = () => {
      const top = layoutRef.current?.getBoundingClientRect().top;
      if (top === undefined) return;
      const viewportBottom = visual ? visual.offsetTop + visual.height : window.innerHeight;
      const tab = document.querySelector(".mobile-tab-bar");
      const tabTop = tab?.getClientRects().length ? tab.getBoundingClientRect().top : viewportBottom;
      setMobileHeight(Math.max(0, Math.floor(Math.min(viewportBottom, tabTop) - top)));
    };
    let frame = 0;
    let settledFrame = 0;
    const scheduleHeight = () => {
      update();
      cancelAnimationFrame(frame);
      cancelAnimationFrame(settledFrame);
      frame = requestAnimationFrame(() => {
        update();
        settledFrame = requestAnimationFrame(update);
      });
    };
    scheduleHeight();
    window.addEventListener("resize", scheduleHeight);
    window.addEventListener("scroll", scheduleHeight, true);
    visual?.addEventListener("resize", scheduleHeight);
    visual?.addEventListener("scroll", scheduleHeight);
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(settledFrame);
      window.removeEventListener("resize", scheduleHeight);
      window.removeEventListener("scroll", scheduleHeight, true);
      visual?.removeEventListener("resize", scheduleHeight);
      visual?.removeEventListener("scroll", scheduleHeight);
    };
  }, [mobile, keyboardHeight, sessionId, sidebarOpen]);
  const secrets = useMemo(() => configuredSecretValues(config), [config]);
  const navigate = useNavigate();
  const [processingSessionId, setProcessingSessionId] = useState<string | null>(null);
  const { sessions, isLoading, refresh, createNew, remove, pin, archive } =
    useChatSessions();
  const { attention: contextAttention, pendingSessionIds } = useAssistantAttentionState(sessions);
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
  const liveSessionIdRef = useRef<string | null>(null);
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
          liveSessionIdRef.current = targetId;
          createdSessionIdRef.current = targetId;
          navigate(`/assistant/${targetId}`, { replace: true, state: { liveNewChat: true } });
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
  const handleToggleSidebar = useCallback(() => {
    setSidebarOpen((prev) => !prev);
  }, []);

  const handleStreamingChange = useCallback(
    (streaming: boolean) => {
      setProcessingSessionId(streaming ? (sessionId ?? null) : null);
    },
    [sessionId],
  );

  const handleNewChat = useCallback(async () => {
    const meta = await createNew();
    liveSessionIdRef.current = meta.id;
    navigate(`/assistant/${meta.id}`, { state: { liveNewChat: true } });
    setSidebarOpen(false);
  }, [createNew, navigate]);

  const handleSelectSession = useCallback(
    (id: string) => {
      liveSessionIdRef.current = null;
      navigate(`/assistant/${id}`);
      setSidebarOpen(false);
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
      className={`t3-manage-assistant relative flex min-w-0 overflow-hidden ${mobile ? "ios-d3-chat" : "h-[calc(100vh-88px)]"}`}
      data-chat-view={sidebarOpen ? "sessions" : "thread"}
      data-chat-session={sessionId && sessionId !== liveSessionIdRef.current && !startedHere ? "saved" : "new"}
      style={mobile && mobileHeight !== undefined ? { height: mobileHeight } : undefined}
      data-testid="chat-session-layout"
      data-state={sessionLoadError ? "load-error" : !sessionId ? "blank"
        : loadedSessionId !== sessionId && createdSessionIdRef.current !== sessionId ? "loading" : "ready"}
    >
      {deleteError && (
        <p role="alert" className="absolute right-4 top-4 z-10 rounded bg-card px-4 py-2 text-sm text-destructive">
          {t("assistant.chat.deleteFailed")}: {deleteError}
        </p>
      )}
      {mobile ? <SplitView selected={!sidebarOpen} className="ios-chat-split"
        masterLabel={t("ai.session.show")} detailLabel={t("nav.assistant")}
        master={sidebarOpen ? <div className="flex h-full w-full min-w-0 flex-col">
        <SessionSidebar
          mobile
          sessions={sessions}
          activeId={sessionId ?? null}
          onBack={() => setSidebarOpen(false)}
          isLoading={isLoading}
          onSelect={handleSelectSession}
          onNew={handleNewChat}
          onDelete={handleDeleteSession}
          onPin={pin}
          onArchive={archive}
          pendingApprovalIds={pendingSessionIds}
          processingId={processingSessionId}
        />
      </div> : null}
        detail={sidebarOpen ? null : sessionLoadError ? (
          <div role="alert" className="flex-1 p-6 text-sm text-destructive">
            {t("assistant.chat.sessionLoadFailed")}: {sessionLoadError}
          </div>
        ) : sessionId && loadedSessionId !== sessionId && createdSessionIdRef.current !== sessionId ? (
          <div className="flex-1 p-6"><Skeleton className="h-24 w-full" /></div>
        ) : <ChatContent
          sessionId={sessionId ?? null}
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
          sessions={sessions}
          contextAttention={contextAttention}
          sessionTitle={sessionId && sessionId !== liveSessionIdRef.current
            ? sessions.find((session) => session.id === sessionId)?.title : undefined}
        />} /> : <><div
        className={`overflow-hidden transition-[width] duration-200 ease-in-out ${
          sidebarOpen ? "w-[260px]" : "w-0"
        }`}
      >
        <div className="w-[260px]">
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
       />
        </div>
      </div>
     {sessionLoadError ? (
       <div role="alert" className="flex-1 p-6 text-sm text-destructive">
         {t("assistant.chat.sessionLoadFailed")}: {sessionLoadError}
       </div>
     ) : sessionId && loadedSessionId !== sessionId && createdSessionIdRef.current !== sessionId ? (
       <div className="flex-1 p-6"><Skeleton className="h-24 w-full" /></div>
     ) : <ChatContent
       sessionId={sessionId ?? null}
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
        sessionTitle={sessions.find((session) => session.id === sessionId)?.title}
     />}</>}
    </div>
  );
}

function ChatContent({
  config,
  baseCurrency,
  sessionId,
  initialMessages,
  initialTimes,
  initialSummary,
  onStreamComplete,
  saveError,
  onStreamingChange,
  sidebarOpen,
  onToggleSidebar,
  sessions,
  contextAttention,
  sessionTitle,
}: {
  config: AIConfig;
  baseCurrency: CurrencyRateDetail;
  sessionId?: string | null;
  initialMessages: ChatMessage[];
  initialTimes: Array<string | undefined>;
  initialSummary?: ConversationSummary;
  onStreamComplete?: (messages: ChatMessage[], summary?: ConversationSummary) => void;
  saveError?: string | null;
  onStreamingChange?: (streaming: boolean) => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  sessions?: import("@/middlelayers/ai").ChatSessionMeta[];
  contextAttention?: boolean;
  sessionTitle?: string;
}) {
  const { t } = useTranslation();
  const [contextOpen, setContextOpen] = useState(false);
  const sizeClass = useSizeClass();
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
  const mobileHeaderHost = isIOS() && sizeClass.width !== "wide" ? document.getElementById("app-top-bar") : null;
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
  const failed = lastMessage?.role === "assistant" &&
    lastMessage.blocks.some(isRequestError);

  return (
    <Card
      data-testid="chat-card"
      data-state={chat.isStreaming ? "streaming" : "idle"}
      className="flex min-w-0 flex-1 flex-col overflow-hidden"
    >
      {mobileHeaderHost ? createPortal(<ChatHeader config={config} contextTokens={chat.contextTokens} sessionUsage={chat.sessionUsage}
        replyCount={chat.messages.filter((message) => message.role === "assistant").length}
        failed={failed} sessionTitle={sessionTitle} sidebarOpen={sidebarOpen} onToggleSidebar={onToggleSidebar}
        onOpenContext={() => setContextOpen(true)} contextOpen={contextOpen} contextAttention={contextAttention} />, mobileHeaderHost)
        : <ChatHeader config={config} contextTokens={chat.contextTokens} sessionUsage={chat.sessionUsage}
        replyCount={chat.messages.filter((message) => message.role === "assistant").length}
        failed={failed}
        sessionTitle={sessionTitle} sidebarOpen={sidebarOpen} onToggleSidebar={onToggleSidebar}
        onOpenContext={isIOS() ? () => setContextOpen(true) : undefined} contextOpen={contextOpen} contextAttention={contextAttention} />}
      {isIOS() && contextOpen && <ModalPage title={t("fidelity.assistant.context")} onDismiss={() => setContextOpen(false)}
        className="ios-assistant-context-sheet">
        <AssistantContextPanel config={config} sessions={sessions ?? []} baseCurrency={baseCurrency}
          translate={t} onCollapse={() => setContextOpen(false)} />
      </ModalPage>}
      {saveError && (
        <p role="alert" className="px-4 py-2 text-sm text-destructive">
          {t("assistant.chat.saveFailed")}: {saveError}
        </p>
      )}
      <ChatThread
        messages={chat.messages}
        initialTimes={initialTimes}
        isStreaming={chat.isStreaming}
        pricePerMillionTokens={config.pricePerMillionTokens}
        inputPricePerMillionTokens={config.inputPricePerMillionTokens}
        outputPricePerMillionTokens={config.outputPricePerMillionTokens}
        onPickPrompt={(text) => void chat.send(text)}
        currency={baseCurrency}
        onDecideAction={(id, decision) => void chat.decideAction(id, decision)}
        canDecideAction={!!sessionId && config.allowActions !== false && !chat.isStreaming && !saveError}
        model={config.model}
        onRetry={() => {
          const question = [...chat.messages].reverse().find((message) => message.role === "user");
          if (question?.role === "user") void chat.send(question.content);
        }}
      />
      {(chat.messages.length > 0 || isIOS()) && (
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
      />
    </Card>
  );
}

function ChatHeader({
  config, contextTokens, sessionUsage, replyCount, failed, sessionTitle, sidebarOpen, onToggleSidebar,
  onOpenContext, contextOpen, contextAttention,
}: {
  config: AIConfig;
  contextTokens: number;
  sessionUsage: import("@/middlelayers/ai/budget").TokenUsage;
  replyCount: number;
  failed?: boolean;
  sessionTitle?: string;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onOpenContext?: () => void;
  contextOpen?: boolean;
  contextAttention?: boolean;
}) {
  const { t } = useTranslation();
  const compact = useSizeClass().width !== "wide";
  const percent = Math.min(100, Math.round(contextTokens / config.contextSize * 100));
  if (isIOS() && compact) {
    const priceIn = config.inputPricePerMillionTokens ?? config.pricePerMillionTokens ?? 0;
    const priceOut = config.outputPricePerMillionTokens ?? config.pricePerMillionTokens ?? 0;
    const cost = (sessionUsage.promptTokens * priceIn + sessionUsage.completionTokens * priceOut) / 1_000_000;
    return <header className="fidelity-chat-header ios-d3-chat-header">
      <div className="fidelity-chat-header-primary">
      <button type="button" onClick={onToggleSidebar} aria-label={t("fidelity.assistant.chats")}
        data-testid="sidebar-toggle" className="fidelity-chat-header-button"><HamburgerMenuIcon aria-hidden="true" /></button>
      <div className="fidelity-chat-header-title">
        <h3>{sessionTitle || t("assistant.chat.title")}</h3>
        <span>{failed ? t("fidelity.assistant.requestFailed") : replyCount > 0
          ? t(replyCount === 1 ? "fidelity.assistant.oneReply" : "fidelity.assistant.manyReplies")
            .replace("{count}", String(replyCount)).replace("{cost}", `$${cost.toFixed(3)}`).replace("{model}", config.model)
          : t("fidelity.assistant.proModel").replace("{model}", config.model)}</span>
      </div>
      </div>
      {contextTokens > 0 && <span role="progressbar"
        aria-label={t("assistant.usage.context").replace("{percent}", String(percent))}
        aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}
        className="fidelity-chat-header-context">{percent}%</span>}
      <button type="button" onClick={onOpenContext} aria-label={t("fidelity.assistant.context")}
        aria-expanded={!!contextOpen} aria-description={contextAttention ? t("assistant.panes.attention") : undefined}
        data-testid="mobile-context-toggle" className="fidelity-chat-header-button mobile-context-toggle">
        <DashboardIcon aria-hidden="true" />
        {contextAttention && <span className="t3-assistant-attention" aria-hidden="true" />}
      </button>
      <Link to="/settings/assistant" aria-label={t("settings.tab.assistant")} data-testid="chat-open-settings"
        className="fidelity-chat-header-button"><FidelityIcon name="more" /></Link>
    </header>;
  }
  return (
    <CardHeader className="ios-d3-chat-header flex flex-row items-center justify-between gap-3 space-y-0 border-b border-[var(--glass-border)] bg-card/40 px-5 py-3 touch:px-3">
      <div className="ios-d3-chat-header-primary flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={isIOS() ? t("fidelity.assistant.chats") : t(sidebarOpen ? "ai.session.hide" : "ai.session.show")}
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
          className="ios-d3-chat-header-identity flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary"
        >
          <RocketIcon className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <CardTitle className="text-sm font-semibold leading-tight">
            {t("assistant.chat.title")}
          </CardTitle>
          <p className="ios-d3-chat-header-model truncate text-xs text-muted-foreground">
            <span className="font-mono">{config.model}</span>
            <span className="mx-1.5 opacity-50">·</span>
            <span className="font-mono">{config.endpoint}</span>
          </p>
        </div>
      </div>
      {onOpenContext && <button type="button" onClick={onOpenContext}
        aria-label={t("fidelity.assistant.context")} aria-expanded={!!contextOpen}
        aria-description={contextAttention ? t("assistant.panes.attention") : undefined}
        data-testid="mobile-context-toggle" className="fidelity-chat-header-button mobile-context-toggle">
        <DashboardIcon aria-hidden="true" />
        {contextAttention && <span className="t3-assistant-attention" aria-hidden="true" />}
      </button>}
      <div className="ios-d3-chat-header-usage ml-auto flex shrink-0 flex-col items-end gap-0.5 touch:ml-0 touch:items-start">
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
      <Button
        asChild
        variant="ghost"
        size="sm"
        className="ios-d3-chat-header-settings gap-1 text-muted-foreground hover:text-foreground"
        data-testid="chat-open-settings"
      >
        <Link to="/settings/assistant" aria-label={t("settings.tab.assistant")}>
          <GearIcon className="h-3.5 w-3.5" />
          <span className="ios-d3-chat-settings-label">{t("settings.tab.assistant")}</span>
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
  const navigate = useNavigate();
  if (isIOS()) {
    return <div className="fidelity-no-key" data-testid="assistant-not-configured">
      <div className="fidelity-no-key-page-head">
        <h1>{t("nav.assistant")}</h1>
        <p>{t("fidelity.assistant.noKeyDescription")}</p>
        <span>{t("fidelity.assistant.noKeyBadge")}</span>
      </div>
      <section className="fidelity-no-key-chat">
        <header className="fidelity-chat-header">
          <button type="button" className="fidelity-chat-header-button" onClick={() => navigate("/more")} aria-label={t("common.back")}>
            <FidelityIcon name="back" />
          </button>
          <div className="fidelity-chat-header-title"><strong>{t("nav.assistant")}</strong><span>{t("fidelity.assistant.notConfigured")}</span></div>
          <Link to="/settings/assistant" className="fidelity-chat-header-button" aria-label={t("settings.tab.assistant")}>
            <FidelityIcon name="more" />
          </Link>
        </header>
        <div className="fidelity-no-key-content">
          <div className="fidelity-no-key-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="7" cy="17" r="4" /><path d="M10 14 20 4m-2 2 2 2m-5 1 2 2" />
            </svg>
          </div>
          <h2>{t("fidelity.assistant.noKeyTitle")}</h2>
          <p>{t("fidelity.assistant.noKeyBody")}</p>
          <Link to="/settings/assistant" className="fidelity-no-key-cta" data-testid="assistant-empty-cta">
            {t("fidelity.assistant.openAiSettings")}<ChevronRightIcon aria-hidden="true" />
          </Link>
          <p className="fidelity-no-key-help">{t("fidelity.assistant.noKeyHelp")}</p>
        </div>
        <div className="fidelity-no-key-composer">
          <div><textarea disabled aria-label={t("assistant.chat.placeholder")} placeholder={t("fidelity.assistant.noKeyPlaceholder")} rows={1} />
            <button type="button" aria-label={t("assistant.chat.send")} disabled>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="m3 10 18-7-7 18-3-8-8-3Zm8 3 4-4" />
              </svg>
            </button>
          </div>
        </div>
      </section>
    </div>;
  }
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
          <pre data-selectable="" className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap rounded-md border border-destructive/20 bg-destructive/[0.04] p-2 font-mono text-[11px] text-destructive/80">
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
