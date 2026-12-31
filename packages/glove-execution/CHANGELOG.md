# glove-execution

## 0.6.2

### Patch Changes

- [#261](https://github.com/porkytheblack/glove/pull/261) [`66d778a`](https://github.com/porkytheblack/glove/commit/66d778a94370e8d44f4d54aabf9e0c02b9f188b4) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A browser with `hideWhile` goes on with the page that is there now when the one before was closed a moment ago. Until Chrome had said that a page was gone, `observe`, `evaluate`, `navigate` and the others failed with `browser_failed`, such as right after a sign-in tool closed a page that kept showing the password.

## 0.6.1

### Patch Changes

- Updated dependencies [[`c3bc244`](https://github.com/porkytheblack/glove/commit/c3bc2441d9a19327193577585470969640518290)]:
  - glove-core@4.14.0
  - glove-js@0.6.5

## 0.6.0

### Minor Changes

- [#257](https://github.com/porkytheblack/glove/pull/257) [`61440a2`](https://github.com/porkytheblack/glove/commit/61440a2dfad99665eb696f98791fc851c6d8370a) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `hideWhile` on `cdpBrowser` and `kuiperBrowser`: a CSS selector. While something on the page matches it, the model gets no picture, text or script result of that page and can't act on it, and is told to look again soon. A result that was on its way when the match appeared is dropped too. Use it when a program of yours types something into the page that the model shouldn't see: mark the field first, and take the mark away when nothing of it is left.

### Patch Changes

- Updated dependencies [[`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174), [`43066e9`](https://github.com/porkytheblack/glove/commit/43066e915af92f2f96b8ed8eb8a51abf21403926), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9)]:
  - glove-core@4.13.0
  - glove-js@0.6.4

## 0.5.0

### Minor Changes

- [#253](https://github.com/porkytheblack/glove/pull/253) [`7c1d047`](https://github.com/porkytheblack/glove/commit/7c1d047e7f863ef3b96f93a22d1e89a02804d116) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `cdpBrowser` (`glove-execution/cdp`) drives any Chrome over the DevTools Protocol, given a `CdpSessionSource`: Kuiper's browser is now one such source, and a host can bring its own, such as a Chrome running on the same machine. `kuiperBrowser` keeps its options.

  The browser guard, here and in `kuiperBrowser`, now sees every HTTP request the browser makes. It used to see only the first URL of what a page asked for: a redirect could go on to a host the guard refuses, and shared workers and service worker scripts were never put to it. It is asked once per request, and `BrowserRequest.from` says which page a navigation leaves (or which URL redirected). Service workers are now really bypassed for the page's requests. If the guard can't be put in place, the browser can't be used: calls fail with `unguarded` and try again. The README lists what Chrome's DevTools can't stop: a worker's WebSocket, speculative prefetches, WebRTC and WebTransport.

### Patch Changes

- Updated dependencies [[`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`78b72a4`](https://github.com/porkytheblack/glove/commit/78b72a4c96c02536d40f728447fb206faa011316), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`82856cb`](https://github.com/porkytheblack/glove/commit/82856cb4d6529f47e3bfd16279daaea0d900e4c4), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`f8b66f9`](https://github.com/porkytheblack/glove/commit/f8b66f9e351124e7a40f2f4c8590f1502e85fdd5), [`d5f9f4d`](https://github.com/porkytheblack/glove/commit/d5f9f4db5e6d76a17e4e78fc6fcfd584dd8ffc2f)]:
  - glove-core@4.12.0
  - glove-js@0.6.3

## 0.4.2

### Patch Changes

- Updated dependencies [[`54d4484`](https://github.com/porkytheblack/glove/commit/54d4484684308500765c6cb437f29c1a6ef24434)]:
  - glove-core@4.11.0
  - glove-js@0.6.2

## 0.4.1

### Patch Changes

- Updated dependencies [[`485efed`](https://github.com/porkytheblack/glove/commit/485efedad7f2126da72bd6b5115cadb0e8a8ae6b), [`98b8e00`](https://github.com/porkytheblack/glove/commit/98b8e00ce658d7ce270380523cf7cdf6ebf07f9a)]:
  - glove-core@4.10.0
  - glove-js@0.6.1

## 0.4.0

### Minor Changes

- [#240](https://github.com/porkytheblack/glove/pull/240) [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Mounters take `include` and `filter`, decided again before each model request. `include` is pointed at a single definition, `filter` at the whole set; with neither, everything is included.

  Tool mounters (`mountDatabase`, `mountImage`, `mountVideo`, `mountClassifier`, `mountMesh`, `mountMcp`, glove-memory's `use*` helpers, `useFacts`, `mountWorkingEnvironment`) apply them to the tools they fold: which are offered. `mountMcp` filters all its servers as one surface, including servers the discovery subagent activates later; `mountMcpToolSet` takes a `group`. glove-memory's `use*` helpers keep `tools` for what is folded at all. glove-react adds `include` on each tool (`defineTool` takes it too) and a `filterTools` option on `useGlove` and `GloveClient`.

  REPL mounts (`mountJs`, `mountPy`, `mountLisp`, and `mountBrowser` / `mountSandbox` on the script surface) apply them to the registered functions: what enters the REPL's scope for that request. Discovery (in the code and the discovery tools) lists only those functions, and calling any other is refused; the eval and discovery tools stay offered. A scoped mount primes progressive discovery (`discovery: "full"` throws). The sessions' `execute` takes the resolved `scope`, and glove-scratchpad's `createFnScope` builds one. With `surface: "tools"`, `mountBrowser` / `mountSandbox` choose which operation tools are offered.

### Patch Changes

- Updated dependencies [[`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810)]:
  - glove-core@4.9.0
  - glove-js@0.6.0

## 0.3.1

### Patch Changes

- Updated dependencies [[`f72b9b4`](https://github.com/porkytheblack/glove/commit/f72b9b4ac749ca4f9098940a2c96c7878d1bdc60)]:
  - glove-core@4.8.0
  - glove-js@0.5.7

## 0.3.0

### Minor Changes

- [#200](https://github.com/porkytheblack/glove/pull/200) [`2faacc0`](https://github.com/porkytheblack/glove/commit/2faacc060fff8e576b90db9c42d2da2c30392720) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A Kuiper backend: `glove-execution/kuiper` mounts Kuiper's browsers and sandboxes through `@kuiper-sh/sdk`.

  - `kuiperBrowser({ browsers: kuiper.browsers, … })` is a `BrowserAdapter` for `mountBrowser`. Each session is a real Chrome, driven over CDP with `playwright-core`. Its operations are `open`, `sessions`, `navigate`, `back`, `observe`, `interact`, `screenshot` and `close`.
    - `observe` returns the accessibility tree or the text. `interact` takes role, label, text, placeholder, title, test-id or CSS targets.
    - `session` is passed to `kuiper.browsers.create()` as it is (profile, timeouts, hibernation, recording). The model never sets it.
  - `guard` sees every request the browser makes while the run is connected, before it leaves: pages, form posts, a page's own fetches and WebSockets, with service workers bypassed. Returning false blocks a request. A blocked page load fails with `blocked`, and requests a click caused come back in that result's `blocked` list.
  - `onHandOff` adds `handOff`. It gives Kuiper's interactive live view to host code, never to the model, for a person's sign-in or CAPTCHA, and keeps the run off that browser afterwards. `allowEvaluate` adds `evaluate`.
  - Sessions belong to the Kuiper project, so they outlive the run. `sessionIds` grants the ones an earlier run kept. `cleanup` releases them (the default), hibernates them, or keeps them; connecting resumes a hibernated session.
  - `kuiperSandbox({ sandboxes: kuiper.sandboxes, sandbox: { image } })` is the same `execute_sandbox` surface as Station's, on Kuiper's sandboxes. A hibernated sandbox resumes before work. `exec` returns when the command ends, with its output. `kuiperSandboxBackend` is the `SandboxBackend` behind it.
  - A gateway refusal is definitive. A create that got no answer counts as an uncertain opening and stops further opens until the host reconciles it.

  `@kuiper-sh/sdk` and `playwright-core` are optional peer dependencies, needed only for this entrypoint.

### Patch Changes

- Updated dependencies [[`dbc7e0f`](https://github.com/porkytheblack/glove/commit/dbc7e0fcb44cd1ee57d389a83c92b00fd6d9be3c), [`d51fc4b`](https://github.com/porkytheblack/glove/commit/d51fc4ba6f775960ee09825b15b5b9ff81e36599), [`5b24bf7`](https://github.com/porkytheblack/glove/commit/5b24bf7b559684fb28c18c231e67014b167842a3)]:
  - glove-core@4.7.0
  - glove-js@0.5.6

## 0.2.4

### Patch Changes

- Updated dependencies [[`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c), [`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c)]:
  - glove-core@4.6.0
  - glove-js@0.5.5

## 0.2.3

### Patch Changes

- Updated dependencies [[`6f04d7e`](https://github.com/porkytheblack/glove/commit/6f04d7e1db19b30676254753c6a2a68c04d427cb)]:
  - glove-core@4.5.0
  - glove-js@0.5.4

## 0.2.2

### Patch Changes

- Updated dependencies [[`d1d9508`](https://github.com/porkytheblack/glove/commit/d1d95086ce5738619e3eddaa66dfbd1abfe4d2e1), [`c6f6cb4`](https://github.com/porkytheblack/glove/commit/c6f6cb4bb1c81357ca16f9fa043890cc0a9ff325)]:
  - glove-core@4.4.0
  - glove-js@0.5.3

## 0.2.1

### Patch Changes

- Updated dependencies [[`109e40d`](https://github.com/porkytheblack/glove/commit/109e40dddafe3bfe1ac2dd113ca325f440613ad8)]:
  - glove-core@4.3.0
  - glove-js@0.5.2

## 0.2.0

### Minor Changes

- [#184](https://github.com/porkytheblack/glove/pull/184) [`0fb8e0b`](https://github.com/porkytheblack/glove/commit/0fb8e0b8725cbf09e283c00438f2b35dc5faab5b) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Add adapter-backed browser scripting and persistent sandbox mounts, with Station 3 as the first backend. These optional capabilities use the existing mount approach without adding browser, sandbox or Station dependencies to glove-core. Foundry adds generic mount cleanup registration and moves agent jobs into a separate managed Station daemon process. Foundry requires Node 22+; the capability mount entrypoint remains portable. The daemon remains local and managed by Foundry; external browser/sandbox workers retain their own lifecycles.

  Add retained browser scopes, a portable UTF-8 sandbox writeText operation, and a general-purpose Foundry Operator example with real browser/server verification and illustrated site documentation.

  Runtime context providers now accept portable native content parts as well as text. Browser mounts use this transient channel without accepting or replacing the agent model; media bytes and URLs are omitted from runtime-context telemetry.

  Add optional application-level stationDaemon configuration. The managed Station can host browser and sandbox provider adapters alongside agent jobs, with one resource factory per daemon, private connection delivery, and startup/shutdown cleanup. Operator now uses this single-instance path.

  Serialize scheduled activation transitions across daemon acknowledgements and asynchronous storage so pause, update and cancellation cannot be overwritten by stale dispatch or completion writes.

### Patch Changes

- Updated dependencies [[`0fb8e0b`](https://github.com/porkytheblack/glove/commit/0fb8e0b8725cbf09e283c00438f2b35dc5faab5b)]:
  - glove-core@4.2.0
  - glove-js@0.5.1
