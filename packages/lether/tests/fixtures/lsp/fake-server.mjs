// A deterministic language server for tests, speaking LSP over stdio.
//
// Diagnostics: every `ERROR(text)` in a document is an error and every
// `WARN(text)` a warning, at the position of the marker. Definition finds
// `def <word>` in any open document; references finds every whole-word
// occurrence; hover answers `word: <word>`. Hovering `hang` never answers,
// hovering `crash` exits. Behaviour is tuned with FAKE_LSP_* variables.
import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";

const env = process.env;
const documents = new Map();
let buffer = Buffer.alloc(0);

if (env.FAKE_LSP_IGNORE_TERM) process.on("SIGTERM", () => undefined);

function log(line) {
  if (env.FAKE_LSP_LOG) appendFileSync(env.FAKE_LSP_LOG, `${line}\n`);
}

function send(message) {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }), "utf8");
  process.stdout.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
}

function diagnosticsOf(text) {
  const out = [];
  text.split(/\r\n|\r|\n/).forEach((line, index) => {
    for (const match of line.matchAll(/(ERROR|WARN)\(([^)]*)\)/g)) {
      out.push({
        range: { start: { line: index, character: match.index }, end: { line: index, character: match.index + match[0].length } },
        severity: match[1] === "ERROR" ? 1 : 2,
        code: match[1] === "ERROR" ? "E1" : 2,
        source: "fake",
        message: match[2],
      });
    }
  });
  return out;
}

function publish(uri) {
  const document = documents.get(uri);
  if (!document || env.FAKE_LSP_PULL) return;
  const deliver = () => send({
    method: "textDocument/publishDiagnostics",
    params: { uri, ...(env.FAKE_LSP_NO_VERSION ? {} : { version: document.version }), diagnostics: diagnosticsOf(document.text) },
  });
  const delay = Number(env.FAKE_LSP_DELAY ?? 0);
  if (delay) setTimeout(deliver, delay);
  else deliver();
}

function wordAt(uri, position) {
  const line = (documents.get(uri)?.text ?? "").split(/\r\n|\r|\n/)[position.line] ?? "";
  let start = position.character;
  let end = position.character;
  while (start > 0 && /\w/.test(line[start - 1])) start--;
  while (end < line.length && /\w/.test(line[end])) end++;
  return line.slice(start, end);
}

function occurrences(word, pattern) {
  const out = [];
  for (const [uri, document] of documents) {
    document.text.split(/\r\n|\r|\n/).forEach((line, index) => {
      for (const match of line.matchAll(pattern)) {
        const character = match.index + match[0].length - word.length;
        out.push({ uri, range: { start: { line: index, character }, end: { line: index, character: character + word.length } } });
      }
    });
  }
  return out;
}

function handle(message) {
  const { id, method, params } = message;
  if (method) log(method + (params?.textDocument?.version !== undefined ? ` v${params.textDocument.version}` : ""));
  switch (method) {
    case "initialize": {
      if (env.FAKE_LSP_PIDFILE) {
        const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
        writeFileSync(env.FAKE_LSP_PIDFILE, JSON.stringify({ server: process.pid, child: child.pid }));
      }
      if (env.FAKE_LSP_SLOW_START) return;
      send({ id, result: { capabilities: { textDocumentSync: 1, hoverProvider: true, definitionProvider: true, referencesProvider: true, ...(env.FAKE_LSP_PULL ? { diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false } } : {}) } } });
      return;
    }
    case "initialized":
      // Ask the client something, as real servers do.
      send({ id: "cfg1", method: "workspace/configuration", params: { items: [{ section: "fake" }] } });
      return;
    case "textDocument/didOpen":
      documents.set(params.textDocument.uri, { text: params.textDocument.text, version: params.textDocument.version });
      publish(params.textDocument.uri);
      return;
    case "textDocument/didChange": {
      const document = documents.get(params.textDocument.uri);
      document.text = params.contentChanges.at(-1).text;
      document.version = params.textDocument.version;
      publish(params.textDocument.uri);
      return;
    }
    case "textDocument/didClose":
      documents.delete(params.textDocument.uri);
      return;
    case "textDocument/diagnostic": {
      const document = documents.get(params.textDocument.uri);
      send({ id, result: { kind: "full", items: document ? diagnosticsOf(document.text) : [] } });
      return;
    }
    case "textDocument/hover": {
      const word = wordAt(params.textDocument.uri, params.position);
      if (word === "hang") return;
      if (word === "crash") process.exit(3);
      send({ id, result: word ? { contents: { kind: "markdown", value: `\`\`\`fake\nword: ${word}\n\`\`\`` } } : null });
      return;
    }
    case "textDocument/definition": {
      const word = wordAt(params.textDocument.uri, params.position);
      const found = word ? occurrences(word, new RegExp(`\\bdef ${word}\\b`, "g")) : [];
      send({ id, result: found.length ? found : null });
      return;
    }
    case "textDocument/references": {
      const word = wordAt(params.textDocument.uri, params.position);
      send({ id, result: word ? occurrences(word, new RegExp(`\\b${word}\\b`, "g")) : [] });
      return;
    }
    case "shutdown":
      if (env.FAKE_LSP_IGNORE_SHUTDOWN) return;
      send({ id, result: null });
      return;
    case "exit":
      process.exit(0);
      return;
    case "$/cancelRequest":
      return;
    default:
      if (id !== undefined && method) send({ id, error: { code: -32601, message: `unhandled ${method}` } });
  }
}

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const end = buffer.indexOf("\r\n\r\n");
    if (end < 0) return;
    const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, end).toString())[1]);
    if (buffer.length < end + 4 + length) return;
    const message = JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString("utf8"));
    buffer = buffer.subarray(end + 4 + length);
    handle(message);
  }
});
process.stdin.on("end", () => process.exit(0));
