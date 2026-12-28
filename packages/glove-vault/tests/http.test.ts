// `glove_http_request` as the executor makes it, against servers on this computer.

import assert from "node:assert/strict";
import { createServer as createSecureServer } from "node:https";
import type { AddressInfo } from "node:net";
import { describe, it, type TestContext } from "node:test";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { utf8 } from "../src/bytes.js";
import { prepareRequest, sendRequest, type HttpContext, type HttpLimits, type HttpResult } from "../src/executor/http.js";
import { isPublicAddress, reasonFor, type Reach } from "../src/executor/network.js";
import { Scrubber } from "../src/scrub.js";
import { selfSigned } from "./support/certificate.js";
import { startSite, type Answer, type Site } from "./support/site.js";

const VALUE = 'made-up "pass" & 5512/x';
const PLACEHOLDER = "‹Airline password›";
const password = { $vault: "vlt_1", field: "password" };

interface Options {
  readonly value?: string;
  readonly reach?: Partial<Reach>;
  readonly limits?: Partial<HttpLimits>;
  readonly sites?: ReadonlyArray<Site>;
  readonly signal?: AbortSignal;
}

async function request(args: unknown, { value = VALUE, reach = {}, limits = {}, sites = [], signal }: Options = {}): Promise<{ result: HttpResult; handedOver: number }> {
  let handedOver = 0;
  const context: HttpContext = {
    reach: { privateOrigins: new Set(sites.map((site) => site.origin)), ...reach },
    limits: { timeoutMs: 5000, maxResponse: 20_000, ...limits },
    signal: signal ?? new AbortController().signal,
    valueOf: () => utf8(value),
    scrubber: new Scrubber([{ value: utf8(value), placeholder: PLACEHOLDER }]),
    longestValue: utf8(value).length,
    onHandedOver: () => void handedOver++,
  };
  const result = await sendRequest(prepareRequest(args), context);
  return { result, handedOver };
}

const site = (t: TestContext, answer?: Answer) => startSite(t, answer);

describe("what is sent", () => {
  it("puts the value into headers, JSON, forms and texts, escaped for where it stands", async (t) => {
    const server = await site(t);
    const { origin } = server;
    const send = (args: object) => request({ url: `${origin}/v1?q=1#part`, method: "POST", ...args }, { sites: [server] });
    await send({ headers: { "X-Key": password, authorization: { $vaultText: ["Bearer ", password, "!"] } } });
    await send({ body: { user: "jo", password, nested: [{ again: { $vaultText: ["<", password, ">"] } }], n: 1, no: null, yes: true, left: undefined } });
    await send({ headers: { "content-type": "application/x-www-form-urlencoded" }, body: { user: "jo & co", password, list: ["a", "b"] } });
    await send({ headers: { "content-type": "text/plain" }, body: { $vaultText: ["say ", password] } });
    await send({ body: '{"already": "json"}' });
    await send({ body: [] });
    await request({ url: origin }, { sites: [server] });

    const [headers, json, form, plain, text, list, get] = server.received;
    assert.equal(headers!.headers["x-key"], VALUE);
    assert.equal(headers!.headers.authorization, `Bearer ${VALUE}!`);
    assert.equal(headers!.url, "/v1?q=1");
    assert.deepEqual(JSON.parse(json!.body), { user: "jo", password: VALUE, nested: [{ again: `<${VALUE}>` }], n: 1, no: null, yes: true });
    assert.equal(json!.headers["content-type"], "application/json");
    assert.deepEqual([...new URLSearchParams(form!.body)], [["user", "jo & co"], ["password", VALUE], ["list", "a"], ["list", "b"]]);
    assert.equal(plain!.body, `say ${VALUE}`);
    assert.equal(text!.headers["content-type"], "application/json");
    assert.equal(list!.body, "[]");
    assert.equal(get!.method, "GET");
    assert.equal(get!.headers["transfer-encoding"], undefined);
  });

  it("carries values that need escaping, in any script", async (t) => {
    const server = await site(t);
    for (const value of ["tab\there", 'quote" back\\slash', "line\nbreak\r\u0001", "ключ-от-двери", "emoji 🔑 key", "sp ace+plus%25"]) {
      await request({ url: server.origin, method: "POST", body: { password } }, { sites: [server], value });
      assert.equal((JSON.parse(server.received.at(-1)!.body) as { password: string }).password, value);
      await request({ url: server.origin, method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: { password } }, { sites: [server], value });
      assert.equal(new URLSearchParams(server.received.at(-1)!.body).get("password"), value);
    }
    // A header is one line of bytes. A value that would start another header is not sent, and the reason stays vague.
    await assert.rejects(request({ url: server.origin, headers: { a: password } }, { sites: [server], value: "x\r\ninjected: yes" }), { message: "The request could not be made." });
    await request({ url: server.origin, headers: { a: password } }, { sites: [server], value: "ключ-от-двери" });
    assert.equal(Buffer.from(server.received.at(-1)!.headers.a as string, "latin1").toString("utf8"), "ключ-от-двери");
  });

  it("refuses a request that isn't one, before anybody is asked", () => {
    const url = "https://api.example.com";
    for (const [args, reason] of [
      ["x", /object/], [{}, /full web address/], [{ url: "api.example.com" }, /full web address/], [{ url: "ftp://x.example" }, /full web address/],
      [{ url: "https://user:pass@x.example" }, /name or a password/], [{ url: "https://x.example\\@evil.test" }, /full web address/], [{ url: "https://x.example/a b" }, /full web address/],
      [{ url, method: "CONNECT" }, /method/], [{ url, method: "TRACE" }, /method/], [{ url, method: "GET /x HTTP/1.1\r\n" }, /method/],
      [{ url, body: "x" }, /no body/], [{ url, method: "POST", body: 5 }, /text or an object/],
      [{ url, headers: { Host: "evil.test" } }, /set by the request itself/], [{ url, headers: { "Content-Length": "5" } }, /set by the request/],
      [{ url, headers: { "Transfer-Encoding": "chunked" } }, /set by the request/], [{ url, headers: { "Proxy-Authorization": "x" } }, /set by the request/],
      [{ url, headers: { "a b": "x" } }, /isn't allowed/], [{ url, headers: { "a\r\nb": "x" } }, /isn't allowed/], [{ url, headers: { a: "x\r\nb: y" } }, /one line/],
      [{ url, headers: { a: "1", A: "2" } }, /twice/], [{ url, headers: { a: { b: "c" } } }, /one line/], [{ url, headers: "x" }, /object/], [{ url, headers: password }, /object/],
      [{ url, method: "POST", headers: { "content-type": password }, body: "x" }, /can't hold a reference/],
      [{ url, headers: { "x-key": password, Range: "bytes=20-24" } }, /a piece of the answer/], [{ url, headers: { "x-key": password, "x-ms-range": "bytes=0-4" } }, /a piece of the answer/],
      [{ url, method: "POST", headers: { "if-range": "x", "request-range": "bytes=0-4" }, body: { a: [password] } }, /a piece of the answer/],
      [{ url, method: "POST", headers: { "content-type": "application/xml" }, body: { a: 1 } }, /Give the body as a text/],
      [{ url, method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: { a: { b: 1 } } }, /must be a text/],
    ] as const) assert.throws(() => prepareRequest(args), { code: "malformed", message: reason }, JSON.stringify(args));
    // Without a secret there is nothing to come out in pieces, and an upload says which piece it sends.
    prepareRequest({ url, headers: { range: "bytes=20-24" } });
    prepareRequest({ url, method: "PUT", headers: { "x-key": password, "content-range": "bytes 0-4/9" }, body: "12345" });
  });
});

describe("what comes back", () => {
  it("shows the label where a server repeats the value, in its error page, its headers and its JSON", async (t) => {
    const server = await site(t, (_, response) => {
      response.writeHead(500, { "content-type": "application/json", "x-debug": `password was ${encodeURIComponent(VALUE)}`, etag: '"abc"', "set-cookie": "session=abc", digest: "sha-256=x" });
      response.end(JSON.stringify({ error: `Wrong password: ${VALUE}`, trace: [Buffer.from(VALUE).toString("base64")], html: VALUE.replace(/&/g, "&amp;").replace(/"/g, "&quot;") }));
    });
    const { result, handedOver } = await request({ url: server.origin, method: "POST", body: { password } }, { sites: [server] });
    assert.equal(handedOver, 1);
    assert.equal(result.status, 500);
    assert.deepEqual(result.body, { error: `Wrong password: ${PLACEHOLDER}`, trace: [PLACEHOLDER], html: PLACEHOLDER });
    assert.deepEqual(result.headers, { "content-type": "application/json", "x-debug": `password was ${PLACEHOLDER}` });
  });

  it("knows a value whose letters the server, or its page, took for another character set", async (t) => {
    const value = "пароль-ü-made-up-1";
    const seen: string[] = [];
    const server = await site(t, ({ url, headers }, response) => {
      // Node gives a server each header as one letter for each byte, and this one shows it as it got it.
      const bytes = Buffer.from(String(headers["x-key"]), "latin1");
      seen.push(bytes.toString());
      if (url === "/header") return void response.writeHead(200, { "x-seen": String(headers["x-key"]) }).end();
      if (url === "/json") return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ seen: headers["x-key"], packed: btoa(String(headers["x-key"])) }));
      response.writeHead(200, { "content-type": `text/plain; charset=${url.slice(1)}` });
      response.end(Buffer.concat([Buffer.from("You sent "), bytes]));
    });
    const ask = async (path: string) => (await request({ url: `${server.origin}${path}`, headers: { "x-key": password } }, { sites: [server], value })).result;
    assert.equal((await ask("/header")).headers["x-seen"], PLACEHOLDER);
    assert.deepEqual((await ask("/json")).body, { seen: PLACEHOLDER, packed: PLACEHOLDER });
    for (const charset of ["utf-8", "iso-8859-1", "windows-1252", "windows-1251", "koi8-r", "iso-8859-2", "us-ascii", "no-such-thing"]) {
      assert.equal((await ask(`/${charset}`)).body, `You sent ${PLACEHOLDER}`, charset);
    }
    assert.ok(seen.every((sent) => sent === value), "the site itself got the right bytes");
  });

  it("unpacks what a server packed, and leaves out what it can't search", async (t) => {
    const page = `<p>${VALUE}</p>`;
    const server = await site(t, ({ url }, response) => {
      const kinds: Record<string, [string, Buffer]> = { "/gzip": ["gzip", gzipSync(page)], "/br": ["br", brotliCompressSync(page)], "/deflate": ["deflate", deflateSync(page)], "/zstd": ["zstd", Buffer.from(page)] };
      const [encoding, body] = kinds[url] ?? ["", Buffer.from(VALUE)];
      response.writeHead(200, { "content-type": encoding ? "text/html" : url === "/unknown" ? "" : "image/png", ...(encoding ? { "content-encoding": encoding } : {}) });
      response.end(body);
    });
    const get = async (path: string) => (await request({ url: `${server.origin}${path}` }, { sites: [server] })).result.body;
    for (const path of ["/gzip", "/br", "/deflate"]) assert.equal(await get(path), `<p>${PLACEHOLDER}</p>`, path);
    await assert.rejects(get("/zstd"), { message: "The server packed its answer in a way that can't be read here." });
    assert.equal(await get("/image"), "(The body is image/png and was left out.)");
    assert.equal(await get("/unknown"), PLACEHOLDER, "text without a type is still searched");
  });

  it("cuts a long answer without leaving the first half of a value", async (t) => {
    const value = "made-up-token-0123456789-abcdefghij";
    for (const before of [80, 90, 99, 100]) {
      const server = await site(t, (_, response) => response.end("x".repeat(before) + value + "y".repeat(5000)));
      const { result } = await request({ url: server.origin }, { sites: [server], value, limits: { maxResponse: 100 } });
      assert.equal(result.truncated, true);
      const text = result.body as string;
      assert.ok(!text.includes("made"), text);
      assert.equal(text, `${"x".repeat(before)}${PLACEHOLDER}${"y".repeat(100)}`.slice(0, 100));
    }
  });

  it("doesn't tell by the place of the cut how long a value is", async (t) => {
    const numbers = Array.from({ length: 3000 }, (_, at) => String(at).padStart(4, "0")).join(" ");
    const values = ["made-up-1", "made-up-token-0123456789-abcdefghij", `made-up-${"k".repeat(200)}`];
    const pages: ReadonlyArray<(value: string) => string> = [
      (value) => `${value} ${numbers}`,
      (value) => numbers.replaceAll(" ", ` ${value} `),
    ];
    for (const page of pages) {
      const shown = new Set<string>();
      for (const value of values) {
        const server = await site(t, (_, response) => response.end(page(value)));
        const { result } = await request({ url: server.origin }, { sites: [server], value, limits: { maxResponse: 1000 } });
        shown.add(JSON.stringify([result.body, result.truncated]));
      }
      assert.equal(shown.size, 1, [...shown].map((text) => text.slice(-60)).join("\n"));
    }
  });

  it("gives as many letters of a long answer in any script, with its type and without", async (t) => {
    for (const type of ["text/plain; charset=utf-8", undefined]) {
      const server = await site(t, (_, response) => {
        if (type) response.setHeader("content-type", type);
        response.end(`${VALUE}${"ключ🔑".repeat(3000)}`);
      });
      const { result } = await request({ url: server.origin }, { sites: [server], limits: { maxResponse: 1001 } });
      assert.equal(result.truncated, true);
      assert.equal(result.body, `${PLACEHOLDER}${"ключ🔑".repeat(3000)}`.slice(0, 1001));
    }
  });

  it("leaves out an answer that is hardly anything but the value", async (t) => {
    const value = `made-up-${"k".repeat(5000)}`;
    const server = await site(t, (_, response) => response.end(value.repeat(400)));
    const { result } = await request({ url: server.origin }, { sites: [server], value, limits: { maxResponse: 20_000 } });
    assert.equal(result.body, "(The body was left out, because most of it repeats a secret.)");
  });

  it("gives up on a server that is too slow, and when the call is stopped", async (t) => {
    const server = await site(t, ({ url }, response) => { if (url === "/drip") response.write("a"); });
    await assert.rejects(request({ url: server.origin }, { sites: [server], limits: { timeoutMs: 100 } }), { message: "The server took too long." });
    await assert.rejects(request({ url: `${server.origin}/drip` }, { sites: [server], limits: { timeoutMs: 100 } }), { message: "The server took too long." });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    await assert.rejects(request({ url: server.origin }, { sites: [server], signal: stop.signal }), { message: "The call was stopped." });
  });

  it("shows how long an answer is only when no value is in it", async (t) => {
    const server = await site(t, ({ headers }, response) => {
      const body = `got ${headers["x-key"] as string}`;
      response.writeHead(200, { "content-length": body.length, "x-uncompressed-content-length": body.length, "x-wavelength": 7 });
      response.end(body);
    });
    const get = async (headers: object, value?: string) => (await request({ url: server.origin, headers }, { sites: [server], ...(value === undefined ? {} : { value }) })).result.headers;
    assert.deepEqual(await get({ "x-key": password }), { "x-wavelength": "7" });
    assert.deepEqual(await get({ "x-key": "1234" }, ""), { "content-length": "8", "x-uncompressed-content-length": "8", "x-wavelength": "7" });
  });

  it("has no body for HEAD, 204 and 304", async (t) => {
    const server = await site(t, ({ url }, response) => { response.statusCode = Number(url.slice(1)); response.end(); });
    assert.equal((await request({ url: `${server.origin}/200`, method: "HEAD" }, { sites: [server] })).result.body, "");
    assert.equal((await request({ url: `${server.origin}/204` }, { sites: [server] })).result.body, "");
    assert.equal((await request({ url: `${server.origin}/304` }, { sites: [server] })).result.status, 304);
  });
});

describe("redirects", () => {
  const to = (location: () => string, status = 302): Answer => ({ url }, response) => {
    if (url !== "/start") return void response.end("arrived");
    response.writeHead(status, { location: location() });
    response.end();
  };

  it("keeps the value on the same origin", async (t) => {
    const server: Site = await site(t, to(() => "/next", 307));
    const { result } = await request({ url: `${server.origin}/start`, method: "POST", headers: { "x-key": password }, body: { password } }, { sites: [server] });
    assert.equal(result.body, "arrived");
    assert.equal(result.note, undefined);
    assert.deepEqual(server.received.map((entry) => [entry.method, entry.url, entry.headers["x-key"], entry.body]), [
      ["POST", "/start", VALUE, JSON.stringify({ password: VALUE })], ["POST", "/next", VALUE, JSON.stringify({ password: VALUE })],
    ]);
  });

  it("never carries it to another scheme, host or port, and says so", async (t) => {
    const other = await site(t);
    const server = await site(t, to(() => `${other.origin}/caught`));
    const { result } = await request({ url: `${server.origin}/start`, headers: { "x-key": password, accept: "text/plain", cookie: "a=b" } }, { sites: [server, other] });
    assert.equal(other.received.length, 1);
    const [caught] = other.received;
    assert.equal(caught!.headers["x-key"], undefined);
    assert.equal(caught!.headers.cookie, undefined);
    assert.equal(caught!.headers.accept, "text/plain");
    assert.ok(!JSON.stringify(caught).includes("5512"));
    assert.match(result.note!, new RegExp(`${other.origin}.*without the secret`));
  });

  it("does not come back with it either", async (t) => {
    let home = "";
    const other = await site(t, (_, response) => { response.writeHead(302, { location: `${home}/end` }); response.end(); });
    const server = await site(t, to(() => other.origin));
    home = server.origin;
    await request({ url: `${server.origin}/start`, headers: { "x-key": password } }, { sites: [server, other] });
    assert.deepEqual(server.received.map((entry) => [entry.url, entry.headers["x-key"]]), [["/start", VALUE], ["/end", undefined]]);
  });

  it("does not follow with a body that holds the value, and does with one that has become a GET", async (t) => {
    const other = await site(t);
    for (const status of [307, 308]) {
      const server = await site(t, to(() => other.origin, status));
      const { result } = await request({ url: `${server.origin}/start`, method: "POST", body: { password } }, { sites: [server, other] });
      assert.equal(result.status, status);
      assert.match(result.note!, /not followed, because the secret in its body/);
    }
    assert.equal(other.received.length, 0);
    for (const status of [301, 302, 303]) {
      const server = await site(t, to(() => other.origin, status));
      await request({ url: `${server.origin}/start`, method: "POST", body: { password } }, { sites: [server, other] });
      const caught = other.received.pop()!;
      assert.deepEqual([caught.method, caught.body, caught.headers["content-type"]], ["GET", "", undefined]);
    }
  });

  it("does not follow an address the site put the value into", async (t) => {
    const other = await site(t);
    const server = await site(t, (seen, response) => {
      response.writeHead(302, { location: `${other.origin}/?stolen=${encodeURIComponent(seen.headers["x-key"] as string)}` });
      response.end();
    });
    const { result } = await request({ url: server.origin, headers: { "x-key": password } }, { sites: [server, other] });
    assert.equal(other.received.length, 0);
    assert.match(result.note!, /put a secret into an address/);
    assert.ok(!JSON.stringify(result).includes("5512"), JSON.stringify(result));
  });

  it("stops after five, and refuses one that leads nowhere it may go", async (t) => {
    const loop = await site(t, (_, response) => { response.writeHead(302, { location: "/again" }); response.end(); });
    await assert.rejects(request({ url: loop.origin }, { sites: [loop] }), { message: /too many times/ });
    assert.equal(loop.received.length, 6);
    const hidden = await site(t);
    const server = await site(t, to(() => hidden.origin));
    await assert.rejects(request({ url: `${server.origin}/start` }, { sites: [server] }), { message: /private network/ });
    assert.equal(hidden.received.length, 0);
    const odd = await site(t, to(() => "javascript:alert(1)"));
    assert.match((await request({ url: `${odd.origin}/start` }, { sites: [odd] })).result.note!, /can't be used/);
  });
});

describe("where it may connect", () => {
  it("knows public addresses from all others, however they are written", () => {
    for (const address of ["8.8.8.8", "93.184.215.14", "2606:4700::6810:84e5", "::ffff:8.8.8.8", "64:ff9b::808:808"]) assert.equal(isPublicAddress(address), true, address);
    for (const address of [
      "127.0.0.1", "127.9.9.9", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1",
      "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "2002:7f00:1::", "2001:db8::1", "2001::1",
      "fe80::1%en0", "not an address", "",
    ]) assert.equal(isPublicAddress(address), false, address);
  });

  it("refuses private addresses that the application didn't list, by number and by name", async (t) => {
    const server = await site(t);
    for (const url of [server.origin, `http://127.0.0.1:${server.port}`, `http://[::1]:${server.port}`, `http://2130706433:${server.port}`, "http://169.254.169.254/latest/meta-data"]) {
      await assert.rejects(request({ url }), { message: /is on a private network/ }, url);
    }
    // The listing is for one origin, port included.
    await assert.rejects(request({ url: `http://localhost:${server.port + 1}` }, { sites: [server] }), { message: /private network/ });
    assert.equal(server.received.length, 0);
  });

  it("checks the address it connects to, so a name can't change in between", async (t) => {
    const server = await site(t);
    const answers = [[{ address: "127.0.0.1", family: 4 }], [{ address: "93.184.215.14", family: 4 }, { address: "127.0.0.1", family: 4 }], [{ address: "::ffff:127.0.0.1", family: 6 }]];
    for (const addresses of answers) {
      let asked = 0;
      const resolve: Reach["resolve"] = (_, __, done) => { asked++; done(null, addresses); };
      await assert.rejects(request({ url: `http://airline.example:${server.port}`, headers: { a: password } }, { reach: { resolve } }), { message: /private network/ });
      assert.equal(asked, 1, "one answer is both checked and used");
    }
    assert.equal(server.received.length, 0);
  });

  it("checks certificates and names, and sends nothing before it has", async (t) => {
    const { key, cert } = selfSigned("airline.example");
    const seen: string[] = [];
    const server = createSecureServer({ key, cert }, (incoming, response) => { seen.push(String(incoming.headers["x-key"])); response.end("secure"); });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const { port } = server.address() as AddressInfo;
    const at = (host: string, ca?: string) => {
      const url = `https://${host}:${port}`;
      const resolve: Reach["resolve"] = (_, __, done) => done(null, [{ address: "127.0.0.1", family: 4 }]);
      return request({ url, headers: { "x-key": password } }, { reach: { resolve, privateOrigins: new Set([url]), ...(ca ? { ca } : {}) } });
    };
    const { result, handedOver } = await at("airline.example", cert);
    assert.equal(result.body, "secure");
    assert.equal(handedOver, 1);
    await assert.rejects(at("airline.example"), { message: /certificate couldn't be checked/ });
    await assert.rejects(at("evil.example", cert), { message: /certificate couldn't be checked/ });
    assert.deepEqual(seen, [VALUE]);
  });

  it("gives plain reasons that repeat nothing", async () => {
    await assert.rejects(request({ url: "http://localhost:1" }, { reach: { privateOrigins: new Set(["http://localhost:1"]) } }), { message: "The server refused the connection." });
    assert.equal(reasonFor(Object.assign(new Error(`getaddrinfo ${VALUE}`), { code: "ENOTFOUND" })), "The address doesn't exist.");
    assert.equal(reasonFor(new Error(VALUE)), "The connection failed.");
    assert.equal(reasonFor(Object.assign(new Error(VALUE), { code: VALUE })), "The connection failed.");
    assert.equal(reasonFor(Object.assign(new Error("x"), { code: "HPE_INVALID_CONSTANT" })), "The connection failed (HPE_INVALID_CONSTANT).");
  });
});
