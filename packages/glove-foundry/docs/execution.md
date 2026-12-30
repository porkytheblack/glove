# Execution: processes or one process, browsers and sandboxes

Foundry's control process owns agent definitions, instances, conversations, applications, policy and inspection. `execution.mode` decides where runs execute:

| `execution.mode` | Where a run executes | Choose it when |
| --- | --- | --- |
| `"process-per-run"` (default) | A new process for each run, started by a managed daemon | Runs compute for long, load code that leaks or crashes, or must not see each other |
| `"single-process"` | In Foundry's own process, on a few threads that runs share | Runs mostly wait for models and tools, there are many of them, or memory is tight |

Everything else is the same in both: conversations take one run at a time, and approvals, steering, schedules, delegation, cancellation, timeouts, retries, logs and the event stream work alike. Definitions don't change, and neither does the API.

## A process for each run

By default agent jobs execute through Station 3 in a **separate managed daemon process**. Foundry does not run them in its control process.

```text
Foundry control process
  definitions / instances / conversations / approvals / observability
            │ private process transport
            ▼
Managed Station daemon
  ├─ execution queue / schedules → agent job subprocesses
  └─ optional resource adapters ← scoped mounts in agent jobs
       ├─ browser provider (for example Steel)
       └─ sandbox provider (for example Docker)
```

An application can host resources on this same Station or connect its mounts to external workers. Hosting resources is optional.

Node 22+ is required by Station 3 (22.13+ for SQLite memory). Existing `glove foundry dev` and `start` commands start the managed execution daemon automatically. Its API uses ephemeral host credentials, and generated signal entrypoints live in a private temporary directory. Keys and backend configuration do not enter agent manifests. The independent Station dashboard is not embedded in Foundry; Foundry retains its inspector.

The daemon owns job processes, queue access and recurring schedule execution. Foundry receives lifecycle/log events across the process boundary and retains its existing run IDs, cancellation, approvals, callbacks, sleep and schedule semantics. Agent identity is passed explicitly when loading definitions, so discovery of several agents does not race on environment variables.

## Everything in one process

```ts
// foundry.config.ts
import { defineConfig } from "glove-foundry/config";

export default defineConfig({
  execution: {
    mode: "single-process",
    // threads: 3,               // the most threads runs share; default: cores - 1
    // maxConcurrent: 100,       // runs at once; default 100 in this mode
    // ownProcess: ["coder"],    // agents whose runs still get a process each
  },
});
```

`glove foundry start` is then a single process: the API, the inspector, schedules and runs. A run starts in milliseconds instead of about a second, and costs what it holds rather than a Node process of its own.

A run mostly waits, for its model and its tools, and while it waits its thread is free for others. That is how one thread serves hundreds of runs, as a web server serves hundreds of requests. What holds a thread is code that computes without awaiting anything: a long loop, `JSON.parse` of something huge, `execSync`. Other runs on the same thread stand still for that long. The server does not, because runs have threads of their own.

**Threads and cores.** Foundry starts one thread and adds another when every thread has 16 runs or is busy for more than 70% of the time, up to `threads`. Each uses a core of its own. A thread that nobody needed for a minute ends. With `threads: 0` runs share Foundry's own thread. That takes the least memory, and suits a small machine and agents that never compute for long: whatever holds up a run holds up the API too, and nothing can stop it by force. A loop that never ends there takes a restart of the process. What a run left behind, such as a timer, goes on after `runtime.stop()`, and still can't end the process or print into its output.

**What a run keeps to itself.** Each run on a shared thread has its own output (`console.log` still lands in that run's log), its own `STATION_SIGNAL_RUN_ID`, and its own cancellation. An error that nobody catches, such as one thrown in a timer, fails the run that caused it and no other. `process.exit()` in a run ends that run.

**Runs that don't stop.** A cancelled or timed-out run is asked to stop first, through its abort signal. One that ignores it for 5 seconds is given up. JavaScript can't be stopped from outside while it shares a thread, so its thread takes no more runs and ends when the others on it are done. A run that keeps its thread from doing anything at all is ended together with that thread. The other runs on it fail with a message that says so, and are tried again when `maxAttempts` allows it.

**What to know before you switch:**

- Modules load once in each thread, not once in each run. What an agent's module keeps in a variable stays there for later runs, of other agent instances too. Keep state on `ctx` or in a store. A cache of connections is what this is good for. What a run puts in `process.env` stays there for later runs on that thread too. Runs of [factories](factories.md#environment) find what their own factory was given there, and nothing of Foundry's or of another one's.
- Runs are not walled off from each other or from Foundry. A tool that runs code you don't trust belongs in a sandbox in either mode. Name an agent in `ownProcess` to give its runs a process each.
- `process.chdir()` does not work on a thread, and `process.on("SIGTERM")` hears nothing there. Relative paths given to `path.resolve` are the project's, but `fs` resolves them against the folder that Foundry was started in. `glove foundry start` starts in the project. If you call `FoundryRuntime.discover` yourself, start there too or use absolute paths.
- `process.pid` is the same for every run. Use the run's id where you need something of its own.
- A thread that runs out of JavaScript heap ends, and the runs on it fail; Foundry and the other threads go on. With `threads: 0`, or when a native module crashes or the machine itself runs out of memory, everything ends. Under `"process-per-run"` it is one run each time. Give the process enough memory for `maxConcurrent` runs, and let whatever starts it start it again. With a `runQueue`, the runs that waited go on then.

The vault keeps its executor and its keys in separate processes in both modes. An application with a `daemon` works in both: in one process, Station serves its resources from there.

## Lifecycle and current boundary

By default this implementation manages a local daemon per Foundry runtime. Stopping Foundry gracefully stops its daemon and agent jobs; losing the parent connection also shuts down the managed daemon. `stop()` gives runs in progress about 5 seconds to finish, then waits until what finished runs left to record is stored. A data adapter that has not answered after 5 more seconds no longer holds it up, and a `runtime.stop.write-timeout` event says so. It does **not** yet attach agent jobs to an independently administered remote daemon or leave jobs running after the Foundry control process exits. Approvals and core callbacks still use private shared local files. Do not treat this as distributed control-plane failover.

The execution queue is in memory unless the application gives it a `runQueue`: a function that opens a queue adapter of Station's, such as `() => new SqliteAdapter({ dbPath })` from `station-adapter-sqlite`. Only the daemon opens it, or the runtime itself in single-process mode, and one runtime has it to itself. With a queue that lasts, waiting runs go on after a restart under their own ids and in order, and a run that was at work has failed, or is tried again under the same id when `execution.maxAttempts` allows it: look at its status before you send the work again. Runs that waited for an event or a schedule occurrence are cancelled then, because the data adapter's journal delivers those again. Ended runs are deleted after 30 days. Persist instances, conversations, activations and workspace state through the application adapters. Foundry reconstructs persisted activations on startup; it does not restore an interrupted live agent process. Browser/sandbox workers configured through adapters have independent persistence and ownership. Scope cleanup does not shut down those external daemons.

Station 3 owns its idle polling backoff; Foundry's legacy `idlePollIntervalMs` option is retained for source compatibility but is not forwarded by Station's daemon API. `pollIntervalMs`, concurrency, attempts and retry backoff are forwarded.

## One Station for jobs and resources

Configure the managed daemon in `foundry.application.ts`. Resource providers are optional, application-owned adapters; they do not become agent definition fields or core dependencies.

```ts
import { defineApplication } from "glove-foundry";
import { stationDaemon } from "glove-foundry/station";

export default defineApplication({
  name: "Assistant",
  daemon: stationDaemon({
    stationId: "assistant",
    // Optional: omit port to allocate a free loopback port.
    port: 4244,
    resources: async () => ({
      browser: await createBrowserManager(),
      sandbox: await createSandboxAdapter(),
    }),
    onReady: connection => savePrivateConnection(connection),
  }),
});
```

The factory helpers and private connection storage above belong to the application. See [Operator's application](../../../examples/foundry-operator/foundry.application.ts) and [resource factory](../../../examples/foundry-operator/lib/resources.ts) for a complete Steel/Docker implementation.

`glove foundry start` loads the application file inside the managed execution process, invokes the resource factory once, and starts **one** Station with agent jobs and resource endpoints. Agent runs continue using `mountBrowser` and `mountSandbox` with scoped adapters. Configuring providers on the daemon does not automatically grant agents access. Omit `daemon` to retain the jobs-only default, or supply either resource provider independently. Existing mounts can still connect to external workers.

`onReady` receives `{ url, stationId, token }` after Station starts. The callback runs inside the daemon; use private storage or another application-owned channel when the host needs the connection. This is a trusted operator connection: Station 3 requires admin scope for its operator resource API. Keep it out of model context, manifests, observability and client-side code. Provider credentials stay in the resource adapters. The callback should overwrite stale connection state on each startup.

Foundry stops Station and its resource adapters on shutdown, and cleans up on failed startup or a failed `onReady` callback. Resource factories must release partially acquired resources if they throw before returning. Mount cleanup retains its existing independent semantics; retaining a run scope does not promise a browser survives daemon shutdown. Persistent files and profiles depend on the chosen provider adapters.

Programmatic `FoundryRuntime.discover` calls using a daemon adapter must supply `applicationFilePath`; closures are loaded in the child process, or on the threads that runs share, never serialized from the parent. Each Foundry runtime owns its Station instance. A fixed port must be unique per instance; omitting it avoids manual port allocation.

## Kuiper's browsers and sandboxes, without a daemon

On [Kuiper](https://kuiper.sh), `glove-execution/kuiper` mounts Kuiper's browsers (real Chrome) and sandboxes through `@kuiper-sh/sdk`: `kuiperBrowser({ browsers: kuiper.browsers, … })` and `kuiperSandbox({ sandboxes: kuiper.sandboxes, … })`. They need no `stationDaemon`. A Kuiper session or sandbox belongs to the project rather than the process, so each run mounts it in `configure`, and the next run reconnects by the IDs the application kept, usually on the agent instance. The browser adapter takes a `guard` that sees every request the browser makes, and an `onHandOff` that gives a person Kuiper's live view for a sign-in. See the [glove-execution README](../../glove-execution/README.md#kuiper) and the personal-agent example.

## Optional capability mounts

Browser and sandbox support is opt-in through `glove-execution`. Neither `glove-core` nor Foundry depends on that package. Use the same explicit mounting pattern as other Glove extensions, inside Foundry's existing `configure` hook:

```ts
import { defineAgent } from "glove-foundry";
import { mountBrowser } from "glove-execution";
import { stationBrowserClient } from "glove-execution/station";

export default defineAgent({
  model: () => createConfiguredModel(),
  description: "Browser researcher",
  configure(agent, context) {
    const adapter = stationBrowserClient(
      browserConnectionFor(context.agentId),
      { maxSessions: 1, allowEvaluate: true },
    );
    let close = () => adapter.close();
    context.onCleanup(() => close());
    const browser = mountBrowser(agent, { adapter });
    close = () => browser.close();
  },
});
```

The host supplies the model factory and credential-bearing connection resolver. `mountBrowser` attaches tools and a transient context provider that delivers native screenshots after tool results, without wrapping or replacing the agent’s model. Mounting creates a workflow scope; it does not automatically open a browser. Models get `execute_browser`, a persistent, bounded script surface for composing observation, actions, browser evaluation and verification in one model call. `mountSandbox` similarly installs `execute_sandbox`. Existing `repl` selection sees tools mounted during `configure`.

The generic `context.onCleanup` hook registers teardown for any mounted capability. Callbacks run in reverse order on success, failure and cancellation, even if configuration fails. Keep returned mount handles in host code; browser/sandbox handles and fields are not part of Foundry's context or manifest. The portable mount entrypoint has no Node or Station imports; the separate Station adapter entrypoint owns backend integration.

See [glove-execution](../../glove-execution/README.md) for worker connections, resource grants, retained sandbox ownership, scripting, page evaluation, mounting outside Foundry and custom adapters.

## Station 2 consumers

Station retired `station-kit`. Existing room examples now import `defineConfig` from `station-daemon`, start with `stationd`, and use Station 3 dependency ranges. Run the dashboard separately using `station-dashboard@3`, `STATION_DAEMON_URL` and a separate `PORT`. Existing API consumers continue to target the daemon port.
