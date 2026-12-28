// Connections, to public addresses only unless the application listed the
// origin. The address that is checked is the one that is connected to: names
// are looked up inside the connection, so a name can't change in between.

import { lookup, type LookupAddress, type LookupAllOptions } from "node:dns";
import { BlockList, connect as connectPlain, isIP, type LookupFunction, type Socket } from "node:net";
import { connect as connectSecure, rootCertificates, type TLSSocket } from "node:tls";

/** Something about the address, not about the call. The message is fit for the agent. */
export class NetworkProblem extends Error {}

export interface Reach {
  /** Origins that may have a private, loopback or link-local address. */
  readonly privateOrigins: ReadonlySet<string>;
  /** Certificates to trust besides the ones Node comes with, as PEM. */
  readonly ca?: string;
  /** Who turns names into addresses. The system does, except in tests. */
  readonly resolve?: Resolve;
}

type Resolve = (host: string, options: LookupAllOptions, done: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void;

/** Address ranges of IPv4 that are not somebody's public server (IANA's special-purpose registry). */
const NOT_PUBLIC = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) NOT_PUBLIC.addSubnet(network, prefix, "ipv4");

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) return !NOT_PUBLIC.check(address, "ipv4");
  const groups = ipv6Groups(address);
  if (!groups) return false;
  const tail = `${groups[6]! >> 8}.${groups[6]! & 255}.${groups[7]! >> 8}.${groups[7]! & 255}`;
  const starts = (...head: number[]) => head.every((group, at) => groups[at] === group);
  // An IPv4 address written as IPv6, and one reached through a NAT64 gateway, are as public as the address inside.
  if (starts(0, 0, 0, 0, 0, 0xffff) || starts(0x64, 0xff9b, 0, 0, 0, 0)) return !NOT_PUBLIC.check(tail, "ipv4");
  // Of the rest only 2000::/3 is given out, less the parts for tunnels, documentation and tests.
  if (groups[0]! < 0x2000 || groups[0]! > 0x3fff) return false;
  return !(groups[0] === 0x2001 && (groups[1]! < 0x200 || groups[1] === 0xdb8)) && groups[0] !== 0x2002 && groups[0] !== 0x3fff;
}

function ipv6Groups(address: string): number[] | undefined {
  if (isIP(address) !== 6 || address.includes("%")) return undefined;
  // The URL parser writes every spelling of an address the same way.
  const [head, tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::") as [string, string | undefined];
  const groups = (text: string | undefined) => text ? text.split(":").map((group) => Number.parseInt(group, 16)) : [];
  const [first, last] = [groups(head), groups(tail)];
  return tail === undefined ? first : [...first, ...new Array<number>(8 - first.length - last.length).fill(0), ...last];
}

/** A connected socket to the origin of `url`, with TLS finished for https. Nothing has been sent on it yet. */
export async function openSocket(url: URL, reach: Reach, signal: AbortSignal): Promise<Socket> {
  signal.throwIfAborted();
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const secure = url.protocol === "https:";
  const allowPrivate = reach.privateOrigins.has(url.origin);
  // The lookup below is skipped for a bare address, so it is checked here.
  if (isIP(host) && !allowPrivate && !isPublicAddress(host)) throw privateAddress(url);

  const options = { host, port: Number(url.port || (secure ? 443 : 80)), lookup: checkedLookup(url, allowPrivate, reach.resolve ?? lookup), autoSelectFamily: true };
  const socket: Socket | TLSSocket = secure
    ? connectSecure({
        ...options, ...(isIP(host) ? {} : { servername: host }),
        ALPNProtocols: ["http/1.1"], minVersion: "TLSv1.2", rejectUnauthorized: true,
        ...(reach.ca ? { ca: [...rootCertificates, reach.ca] } : {}),
      })
    : connectPlain(options);
  try {
    await new Promise<void>((resolve, reject) => {
      const stop = () => reject(signal.reason);
      signal.addEventListener("abort", stop, { once: true });
      socket.once(secure ? "secureConnect" : "connect", resolve);
      socket.once("error", reject);
      socket.once("close", () => reject(new NetworkProblem("The server closed the connection.")));
    });
    if (!allowPrivate && !isPublicAddress(socket.remoteAddress ?? "")) throw privateAddress(url);
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

function checkedLookup(url: URL, allowPrivate: boolean, resolve: Resolve): LookupFunction {
  return (host, options, done) => {
    resolve(host, { ...options, all: true }, (error, addresses) => {
      if (error) return done(error, "", 0);
      // One private address among public ones is how a name is made to slip past a check.
      if (!allowPrivate && !addresses.every((entry) => isPublicAddress(entry.address))) return done(privateAddress(url), "", 0);
      if (options.all) return (done as unknown as (error: null, addresses: LookupAddress[]) => void)(null, addresses);
      const [first] = addresses;
      return first ? done(null, first.address, first.family) : done(new NetworkProblem("The address doesn't exist."), "", 0);
    });
  };
}

function privateAddress(url: URL): NetworkProblem {
  return new NetworkProblem(`${url.origin} is on a private network. The application has to list it before secrets can be sent there.`);
}

const REASONS: Readonly<Record<string, string>> = {
  ENOTFOUND: "The address doesn't exist.",
  EAI_AGAIN: "The address couldn't be looked up.",
  ECONNREFUSED: "The server refused the connection.",
  ECONNRESET: "The server closed the connection.",
  EPIPE: "The server closed the connection.",
  ETIMEDOUT: "The server didn't answer.",
  EHOSTUNREACH: "The server can't be reached.",
  ENETUNREACH: "The network can't be reached.",
};

/**
 * A network failure as one plain sentence. Only the error's code is used:
 * its message is written by somebody else and may repeat what was sent.
 */
export function reasonFor(error: unknown): string {
  if (error instanceof NetworkProblem) return error.message;
  const attempts = (error as { errors?: ReadonlyArray<unknown> } | undefined)?.errors;
  if (attempts?.length) return reasonFor(attempts.find((entry) => entry instanceof NetworkProblem) ?? attempts[0]);
  const code = String((error as { code?: unknown } | undefined)?.code ?? "");
  if (Object.hasOwn(REASONS, code)) return REASONS[code]!;
  if (/CERT|^ERR_TLS|^ERR_SSL|SELF_SIGNED|ISSUER|SIGNATURE/.test(code)) return `The server's certificate couldn't be checked (${code}).`;
  return /^[A-Z][A-Z0-9_]{2,60}$/.test(code) ? `The connection failed (${code}).` : "The connection failed.";
}
