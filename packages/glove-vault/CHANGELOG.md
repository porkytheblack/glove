# glove-vault

## 0.1.1

### Patch Changes

- Updated dependencies [[`c3bc244`](https://github.com/porkytheblack/glove/commit/c3bc2441d9a19327193577585470969640518290)]:
  - glove-core@4.14.0

## 0.1.0

### Minor Changes

- [#257](https://github.com/porkytheblack/glove/pull/257) [`a06987b`](https://github.com/porkytheblack/glove/commit/a06987bd307f9afc8e076bfcf0f2941c6491d6f9) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `glove-vault` is a new package: your agent can use a password, an API key or a signing key without seeing it. The agent writes a reference such as `{ "$vault": "vlt_…" }` in a tool call, the person says yes to that one use on their own device or in your app, and a separate process puts the value in at the last moment and takes it back out of the result. `mountVault(glove, { access: vault, agent })` gives the agent a list of labels, a way to ask for something to be saved, and HTTP requests that can carry a secret; `vaultTool` and `markTool` let tools of yours take one too, and `sign: true` adds signing. Only the agent's own calls may name a secret: one that a program of the agent makes is refused, because the program may pass on what it read somewhere. Values are sealed to the person's keyholders, so the store holds labels and no readable value, and a person can allow a use once, for a task, or always here. `glove-vault/http` brings the owner's part of it to their devices: `createVaultHandler` answers on your server behind your own sign-in, and `createVaultClient` has the same methods again, events included. A host with many conversations passes a `context` with each call and finds what became of the ones an agent had to wait for in `vault.untold()`, also after a restart. For agents that sign in to websites, the README has a tool that types a password into the page. The protocol is in `docs/vaults.md`, for clients and hosts in other languages.

### Patch Changes

- Updated dependencies [[`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174), [`43066e9`](https://github.com/porkytheblack/glove/commit/43066e915af92f2f96b8ed8eb8a51abf21403926), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9)]:
  - glove-core@4.13.0
