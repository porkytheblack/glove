import type { Message, StoreAdapter } from "glove-core";

/** Foundry's own key on a stored message, beside the state model adapters keep there under theirs. */
const NOTES = "glove-foundry";

/** Whether a message reads like something the person sent: no tool results, nothing Glove marked as its own. */
function readsAsThePersons(message: Message): boolean {
  return (
    message.sender === "user" &&
    !message.framework_context &&
    !message.tool_results?.length &&
    !message.is_compaction &&
    !message.is_compaction_request &&
    !message.is_skill_injection &&
    !message.transient
  );
}

/**
 * Keeps, with the request of a run that nobody sent here directly, what
 * started it: a schedule, a wake, a spawn, a background task, or another
 * sender's words (an agent's task or message, an inbound channel) that a
 * definition's own `run` passes on. Such a request is stored and read like a
 * message from the person, though the agent may have written it itself, so
 * without the note a later turn can take it for something the person asked.
 * `glove-classifier/approvals` reads the note.
 *
 * `request` runs the turn: what is saved until the model first answers is its
 * request. A message that joins the turn later came from someone, and is left
 * as it is. So are the events a run starts with: Glove marks those itself.
 */
export function noteRequests(
  store: StoreAdapter,
  startedBy: string,
): { readonly store: StoreAdapter; readonly request: <T>(turn: () => Promise<T>) => Promise<T> } {
  let saving = false;
  const noted = (message: Message): Message => readsAsThePersons(message)
    ? { ...message, provider_options: { ...message.provider_options, [NOTES]: { startedBy } } }
    : message;
  return {
    store: new Proxy(store, {
      get(target, property, receiver) {
        if (property === "appendMessages") {
          return async (messages: Message[]) => {
            if (saving && messages.some((message) => message.sender === "agent")) saving = false;
            await target.appendMessages(saving ? messages.map(noted) : messages);
          };
        }
        const value = Reflect.get(target, property, receiver) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
    async request(turn) {
      saving = true;
      try {
        return await turn();
      } finally {
        saving = false;
      }
    },
  };
}
