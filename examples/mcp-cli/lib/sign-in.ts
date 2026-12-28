// The part of a sign-in that the scripts of this example share: it shows where
// to sign in, and waits on localhost for what comes back.
//
// The address is shown and not opened. It comes from the server that somebody
// signs in to, and a shell that is given it to open a browser would run
// whatever commands the server has put in it.

import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { stdout as output } from "node:process";

export interface SignIn {
  /** Show where to sign in. From then on only an answer with the `state` of this address counts. */
  show(address: URL): void;
  /** What the service gives a token for, once somebody has signed in. */
  readonly code: Promise<string>;
  /** Stop waiting. */
  close(): void;
}

/**
 * Begins to listen first, so that nobody can be back before that. The service
 * sends people back to `redirectUrl`, which has to lead to this port.
 */
export async function listenForSignIn(port: number, redirectUrl: string, timeoutMs = 5 * 60_000): Promise<SignIn> {
  const path = new URL(redirectUrl).pathname;
  let expected: string | null = null;
  let settle!: { code: (code: string) => void; failed: (error: Error) => void };
  const code = new Promise<string>((resolve, reject) => { settle = { code: resolve, failed: reject }; });
  // It may fail before anybody waits for it.
  code.catch(() => {});

  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? "/", "http://localhost");
    if (pathname !== path) return answer(response, 404, "There is nothing here.");
    // Any page can send a browser to this address. Only the one that was shown knows its `state`.
    if (expected === null || searchParams.get("state") !== expected) return answer(response, 400, "This is not the answer to the sign-in that is going on.");
    const given = searchParams.get("code");
    if (!given) {
      answer(response, 400, "The sign-in didn't work. You can close this tab. The terminal says why.");
      settle.failed(new Error(`The sign-in was refused: ${searchParams.get("error") ?? "no code came back"}`));
    } else {
      answer(response, 200, "You are signed in. You can close this tab and go back to the terminal.");
      settle.code(given);
    }
    close();
  });
  const timer = setTimeout(() => {
    settle.failed(new Error(`Nobody signed in within ${Math.round(timeoutMs / 1000)} seconds.`));
    close();
  }, timeoutMs);
  const close = () => {
    clearTimeout(timer);
    server.close();
  };

  server.listen(port, "127.0.0.1");
  await once(server, "listening").catch((error: unknown) => { close(); throw error; });

  return {
    show(address) {
      expected = address.searchParams.get("state");
      if (expected === null) throw new Error("The address to sign in at has no `state`, so an answer can't be told from anybody else's.");
      output.write(`\nOpen this address in your browser to sign in:\n\n  ${address}\n\nWaiting for you to allow it...\n\n`);
    },
    code,
    close,
  };
}

function answer(response: ServerResponse, status: number, text: string): void {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8", connection: "close" }).end(`${text}\n`);
}
