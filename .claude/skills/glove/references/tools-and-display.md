# Tools and the display stack

> Read when defining tools (`fold`, `ToolConfig`, `defineTool`), returning `ToolResultData`/`renderData`, adding tool result summaries, or rendering UI from tools with `pushAndForget` / `pushAndWait` and display strategies.
>
> Part of the `glove` skill. Start from [SKILL.md](../SKILL.md) for the mental model and the primitives map.

## Display stack, or terminals and caches

Terminals (`glove-terminals`) and caches (`glove-caches`) are the successors to the display manager. For a new screen, take them unless the left column says otherwise. See [terminals-caches-vault.md](terminals-caches-vault.md).

| Take the display stack when | Take a terminal when |
| --- | --- |
| You write the component, such as a payment form | The agent decides what the screen shows |
| The turn has to wait for the answer | The answer may come after the turn, or after a restart |
| The person has your app open | The person has a link: a chat app, a phone, a browser |
| What it shows only matters now | It shows records that last: keep those in a cache, and open terminals follow them |

Both work in one agent. Permission questions in the middle of a turn go through the display manager, so don't take it out of an app that has gated tools.

## Display Stack Patterns

### pushAndForget — Show results (non-blocking)

```tsx
async do(input, display) {
  const data = await fetchData(input);
  await display.pushAndForget({ input: data }); // Shows UI, tool continues
  return { status: "success", data: "Displayed results", renderData: data };
},
render({ data }) {
  return <Card>{data.title}</Card>;
},
renderResult({ data }) {
  return <Card>{(data as any).title}</Card>;  // Same card from history
},
```

### pushAndWait — Collect user input (blocking)

```tsx
async do(input, display) {
  const confirmed = await display.pushAndWait({ input }); // Pauses until user responds
  return {
    status: "success",
    data: confirmed ? "Confirmed" : "Cancelled",
    renderData: { confirmed },
  };
},
render({ data, resolve }) {
  return (
    <div>
      <p>{data.message}</p>
      <button onClick={() => resolve(true)}>Yes</button>
      <button onClick={() => resolve(false)}>No</button>
    </div>
  );
},
renderResult({ data }) {
  const { confirmed } = data as { confirmed: boolean };
  return <div>{confirmed ? "Confirmed" : "Cancelled"}</div>;
},
```

### Display Strategies

| Strategy | Behavior | Use for |
|----------|----------|---------|
| `"stay"` (default) | Slot always visible | Info cards, results |
| `"hide-on-complete"` | Hidden when slot is resolved | Forms, confirmations, pickers |
| `"hide-on-new"` | Hidden when newer slot from same tool appears | Cart summaries, status panels |

### SlotRenderProps

| Prop | Type | Description |
|------|------|-------------|
| `data` | `T` | Input passed to pushAndWait/pushAndForget |
| `resolve` | `(value: unknown) => void` | Resolves the slot. For pushAndWait, the value returns to `do`. For pushAndForget, use `resolve()` or `removeSlot(id)` to dismiss. |
| `reject` | `(reason?: string) => void` | Rejects the slot. For pushAndWait, this causes the promise to reject. Use for cancellation flows. |

## Tool Definition

### `defineTool` (recommended for tools with UI)

```typescript
import { defineTool } from "glove-react";

const tool = defineTool({
  name: string,
  description: string,
  inputSchema: z.ZodType,              // Zod schema for tool input
  displayPropsSchema?: z.ZodType,      // Zod schema for display props (recommended for tools with UI)
  resolveSchema?: z.ZodType,           // Zod schema for resolve value (omit for pushAndForget-only)
  displayStrategy?: SlotDisplayStrategy,
  requiresPermission?: boolean | ((input: z.infer<I>) => boolean),  // function form gates per-input (e.g. only writes, not reads)
  unAbortable?: boolean,                 // Tool runs to completion even if abort signal fires (e.g. voice barge-in)
  deferred?: boolean,                    // do() runs when the turn ends, not when the model calls it (e.g. end a call)
  do(input, display): Promise<ToolResultData>,  // display is TypedDisplay<D, R>
  render?({ props, resolve, reject }): ReactNode,
  renderResult?({ data, output, status }): ReactNode,
});
```

**Key points:**
- `do()` should return `{ status, data, renderData }` — `data` goes to model, `renderData` stays client-only
- `render()` gets typed `props` (matching displayPropsSchema) and typed `resolve` (matching resolveSchema)
- `renderResult()` receives `renderData` for showing read-only views from history
- `displayPropsSchema` is optional but recommended — tools without display should use raw `ToolConfig`

### `ToolConfig` (for tools without UI or manual control)

```typescript
interface ToolConfig<I = any> {
  name: string;
  description: string;
  inputSchema?: z.ZodType<I>;          // Optional now — tools may use jsonSchema instead
  jsonSchema?: Record<string, unknown>; // Raw JSON Schema alternative (used by MCP-bridged tools)
  do: (input: I, display: ToolDisplay) => Promise<ToolResultData>;
  render?: (props: SlotRenderProps) => ReactNode;
  renderResult?: (props: ToolResultRenderProps) => ReactNode;
  displayStrategy?: SlotDisplayStrategy;
  requiresPermission?: boolean | ((input: I) => boolean);  // function form gates per-input
  unAbortable?: boolean;
  deferred?: boolean;                   // do() runs when the turn ends, not when the model calls it
}
```

**`jsonSchema` vs `inputSchema`:** Pass exactly one. `inputSchema` (Zod) gets local validation before `do()` runs. `jsonSchema` (raw JSON Schema) is forwarded verbatim to the model and the executor skips Zod validation — the source of truth lives elsewhere. Used by `bridgeMcpTool` where the MCP server defines the schema, but you can use it directly when wrapping any external tool catalogue.

### Deferred tools — act after the reply

`deferred: true` (on `fold`, `defineTool`, `ToolConfig`) makes `do` run when the turn ends instead of when the model calls it. Use it for an effect that would cut off or contradict the reply that announces it: end a call, hand off to a person, sign the user out, archive or shut down the agent.

```typescript
agent.fold({
  name: "end_call",
  description: "End the call. Call it, then say goodbye: it runs after your reply.",
  inputSchema: z.object({ reason: z.string() }),
  deferred: true,
  async do({ reason }) {
    await room.disconnect(reason);
    return { status: "success", data: "The call ended." };
  },
});
```

- The model is answered at once with an acknowledgement ("Queued: … runs once this turn ends"), so it finishes its reply. The tool then runs after that reply; what it did is saved to history for the next turn.
- An interrupted or failed turn drops the call (a barge-in during the goodbye cancels `end_call`), and history records that it did not run.
- Works in the text loop, `GloveVoice` (waits for playback), `RealtimeSession` and `RealtimeAgent`. For a text host that must wait for the reply to reach the client, `agent.addDeferredToolGate?.(async (signal) => …)`.
- Not a scheduler: the queue is in memory for one turn (no persistence, no retry). Work at a time, or work that must survive a restart, goes through a normal tool that adds to a scheduler; in Foundry, the built-in `glove_foundry_schedule` / `glove_foundry_sleep`.
- Never write `await sleep(3000)` in a tool to let the goodbye finish, and never parse the reply for a magic phrase after the turn. That is what `deferred` replaces.
- Do not defer a tool whose result the model needs: during the turn it returns only the acknowledgement.

Full rules: [api-reference.md](api-reference.md#deferred-tools).

### `glove.fold` after `build()`

`fold()` is legal at any time on an `IGloveRunnable`, including after `build()`. The discovery subagent's `activate` tool relies on this — it folds in newly bridged MCP tools mid-conversation so they're available on the next turn. Useful for any "register tools dynamically" pattern.

```typescript
const agent = new Glove({...}).build();
// ...later, mid-conversation:
agent.fold({ name: "new_tool", description: "...", inputSchema: z.object({}), async do() { ... } });
```

### `do(input, display, glove, signal?)` — third and fourth arguments

A tool's `do` function receives the running `IGloveRunnable` as a third argument and the active request's `AbortSignal` as an optional fourth. The `glove` argument is how the `discovermcp` subagent's `activate` tool reaches back to fold bridged MCP tools onto the main agent and inherit its model/displayManager. The `signal` argument should be forwarded into long-running internal work (nested agent runs, fetches) so abort propagates; tools that ignore it still get the executor's abortable-promise unwind for free, and tools marked `unAbortable: true` should ignore `signal` entirely. Most tools ignore both.

### Tool call identity — the sixth argument, `call`

`do(input, display, glove, signal, selection, call)`: `call` is `{ uid, id?, name }`. `uid` is the call's id inside Glove: issued by an id source you choose (random `tc_…` by default), unique, never sent to a provider, saved with the call in history. `id` is the provider's id, which some providers repeat across turns and some calls lack. The result carries `call_uid`; the `tool_use`, `tool_use_start`, `tool_use_deferred` and `tool_use_result` events carry the uid; a permission request's input has `toolCallUid`; `requiresPermission(input, call)` gets the same context.

The uid is stable for the life of the call: the same across retries of a throwing `do` (use it as an idempotency key), across a deferred permission's suspend and resume (another process included), and for a deferred tool run at the end of the turn. To tie something stored outside the turn (an approval, a confirmation, a payment) to the call it was made for, store the uid with it and compare in `do`. Do not tie by timestamps.

```typescript
async do(input, _display, _glove, _signal, _selection, call) {
  const confirmation = await confirmations.get(conversationId);
  if (confirmation?.callUid !== call?.uid) return { status: "error", data: null, message: "Not confirmed." };
  return { status: "success", data: await payments.charge(input.amountCents, { idempotencyKey: call?.uid }) };
}
```

**Where the uid comes from.** Glove asks a `ToolCallIdAdapter` (`{ newToolCallUid(call): string | Promise<string> }`) once per call and manages everything else. The source is picked in this order: `toolCallIds` on the Glove config (ids from a run id, a request id, an id service); else the store, when it implements `newToolCallUid(call)` (a database that issues the key); else `defaultToolCallIds` (random, no storage, browser and Node). The resolved source is `agent.toolCallIds`; `RealtimeSession`, `RealtimeAgent` and Foundry ask it too. `glove-react`: `toolCallIds` on `useGlove` / `GloveClient`, or a `newToolCallUid` action on `createRemoteStore`. Foundry: `toolCallIds` on `defineAgent` or `defineApplication` (a factory given `{ definitionId, agentId, conversationId, workspaceId }`). A source that fails fails the request before any tool runs. A store that copies call fields into columns must copy `uid` and `call_uid`.

```typescript
class PostgresStore implements StoreAdapter {
  async newToolCallUid(call) {            // the store issues the id
    const { rows } = await db.query("insert into tool_calls (conversation_id, tool_name) values ($1, $2) returning id", [this.identifier, call.tool_name]);
    return String(rows[0].id);
  }
}
new Glove({ model, store, toolCallIds: { newToolCallUid: (call) => `${runId}:${seq++}` }, ... }); // or name it explicitly
```

Match results to calls with `toolResultAnswers(result, call)` (uid when both have one, provider id for history saved before uids). `glove-react` tools get the same arguments; a timeline tool entry has `uid`.

### Who a call runs for — `call.actor`, access, redact, refusals

Single-player agents never need this. Once an agent acts among other people (a scoped child instance, a mesh peer), the host sets `actor` on the Glove config (one value, or a function asked once per call) and every call's context carries `call.actor`:

```typescript
interface ToolCallActor {
  instanceId: string;                    // the acting instance
  parents?: string[];                    // instances it was sent out from, nearest first
  authority?: ToolCallAuthority;         // who asked: { kind: "person" | "instance" | "report" | "system", id?, outside? }
  thread?: string;                       // the mesh thread the turn answers
  access?: { read: AccessScope; write: AccessScope }; // "none" | "mine" | "all"; write never wider than read
}
new Glove({ ..., actor: (call) => ({ instanceId: "maya.sam", parents: ["maya"], access: grants[call.tool_name] }) });
```

- `access: "read" | "write"` on a tool says what a call does. Glove refuses a call when `read` is `none`, or `write` is `none` on a write tool.
- `mine` comes from `recordOwners` on the Glove config (`new MemoryRecordOwnerStore()`, or any `{ claim(claims, scope?), owners(refs, scope?) }`): every record a successful call lists in `result.records` with `action: "created"` is claimed for the acting instance before `redact` runs, and the first claim wins. Decide with `await recordOwnershipOf(call, [{ app?, id }], stamps?)` (`"mine" | "others" | "undetermined"`) and `canRead` / `canWrite(access, ownership)`. With no actor every record is `mine`; unclaimed records fall back to `stamps` written by `recordStamp(call)`; a failed claim leaves the record `undetermined`, which only `all` reaches. `call.ownership` is the lookup `recordOwnershipOf` uses.
- `redact(result, { input, call })` (may be async) on a tool filters every result before the model sees it (show, redact or omit records that are not the caller's). If it throws, the result is withheld.
- `throw new ToolCallRefused(message)` refuses a call outside a partial grant: not retried, the model gets `message`.
- Every refusal emits `tool_use_refused { uid, name, input, reason, message, actor }`, reason `permission | access | unavailable | tool`.
- A result may list `records: [{ app?, id, action? }]` it touched. `toolCallLedgerSubscriber(ledger)` writes one `ToolCallLedgerEntry` per call to a `ToolCallLedger` (`MemoryToolCallLedger` for development).
- `accessGrant("mine")`, `accessGrant({ read: "all" })` build grants; `narrowAccess(a, b)` takes the narrower dial by dial.

Foundry fills all of this in for child instances and mesh links (`defineApplication({ recordOwners, ledger })`, `FileRecordOwnerStore`), and a host app drives it through the typed client or REST: `client.spawnChild` / `POST /api/agent-instances/:id/children`, `client.setChildAccess` / `PUT /api/agent-instances/:id/child-access`, `client.reports` / `GET /api/agent-instances/:id/reports?status=`, `client.ledger` / `GET /api/ledger` (all also under `/v1`). See the glove-foundry skill.

### ToolResultData

```typescript
interface ToolResultData {
  status: "success" | "error";
  data: unknown;                 // Sent to the AI model
  message?: string;              // Error message (for status: "error")
  renderData?: unknown;          // Client-only — NOT sent to model, used by renderResult
  summary?: string;              // Populated by the Executor from tool.generateSummary; swapped in for data in older context when enableToolResultSummary is on
  generateSummaryArgs?: unknown; // Opaque payload do() returns to drive the tool's generateSummary handler
}
```

**Important:** Model adapters explicitly strip `renderData` before sending to the AI. This makes it safe to store sensitive client-only data (e.g., email addresses, UI state) in `renderData`.

### Tool result summaries (opt-in)

Token-efficiency optimization for tools whose payloads bloat context (file reads, web fetches, large query results). Off by default; opt in with `enableToolResultSummary: true` on `GloveConfig`, and add `generateToolSummary` to each tool you want to compress.

```typescript
const agent = new Glove({
  store,
  model: createAdapter({ provider: "anthropic" }),
  displayManager: new DisplayManager(),
  systemPrompt: "...",
  compaction_config: { compaction_instructions: "Summarize so far." },
  enableToolResultSummary: true,            // turn on the pruner
})
  .fold({
    name: "read_file",
    description: "Read a slice of a file.",
    inputSchema: z.object({ path: z.string(), from: z.number().optional(), to: z.number().optional() }),
    async do(input) {
      const slice = await readSlice(input);
      return {
        status: "success",
        data: slice,
        generateSummaryArgs: { path: input.path, from: input.from, to: input.to, lineCount: slice.split("\n").length },
      };
    },
    async generateToolSummary(args) {
      const { path, from, to, lineCount } = args as any;
      const range = from != null || to != null ? ` lines ${from ?? 1}-${to ?? "EOF"}` : "";
      return `Read ${path}${range} (${lineCount} lines).`;
    },
  })
  .build();
```

How it works:

1. **`do()` returns `generateSummaryArgs`** — whatever the summary handler needs (path + line range, URL, query, row count).
2. **Executor calls `generateToolSummary(args)`** after `do()` resolves and stores the result on `ToolResultData.summary`. Both `data` and `summary` live on the result.
3. **`PromptMachine.summarizeOlderToolResults`** runs before every model call (when `enableToolResultSummary: true`): finds the latest non-tool user message and, for every tool result at or before that index, swaps `data` → `summary`. Tool results from the current turn are untouched.

The store always keeps both `data` and `summary`. Only the messages handed to the model adapter are rewritten — transcript renderers, history snapshots, and analytics still see the full record.

Tools without `generateToolSummary`, or calls that omit `generateSummaryArgs`, leave `summary` unset and the pruner leaves them alone. Partially instrumented tool catalogues work fine.

Composes with compaction: tool summaries delay the point at which the Observer needs to compact, and compaction still fires when the instrumented context grows past `CONTEXT_COMPACTION_LIMIT`.
