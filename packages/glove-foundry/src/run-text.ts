import type { FoundryEvent } from "./observability.js";

/**
 * What a run says, for a client that reads nothing but text. A terminal that
 * the agent writes in a reply isn't part of its text, so its link follows the
 * reply, on a line of its own.
 */
export class RunText {
  private sent = "";
  private readonly links: string[] = [];
  private readonly seen = new Set<string>();

  constructor(
    private readonly runId: string,
    private readonly send: (text: string) => void,
  ) {}

  /** Everything that was sent so far. */
  get text(): string {
    return this.sent;
  }

  /** An event of any run, as often as it comes. */
  readonly take = (event: FoundryEvent): void => {
    if (event.runId !== this.runId || this.seen.has(event.id)) return;
    this.seen.add(event.id);
    const { text, url, draft } = (event.data ?? {}) as { text?: unknown; url?: unknown; draft?: unknown };
    if (event.type.endsWith("text_delta") && typeof text === "string") {
      this.sendLinks();
      this.add(text);
    }
    // One that a tool opened has no draft: the agent has its link, and says it itself.
    if (event.type === "agent.terminal_opened" && draft !== undefined) {
      this.links.push(String(url));
      // Nothing was sent if the model doesn't stream. Its whole reply has the link in its place.
      if (this.sent) this.sendLinks();
    }
  };

  /** The run has ended, with this as its reply. It is sent unless the model streamed it. */
  end(reply: string): void {
    if (!this.sent) this.add(reply);
  }

  private sendLinks(): void {
    for (const link of this.links.splice(0)) this.add(`${!this.sent || this.sent.endsWith("\n") ? "" : "\n"}${link}\n`);
  }

  private add(text: string): void {
    if (!text) return;
    this.sent += text;
    this.send(text);
  }
}
