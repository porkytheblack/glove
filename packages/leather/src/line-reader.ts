import { createInterface, type Interface } from "node:readline";

/**
 * Terminal input as a queue. Lines typed while the agent works are kept for
 * the next prompt instead of being dropped; a prompt can also ask only for
 * lines typed after it appeared (an approval must never be answered by a
 * message typed ahead).
 */
export class LineReader {
  readonly rl: Interface;
  private readonly lines: Array<{ readonly seq: number; readonly text: string }> = [];
  private readonly waiters: Array<{ readonly after: number; readonly resolve: (text: string | null) => void }> = [];
  private seq = 0;
  private closed = false;

  constructor(input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout) {
    this.rl = createInterface({ input, output, terminal: Boolean((input as { isTTY?: boolean }).isTTY) });
    this.rl.on("line", (text) => {
      const line = { seq: ++this.seq, text };
      const waiter = this.waiters.findIndex((item) => line.seq > item.after);
      if (waiter >= 0) this.waiters.splice(waiter, 1)[0]!.resolve(text);
      else this.lines.push(line);
    });
    this.rl.on("close", () => {
      this.closed = true;
      for (const waiter of this.waiters.splice(0)) waiter.resolve(null);
    });
  }

  /** The next line, typed ahead or not. Null once input has closed. */
  read(prompt: string): Promise<string | null> {
    return this.take(prompt, 0);
  }

  /** The next line typed after this prompt appears. Earlier lines stay queued. */
  ask(prompt: string): Promise<string | null> {
    return this.take(prompt, this.seq);
  }

  private take(prompt: string, after: number): Promise<string | null> {
    const index = this.lines.findIndex((line) => line.seq > after);
    if (index >= 0) {
      const [line] = this.lines.splice(index, 1);
      process.stdout.write(`${prompt}${line!.text}\n`);
      return Promise.resolve(line!.text);
    }
    if (this.closed) return Promise.resolve(null);
    this.rl.setPrompt(prompt);
    this.rl.prompt();
    return new Promise((resolve) => this.waiters.push({ after, resolve }));
  }

  close(): void {
    this.rl.close();
  }
}
