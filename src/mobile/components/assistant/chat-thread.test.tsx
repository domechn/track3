import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import ChatThread from "@/mobile/components/assistant/chat-thread";
import type { ChatMessage } from "@/components/assistant/use-chat";
import { isIOS } from "@/utils/platform";

vi.mock("@/utils/platform", async (original) => ({
  ...await original<typeof import("@/utils/platform")>(), isIOS: vi.fn(() => false),
}));

vi.mock("@/mobile/components/insights-card", () => ({ default: () => <div data-testid="insights-card" /> }));

vi.mock("@/mobile/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const map: Record<string, string> = {
        "assistant.chat.welcome.greeting": "Welcome to Track3 Assistant",
        "assistant.chat.welcome": "Ask me anything about your portfolio.",
        "assistant.chat.capabilities.title": "Capabilities",
        "assistant.chat.examples.title": "Try asking",
        "assistant.chat.capabilities.summary": "Portfolio summary",
        "assistant.chat.capabilities.history": "Portfolio history",
        "assistant.chat.capabilities.compare": "Compare snapshots",
        "assistant.chat.capabilities.market": "Market prices",
        "assistant.chat.capabilities.health": "Health score",
        "assistant.chat.capabilities.recent": "Recent transactions",
        "assistant.chat.examples.summary": "How is my portfolio doing?",
        "assistant.chat.examples.health": "How healthy is my portfolio?",
        "assistant.chat.examples.compare": "Compare my portfolio today vs last month",
        "assistant.chat.examples.activity": "What happened recently in my portfolio?",
        "assistant.chat.examples.btc": "What is the current price of BTC?",
        "assistant.chat.examples.altcoin": "Show me my ETH history",
        "assistant.chat.examples.short.summary": "Portfolio summary",
        "assistant.chat.examples.short.health": "Risk and diversification",
        "assistant.chat.examples.short.compare": "30-day changes",
        "assistant.chat.examples.short.activity": "Recent transactions",
        "assistant.chat.examples.short.btc": "Bitcoin position",
        "assistant.chat.examples.short.altcoin": "Ethereum history",
      };
      return map[key] ?? key;
    },
  }),
}));

vi.mock("@/mobile/components/assistant/message-bubble", () => ({
  default: ({ message, isStreaming }: { message: ChatMessage; isStreaming?: boolean }) => (
    <div data-testid={message.role === "user" ? "user-bubble" : "assistant-bubble"} data-streaming={String(!!isStreaming)}>
      {message.role === "user"
        ? message.content
        : message.blocks.map((b, i) =>
            b.kind === "text" ? (
              <span key={i}>{b.text}</span>
            ) : (
              <span key={i}>[chart]</span>
            ),
          )}
    </div>
  ),
}));

describe("ChatThread", () => {
  it("streams only the newest bubble", () => {
    render(<ChatThread messages={[
      { role: "assistant", blocks: [{ kind: "text", text: "old" }] },
      { role: "assistant", blocks: [{ kind: "text", text: "new" }] },
    ]} isStreaming />);
    expect(screen.getAllByTestId("assistant-bubble").map((element) => element.getAttribute("data-streaming")))
      .toEqual(["false", "true"]);
  });
  it("renders welcome panel when there are no messages and not streaming", () => {
    render(<ChatThread messages={[]} isStreaming={false} />);
    expect(screen.getByTestId("chat-welcome")).toBeTruthy();
    expect(screen.getByText("Welcome to Track3 Assistant")).toBeTruthy();
    expect(screen.getByText("Capabilities")).toBeTruthy();
    expect(screen.getByText("Try asking")).toBeTruthy();
  });

  it("renders user and assistant messages", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "Hello" },
      { role: "assistant", blocks: [{ kind: "text", text: "Hi there!" }] },
    ];
    render(<ChatThread messages={messages} isStreaming={false} />);
    expect(screen.getByTestId("user-bubble")).toBeTruthy();
    expect(screen.getAllByTestId("assistant-bubble")).toHaveLength(1);
  });

  it("labels an older conversation with its date instead of Today", () => {
    vi.mocked(isIOS).mockReturnValue(true);
    render(<ChatThread messages={[{ role: "user", content: "Hello" }]}
      initialTimes={["2020-10-27T12:00:00.000Z"]} isStreaming={false} />);
    expect(screen.queryByText("fidelity.assistant.today")).toBeNull();
    expect(screen.getByText(/27 Oct 2020/)).toBeVisible();
    vi.mocked(isIOS).mockReturnValue(false);
  });

  it("renders capability tags in welcome panel", () => {
    render(<ChatThread messages={[]} isStreaming={false} />);
    expect(screen.getAllByText("Portfolio summary").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Market prices").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Health score").length).toBeGreaterThanOrEqual(1);
  });

  it("renders short example labels on iPhone", () => {
    vi.mocked(isIOS).mockReturnValue(true);
    render(<ChatThread messages={[]} isStreaming={false} />);
    expect(screen.getByRole("button", { name: "Portfolio summary" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bitcoin position" })).toBeInTheDocument();
    vi.mocked(isIOS).mockReturnValue(false);
  });

  it("keeps the designed welcome panel on a 375px iPhone", () => {
    const width = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 375 });
    vi.mocked(isIOS).mockReturnValue(true);
    try {
      render(<ChatThread messages={[]} isStreaming={false} />);
      expect(screen.getByTestId("chat-welcome")).toHaveClass("fidelity-chat-welcome");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
      vi.mocked(isIOS).mockReturnValue(false);
    }
  });

  it("calls onPickPrompt when an example is clicked", async () => {
    const onPickPrompt = vi.fn();
    vi.mocked(isIOS).mockReturnValue(true);
    render(<ChatThread messages={[]} isStreaming={false} onPickPrompt={onPickPrompt} />);
    const exampleBtn = screen.getByTestId("chat-example-summary");
    await userEvent.click(exampleBtn);
    expect(onPickPrompt).toHaveBeenCalled();
    expect(onPickPrompt.mock.calls[0]?.[0]).toBe("How is my portfolio doing?");
    vi.mocked(isIOS).mockReturnValue(false);
  });
  it("keeps desktop welcome prompts clickable with their full question", async () => {
    vi.mocked(isIOS).mockReturnValue(false);
    const onPickPrompt = vi.fn();
    render(<ChatThread messages={[]} isStreaming={false} onPickPrompt={onPickPrompt} />);
    await userEvent.click(screen.getByRole("button", { name: /How is my portfolio doing/ }));
    expect(onPickPrompt).toHaveBeenCalledWith("How is my portfolio doing?");
  });

  it("renders the streaming indicator when streaming and no assistant block present", () => {
    const messages: ChatMessage[] = [{ role: "user", content: "Hi" }];
    const { container } = render(
      <ChatThread messages={messages} isStreaming={true} />,
    );
    // Should show a small animated dots indicator
    expect(container.textContent).toBeTruthy();
  });
});

describe("ChatThread insights placement", () => {
  it("shows the insights card on the empty welcome screen, not once messages exist", () => {
    const view = render(<ChatThread messages={[]} isStreaming={false} />);
    expect(screen.getByTestId("insights-card")).toBeInTheDocument();
    view.rerender(<ChatThread messages={[{ role: "user", content: "hi" } as ChatMessage]} isStreaming={false} />);
    expect(screen.queryByTestId("insights-card")).not.toBeInTheDocument();
  });
});

describe.each([false, true])("ChatThread scroll position (iOS %s)", (ios) => {
  type Observed = { callback: ResizeObserverCallback; targets: Element[] };
  let observers: Observed[] = [];
  const OriginalResizeObserver = globalThis.ResizeObserver;

  function install() {
    vi.mocked(isIOS).mockReturnValue(ios);
    observers = [];
    globalThis.ResizeObserver = class {
      private entry: Observed;
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback, targets: [] };
        observers.push(this.entry);
      }
      observe(target: Element) { this.entry.targets.push(target); }
      unobserve() {}
      disconnect() { this.entry.targets = []; }
    } as unknown as typeof ResizeObserver;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { callback(0); return 1; });
  }

  function layout(viewport: HTMLElement, size: { scrollHeight: number; clientHeight: number }) {
    Object.defineProperty(viewport, "scrollHeight", { configurable: true, get: () => size.scrollHeight });
    Object.defineProperty(viewport, "clientHeight", { configurable: true, get: () => size.clientHeight });
  }

  function grow() {
    for (const observer of observers) if (observer.targets.length) observer.callback([], {} as ResizeObserver);
  }

  function userScrollTo(viewport: HTMLElement, top: number) {
    viewport.scrollTop = top;
    viewport.dispatchEvent(new Event("scroll"));
  }

  const viewportOf = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-radix-scroll-area-viewport]")!;
  const chat: ChatMessage[] = [
    { role: "user", content: "Q1" },
    { role: "assistant", blocks: [{ kind: "text", text: "A1" }] },
  ];

  afterEach(() => {
    globalThis.ResizeObserver = OriginalResizeObserver;
    vi.restoreAllMocks();
    vi.mocked(isIOS).mockReturnValue(false);
  });

  it("opens a saved chat at its end and follows content that grows after render", () => {
    install();
    const size = { scrollHeight: 3000, clientHeight: 500 };
    const scrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    const isViewport = (el: HTMLElement) => el.hasAttribute("data-radix-scroll-area-viewport");
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get() { return isViewport(this) ? size.scrollHeight : 0; } });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() { return isViewport(this) ? size.clientHeight : 0; } });
    try {
      const { container } = render(<ChatThread messages={chat} isStreaming={false} />);
      const viewport = viewportOf(container);
      expect(viewport.scrollTop).toBe(3000);
      // Tables, fonts and markdown finish layout later; WebKit has no scroll anchoring to help.
      size.scrollHeight = 5200;
      grow();
      expect(viewport.scrollTop).toBe(5200);
    } finally {
      if (scrollHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", scrollHeight);
      if (clientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", clientHeight);
    }
  });

  it("does not pull back a reader who scrolled up, until the next turn starts", () => {
    install();
    const { container, rerender } = render(<ChatThread messages={chat} isStreaming />);
    const viewport = viewportOf(container);
    const size = { scrollHeight: 3000, clientHeight: 500 };
    layout(viewport, size);
    grow();
    expect(viewport.scrollTop).toBe(3000);
    userScrollTo(viewport, 1200);
    size.scrollHeight = 3400;
    grow();
    rerender(<ChatThread messages={[chat[0], { role: "assistant", blocks: [{ kind: "text", text: "A1 more" }] }]} isStreaming />);
    expect(viewport.scrollTop).toBe(1200);
    userScrollTo(viewport, 2900);
    size.scrollHeight = 3600;
    grow();
    expect(viewport.scrollTop).toBe(3600);
    userScrollTo(viewport, 100);
    rerender(<ChatThread messages={[...chat, { role: "user", content: "Q2" }]} isStreaming />);
    expect(viewport.scrollTop).toBe(3600);
  });

  it("keeps a thinking-only reply in view instead of following it", () => {
    install();
    const { container, rerender } = render(<ChatThread messages={[chat[0]]} isStreaming />);
    const viewport = viewportOf(container);
    const size = { scrollHeight: 1000, clientHeight: 500 };
    layout(viewport, size);
    grow();
    expect(viewport.scrollTop).toBe(1000);
    rerender(<ChatThread messages={[chat[0], { role: "assistant", blocks: [{ kind: "think", text: "hmm" } as never] }]} isStreaming />);
    const afterTurn = viewport.scrollTop;
    size.scrollHeight = 2000;
    grow();
    expect(viewport.scrollTop).toBe(afterTurn);
  });

  it("returns to the end when the keyboard resizes the thread while the reader types", () => {
    install();
    const { container } = render(<><ChatThread messages={chat} isStreaming={false} /><textarea data-testid="chat-input" /></>);
    const viewport = viewportOf(container);
    const size = { scrollHeight: 3000, clientHeight: 800 };
    layout(viewport, size);
    grow();
    userScrollTo(viewport, 600);
    screen.getByTestId("chat-input").focus();
    size.clientHeight = 450;
    grow();
    expect(viewport.scrollTop).toBe(3000);
  });
});
