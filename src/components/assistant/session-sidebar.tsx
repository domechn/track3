import { useEffect, useMemo, useState } from "react";
import { useTranslation, type Locale } from "@/i18n";
import { cn } from "@/lib/utils";
import ConfirmDeleteDialog from "@/components/common/confirm-delete-dialog";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
  ArchiveIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DotsHorizontalIcon,
  DrawingPinIcon,
  PinTopIcon,
  PlusIcon,
  LockClosedIcon,
  ChevronLeftIcon,
  TrashIcon,
} from "@radix-ui/react-icons";
import { isArchivedSession, type ChatSessionMeta } from "@/middlelayers/ai";

export type SessionSidebarProps = {
  sessions: ChatSessionMeta[];
  activeId: string | null;
  processingId?: string | null;
  isLoading: boolean;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onPin: (id: string, pinned: boolean) => void;
  onArchive?: (id: string, archived: boolean) => void;
  /** Chats with a pending approval that has not expired; an archived one opens the Archived section. */
  pendingApprovalIds?: ReadonlySet<string>;
  onCollapse?: () => void;
  collapseRef?: React.Ref<HTMLButtonElement>;
  controlsId?: string;
};

function relativeTime(iso: string, t: (key: string) => string, locale: Locale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return t("ai.session.relative.justNow");
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return t("fidelity.assistant.yesterday");
  return date.toLocaleDateString(locale === "zh" ? "zh-CN" : "en-GB", { day: "numeric", month: "short" });
}

export default function SessionSidebar({
  sessions,
  activeId,
  processingId,
  isLoading,
  onSelect,
  onNew,
  onDelete,
  onPin,
  onArchive,
  pendingApprovalIds,
  onCollapse,
  collapseRef,
  controlsId = "assistant-chats",
}: SessionSidebarProps) {
  const { t, locale } = useTranslation();

  const pinned = useMemo(() => sessions.filter((s) => s.pinned === 1), [sessions]);
  const recent = useMemo(() => sessions.filter((s) => s.pinned === 0), [sessions]);
  const archived = useMemo(() => sessions.filter(isArchivedSession), [sessions]);
  const today = useMemo(() => recent.filter((s) => new Date(s.updatedAt).toDateString() === new Date().toDateString()), [recent]);
  const earlier = useMemo(() => recent.filter((s) => new Date(s.updatedAt).toDateString() !== new Date().toDateString()), [recent]);
  const mustShowArchived = archived.some((s) => s.id === activeId || !!pendingApprovalIds?.has(s.id));
  const [archivedOpen, setArchivedOpen] = useState(mustShowArchived);
  useEffect(() => {
    if (mustShowArchived) setArchivedOpen(true);
  }, [mustShowArchived]);

  const item = (s: ChatSessionMeta) => (
    <SessionItem
      key={s.id}
      session={s}
      isActive={s.id === activeId}
      isProcessing={s.id === processingId}
      needsApproval={!!pendingApprovalIds?.has(s.id)}
      onSelect={onSelect}
      onDelete={onDelete}
      onPin={onPin}
      onArchive={onArchive}
      t={t}
      locale={locale}
    />
  );

  return (
    <div
      className="flex h-full w-[300px] shrink-0 flex-col border-r border-[var(--glass-border)] bg-card/40"
      data-testid="session-sidebar"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[var(--glass-border)] px-3 py-2.5">
        <h2 className="text-[15px] font-semibold text-foreground">
          {t("fidelity.assistant.chats")}
        </h2>
        <div className="t3-assistant-sidebar-actions"><Button
          variant="ghost"
          size="sm"
          onClick={onNew}
          className="touch:h-11 gap-1 px-2 text-xs h-7"
          data-testid="session-new-chat"
        >
          <PlusIcon className="h-3.5 w-3.5" />
          {t("ai.session.newChat")}
        </Button>
        {onCollapse && <button type="button" onClick={onCollapse} ref={collapseRef}
          aria-label={t("assistant.panes.collapseChats")} aria-expanded="true" aria-controls={controlsId}
          title={`${t("assistant.panes.collapseChats")} (Ctrl/⌘+Shift+[)`}
          className="t3-assistant-pane-toggle" data-testid="chats-header-toggle">
          <ChevronLeftIcon aria-hidden="true" />
        </button>}</div>
      </div>

      {/* Session list */}
      <ScrollArea className="flex-1">
        {isLoading && sessions.length === 0 ? (
          <div className="space-y-2 p-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-[52px] w-full rounded-md" />
            ))}
          </div>
        ) : sessions.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-4 py-12 text-center">
            <p className="text-sm text-muted-foreground">{t("ai.session.empty")}</p>
          </div>
        ) : (
          <div className="py-1">
            {pinned.length > 0 && (
              <div data-section="pinned">
                <div className="px-3 pb-0.5 pt-2.5">
                  <span className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
                    {t("ai.session.pinned")}
                  </span>
                </div>
                {pinned.map(item)}
              </div>
            )}
            {pinned.length > 0 && recent.length > 0 && (
              <Separator className="mx-3 my-1" />
            )}
            {today.length > 0 && (
              <div data-section="today">
                <div className="px-3 pb-0.5 pt-2.5">
                  <span className="text-xs text-muted-foreground">
                    {t("fidelity.assistant.today")}
                  </span>
                </div>
                {today.map(item)}
              </div>
            )}
            {earlier.length > 0 && (
              <div data-section="earlier">
                <div className="px-3 pb-0.5 pt-2.5">
                  <span className="text-xs text-muted-foreground">
                    <span className="t3-assistant-earlier-label">{t("fidelity.assistant.earlier")}</span>
                    <span className="t3-assistant-recent-label">{t("ai.session.recent")}</span>
                  </span>
                </div>
                {earlier.map(item)}
              </div>
            )}
            {archived.length > 0 && (
              <div data-section="archived" className="t3-assistant-archived">
                <button type="button" className="t3-assistant-archived-toggle"
                  aria-expanded={archivedOpen} aria-controls="assistant-archived-chats"
                  onClick={() => setArchivedOpen((open) => !open)} data-testid="session-archived-toggle">
                  {archivedOpen ? <ChevronDownIcon aria-hidden="true" /> : <ChevronRightIcon aria-hidden="true" />}
                  <span>{t("ai.session.archived")}</span>
                  <span className="t3-assistant-archived-count">{archived.length}</span>
                </button>
                {archivedOpen && <div id="assistant-archived-chats">{archived.map(item)}</div>}
              </div>
            )}
          </div>
        )}
      </ScrollArea>
      <div className="t3-assistant-session-foot"><LockClosedIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />{t("fidelity.assistant.storage")}</div>
    </div>
  );
}

function SessionItem({
  session,
  isActive,
  isProcessing = false,
  needsApproval = false,
  onSelect,
  onDelete,
  onPin,
  onArchive,
  t,
  locale,
}: {
  session: ChatSessionMeta;
  isActive: boolean;
  isProcessing?: boolean;
  needsApproval?: boolean;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onPin: (id: string, pinned: boolean) => void;
  onArchive?: (id: string, archived: boolean) => void;
  t: (key: string) => string;
  locale: Locale;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const archived = isArchivedSession(session);
  const title = session.title || t("ai.session.untitled");

  return (
      <div
        className={cn(
          "t3-assistant-session-item group relative mx-2 rounded-md px-3 py-2 text-left transition-colors border-l-2",
          "hover:bg-accent/60",
          isActive && "bg-accent border-primary",
          !isActive && "border-transparent",
        )}
        data-testid={`session-item-${session.id}`}
        data-active={isActive ? "true" : undefined}
        data-menu-open={menuOpen || confirmOpen ? "true" : undefined}
        data-attention={needsApproval ? "true" : undefined}
      >
        <div className="flex items-start gap-1">
          <button
            type="button"
            onClick={() => onSelect(session.id)}
            aria-current={isActive ? "true" : undefined}
            className="min-h-8 touch:min-h-11 min-w-0 flex-1 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-testid={`session-select-${session.id}`}
          >
            <span className="flex min-w-0 items-center gap-2">
              {isProcessing && (
                <span className="relative flex h-2 w-2 shrink-0">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary/75 opacity-75 motion-reduce:animate-none" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
                </span>
              )}
              <span className="truncate text-sm font-medium leading-snug text-foreground/90">
                {title}
              </span>
            </span>
            {needsApproval && <span className="t3-assistant-session-attention">{t("ai.session.needsApproval")}</span>}
            <span className="mt-0.5 block truncate text-xs text-muted-foreground">{session.preview || relativeTime(session.updatedAt, t, locale)}</span>
          </button>
          <span className="t3-assistant-session-time">{relativeTime(session.updatedAt, t, locale)}</span>
          {/* Always reachable: shown on the open chat, on hover and focus, and on touch screens. */}
          <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger
              aria-haspopup="menu"
              aria-label={t("ai.session.moreActionsFor").replace("{title}", title)}
              title={t("ai.session.moreActionsFor").replace("{title}", title)}
              className="t3-assistant-session-menu"
              data-testid={`session-menu-${session.id}`}
            >
              <DotsHorizontalIcon aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-36" data-testid={`session-menu-content-${session.id}`}>
              {!archived && (
                <DropdownMenuItem className="gap-2" data-testid={`session-pin-${session.id}`}
                  onClick={() => onPin(session.id, session.pinned !== 1)}>
                  {session.pinned === 1 ? <PinTopIcon aria-hidden="true" /> : <DrawingPinIcon aria-hidden="true" />}
                  {session.pinned === 1 ? t("ai.session.unpin") : t("ai.session.pin")}
                </DropdownMenuItem>
              )}
              {onArchive && (
                <DropdownMenuItem className="gap-2" data-testid={`session-archive-${session.id}`}
                  onClick={() => onArchive(session.id, !archived)}>
                  <ArchiveIcon aria-hidden="true" />
                  {archived ? t("ai.session.unarchive") : t("ai.session.archive")}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem className="gap-2 text-destructive" data-testid={`session-delete-${session.id}`}
                onClick={() => setConfirmOpen(true)}>
                <TrashIcon aria-hidden="true" />
                {t("ai.session.delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <ConfirmDeleteDialog
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            title={t("ai.session.confirmDeleteTitle")}
            description={t("ai.session.confirmDeleteBody")}
            cancelLabel={t("ai.session.cancel")}
            actions={[{
              label: t("ai.session.delete"),
              onClick: () => onDelete(session.id),
            }]}
          />
        </div>
      </div>
  );
}
