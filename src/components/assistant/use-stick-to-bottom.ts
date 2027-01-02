import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/** Distance from the end, in px, that still counts as "at the bottom". */
const AT_BOTTOM_THRESHOLD = 100;

function viewportOf(content: HTMLElement | null): HTMLElement | null {
  // The Radix ScrollArea viewport is the element that scrolls.
  return content?.parentElement?.closest<HTMLElement>("[data-radix-scroll-area-viewport]") ?? null;
}

/**
 * Keeps a chat thread at its end while the reader is there.
 *
 * - A thread opens at its end, and stays there while its content grows after render (markdown,
 *   tables, fonts, async loads). A ResizeObserver follows growth, so this does not rely on the
 *   browser's scroll anchoring, which WebKit does not have.
 * - Scrolling away from the end stops following until the reader returns to it or a new turn starts.
 * - While `hold` is true (a reply that is only thinking so far) growth is not followed.
 * - `followWhile`, checked on each resize, follows growth even after the reader scrolled away
 *   (the iOS keyboard opening while the reader types).
 *
 * Scrolls are instant: a smooth scroll emits scroll events far from the end, which would read as
 * the reader scrolling away and stop the thread short of its end.
 */
export function useStickToBottom(contentRef: RefObject<HTMLElement | null>, {
  turns, revision, hold = false, followWhile,
}: { turns: number; revision: unknown; hold?: boolean; followWhile?: () => boolean }) {
  const stuckRef = useRef(true);
  const holdRef = useRef(hold);
  holdRef.current = hold;
  const followWhileRef = useRef(followWhile);
  followWhileRef.current = followWhile;
  const turnsRef = useRef(0);

  const toEnd = () => {
    const viewport = viewportOf(contentRef.current);
    if (viewport) viewport.scrollTop = viewport.scrollHeight;
  };

  // Follow the reader's position, and follow growth of the content and the viewport.
  useEffect(() => {
    const content = contentRef.current;
    const viewport = viewportOf(content);
    if (!content || !viewport) return;
    const onScroll = () => {
      stuckRef.current = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < AT_BOTTOM_THRESHOLD;
    };
    viewport.addEventListener("scroll", onScroll, { passive: true });
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        if (turnsRef.current === 0) return;
        if ((stuckRef.current && !holdRef.current) || followWhileRef.current?.()) viewport.scrollTop = viewport.scrollHeight;
      });
      observer.observe(content);
      observer.observe(viewport);
    }
    return () => {
      viewport.removeEventListener("scroll", onScroll);
      observer?.disconnect();
    };
  }, [contentRef]);

  // A new turn, including the messages of a chat that just opened, goes to the end.
  useLayoutEffect(() => {
    const previous = turnsRef.current;
    turnsRef.current = turns;
    if (turns === 0 || turns <= previous) return;
    stuckRef.current = true;
    toEnd();
    // Layout that settles in the next frame (fonts, lazy blocks) is caught here and by the observer.
    const frame = requestAnimationFrame(() => { if (stuckRef.current) toEnd(); });
    return () => cancelAnimationFrame(frame);
  }, [turns]); // eslint-disable-line react-hooks/exhaustive-deps

  // Streaming updates keep the end in view unless the reader scrolled away or the reply is thinking.
  useLayoutEffect(() => {
    if (turnsRef.current === 0 || !stuckRef.current || holdRef.current) return;
    toEnd();
  }, [revision]); // eslint-disable-line react-hooks/exhaustive-deps
}
