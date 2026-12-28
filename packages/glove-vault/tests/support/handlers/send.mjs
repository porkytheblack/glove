// A made-up service that takes a token. It does what `mode` says with it.
export default async function send({ token, mode, text = "" }, { signal, agent, uid }) {
  switch (mode) {
    case "repeat": return { said: `You sent ${token}`, list: [token, { [token]: Number(token) || 1 }], text };
    case "encode": return { hex: Buffer.from(token).toString("hex"), base64: Buffer.from(`user:${token}`).toString("base64"), url: encodeURIComponent(token) };
    case "throw": throw new Error(`The service refused ${token} for ${agent.id}`);
    // An error that looks like one of the executor's own.
    case "pretend": throw Object.assign(new Error(`Not a place for ${token}`), { name: "VaultError", code: "wrong_destination" });
    case "hang": return new Promise((_, fail) => signal.addEventListener("abort", () => fail(signal.reason)));
    case "ignore": return new Promise(() => {});
    case "large": return "x".repeat(3 * 1024 * 1024);
    case "pad": return token + "x".repeat(Number(text));
    case "odd": { const loop = {}; loop.self = loop; return loop; }
    case "nothing": return undefined;
    default: return { sent: true, length_known: false, agent, uid };
  }
}
