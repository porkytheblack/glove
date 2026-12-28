import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { destinationAllowed, destinationName, observeDestination } from "../src/destinations.js";
import { isKnownSharedSuffix, originOf, siteMatches, siteToSave } from "../src/sites.js";

const refuses = (site: string, reason: RegExp, rules = {}) =>
  assert.throws(() => siteToSave(site, rules), (error: Error & { code?: string }) => error.code === "bad_site" && reason.test(error.message), site);

describe("matching sites", () => {
  it("follows the protocol's examples", () => {
    assert.equal(siteMatches("https://airline.example", "https://airline.example"), true);
    assert.equal(siteMatches("https://airline.example", "https://accounts.airline.example"), true);
    assert.equal(siteMatches("https://airline.example", "https://airline.example.evil.test"), false);
    assert.equal(siteMatches("https://accounts.airline.example", "https://airline.example"), false, "never widened to a parent");
  });

  it("refuses look-alikes, other ports and other schemes", () => {
    const saved = "https://airline.example";
    for (const actual of [
      "http://airline.example", "https://airline.example:8443", "https://evilairline.example", "https://airline.example.", "https://airline-example.test",
      "https://airline.exampl", "https://xn--irline-3ve.example", "https://airline.example@evil.test", "https://evil.test/airline.example", "https://evil.test#airline.example",
      "https://evil.test\\@airline.example", "https:/evil.test", "ftp://airline.example", "file:///airline.example", "", "airline.example", "https://", "null",
    ]) assert.equal(siteMatches(saved, actual), false, actual);
    assert.equal(siteMatches("https://airline.example:8443", "https://airline.example:8443"), true);
    assert.equal(siteMatches("https://airline.example:8443", "https://airline.example"), false);
    // A look-alike letter is another name once the address is read.
    assert.notEqual(originOf("https://аirline.example"), "https://airline.example");
    assert.equal(siteMatches(saved, originOf("https://аirline.example")!), false);
  });

  it("keeps addresses exact, and localhost to testing", () => {
    assert.equal(siteMatches("https://192.0.2.7:8443", "https://192.0.2.7:8443"), true);
    assert.equal(siteMatches("https://192.0.2.7:8443", "https://1.192.0.2.7:8443"), false);
    assert.equal(siteMatches("http://localhost:3000", "http://localhost:3000"), false);
    assert.equal(siteMatches("http://localhost:3000", "http://localhost:3000", { testing: true }), true);
    assert.equal(siteMatches("http://localhost:3000", "http://localhost:3001", { testing: true }), false);
    assert.equal(siteMatches("http://localhost:3000", "http://evil.localhost:3000", { testing: true }), false);
    assert.equal(siteMatches("https://localhost:3000", "http://localhost:3000", { testing: true }), false);
  });

  it("matches nothing under a shared ending, even when one was stored somehow", () => {
    assert.equal(siteMatches("https://co.uk", "https://evil.co.uk"), false);
    assert.equal(siteMatches("https://github.io", "https://evil.github.io"), false);
    assert.equal(siteMatches("https://com", "https://evil.com"), false);
  });
});

describe("saving a site", () => {
  it("stores the origin of what was typed", () => {
    assert.equal(siteToSave("https://Airline.Example/login?x=1#top"), "https://airline.example");
    assert.equal(siteToSave("https://airline.example:443"), "https://airline.example");
    assert.equal(siteToSave("https://airline.example:8443/"), "https://airline.example:8443");
    assert.equal(siteToSave("https://bücher.example"), "https://xn--bcher-kva.example");
  });

  it("refuses what would cover more than it says", () => {
    refuses("http://airline.example", /https/);
    refuses("airline.example", /address/);
    refuses("https://user:pass@airline.example", /name or a password/);
    refuses("https://airline.example@evil.test", /name or a password/);
    refuses("https://intranet", /full name/);
    refuses("https://com", /full name/);
    refuses("https://airline.example.", /full name/);
    refuses("https://*.airline.example", /full name|address/);
    refuses("https://-airline.example", /full name/);
    refuses(" https://airline.example", /address/);
    refuses("https://air\nline.example", /address/);
    refuses("javascript:alert(1)", /https/);
    refuses("http://localhost:3000", /testing/);
    refuses("https://localhost", /testing/);
    assert.equal(siteToSave("http://localhost:3000", { testing: true }), "http://localhost:3000");
    refuses("http://airline.example", /https/, { testing: true });
  });

  it("refuses shared endings: the protocol's example, country rules and hosting services", () => {
    for (const host of ["co.uk", "com.au", "co.ke", "org.uk", "ac.jp", "gob.mx", "github.io", "vercel.app", "pages.dev", "s3.eu-west-1.amazonaws.com", "s3.amazonaws.com", "x.elb.amazonaws.com"]) {
      refuses(`https://${host}`, /Anybody can have a site/);
    }
    for (const host of ["airline.co.uk", "me.github.io", "dynamodb.eu-west-1.amazonaws.com", "web.de", "id.me", "go.com", "airline.example"]) {
      assert.equal(siteToSave(`https://${host}`), `https://${host}`);
    }
  });

  it("takes the word of an application that has the whole list", () => {
    const isSharedSuffix = (host: string) => host === "city.kawasaki.jp";
    refuses("https://city.kawasaki.jp", /Anybody/, { isSharedSuffix });
    assert.equal(siteToSave("https://go.it", { isSharedSuffix }), "https://go.it");
    // Without it this one is not known. The README says that the built-in list is not complete.
    assert.equal(isKnownSharedSuffix("city.kawasaki.jp"), false);
  });

  it("takes a bare address only with a port of its own, however it is spelled", () => {
    refuses("https://192.0.2.7", /port/);
    refuses("https://3221225991", /port/);
    refuses("https://[2001:db8::1]", /port/);
    refuses("https://192.0.2.7:443", /port/);
    assert.equal(siteToSave("https://192.0.2.7:8443"), "https://192.0.2.7:8443");
    assert.equal(siteToSave("https://0xC0.0.2.7:8443"), "https://192.0.2.7:8443");
    assert.equal(siteToSave("https://[2001:db8::1]:8443"), "https://[2001:db8::1]:8443");
  });
});

describe("destinations", () => {
  const secret = (destination: string) => ({ version: "0.1", kinds: ["secret"], destination }) as const;
  const key = (destination: string) => ({ version: "0.1", kinds: ["key"], destination }) as const;

  it("comes from the call that will be made", async () => {
    assert.deepEqual(observeDestination({ tool: "glove_http_request", args: { url: "https://API.example.com/v1?x=1" } }, secret("url")), { kind: "http", origin: "https://api.example.com" });
    assert.deepEqual(observeDestination({ tool: "call", args: { to: { url: "https://api.example.com:8443" } } }, secret("to.url")), { kind: "http", origin: "https://api.example.com:8443" });
    assert.deepEqual(observeDestination({ tool: "send_sms", args: {} }, secret("tool")), { kind: "tool", tool: "send_sms" });
    assert.deepEqual(observeDestination({ tool: "issue", server: "https://mcp.example", args: {} }, secret("tool")), { kind: "tool", tool: "issue", server: "https://mcp.example" });
    const sign = observeDestination({ tool: "sign", args: { data: "héllo" } }, key("data"));
    assert.deepEqual(sign, { kind: "sign", tool: "sign", data: Buffer.from("héllo").toString("base64url") });
    assert.match(await destinationName(sign), /^sign:sign:[A-Za-z0-9_-]{43}$/);
    for (const args of [{}, { url: 5 }, { url: "/v1" }, { url: { $vault: "vlt_1" } }, { url: "data:,x" }]) {
      assert.throws(() => observeDestination({ tool: "t", args }, secret("url")), { code: "malformed" }, JSON.stringify(args));
    }
    assert.throws(() => observeDestination({ tool: "t", args: { data: "x".repeat(70_000) } }, key("data")), /too long/);
  });

  it("names a tool with its server, so a grant for one server is no grant for another", async () => {
    assert.equal(await destinationName({ kind: "tool", tool: "issue" }), "tool:issue");
    assert.equal(await destinationName({ kind: "tool", tool: "issue", server: "https://a.example" }), "tool:issue@https://a.example");
    assert.equal(await destinationName({ kind: "http", origin: "https://a.example" }), "https://a.example");
  });

  it("checks an address against sites and a tool against names, and never one against the other", () => {
    const binds = { origins: ["https://airline.example"], tools: ["send_sms", "glove_http_request"] };
    assert.equal(destinationAllowed(binds, { kind: "http", origin: "https://www.airline.example" }), true);
    assert.equal(destinationAllowed(binds, { kind: "http", origin: "https://evil.test" }), false, "a tool that takes any address is no place of its own");
    assert.equal(destinationAllowed(binds, { kind: "tool", tool: "send_sms" }), true);
    assert.equal(destinationAllowed(binds, { kind: "tool", tool: "send_mail" }), false);
    assert.equal(destinationAllowed(binds, { kind: "sign", tool: "send_sms", data: "" }), true);
    assert.equal(destinationAllowed({ origins: [], tools: [] }, { kind: "tool", tool: "send_sms" }), false);
  });

  it("wants both the page and the frame to match, for a browser that is still to come", () => {
    const binds = { origins: ["https://airline.example"], tools: [] };
    const page = (page_origin: string, frame_origin: string) => destinationAllowed(binds, { kind: "browser", page_origin, frame_origin });
    assert.equal(page("https://airline.example", "https://login.airline.example"), true);
    assert.equal(page("https://evil.test", "https://airline.example"), false, "inside a frame on somebody else's page");
    assert.equal(page("https://airline.example", "https://evil.test"), false);
  });
});
