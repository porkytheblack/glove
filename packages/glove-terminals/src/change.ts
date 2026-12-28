// Changing a terminal by the parts that differ.

import type { Data, DataFields, TerminalDraft, TerminalProblem } from "./document";
import { isFields } from "./objects";

/** Lists whose entries are matched by id. Any other list is replaced whole. */
const BY_ID: ReadonlySet<string> = new Set(["tabs", "layers", "inputs", "buttons", "options"]);
/** Fields that are one value, even where that value has fields of its own. */
const WHOLE: ReadonlySet<string> = new Set(["when", "value", "initial"]);

/**
 * Merge a change into what is there. Fields merge, `null` takes one away, and
 * an entry with `remove: true` goes. An entry with a new id is added at the
 * end. Neither argument is changed.
 */
export function merge(base: DataFields, change: TerminalDraft): DataFields {
  const merged: DataFields = { ...base };
  for (const [name, value] of Object.entries(change)) {
    if (name === "state") merged.state = { ...base.state as DataFields, ...value as DataFields };
    else if (value === null) delete merged[name];
    else if (BY_ID.has(name) && Array.isArray(value)) merged[name] = mergeEntries(merged[name], value as DataFields[]);
    else if (!WHOLE.has(name) && isFields(value)) merged[name] = merge(isFields(merged[name]) ? merged[name] : {}, value);
    else merged[name] = value;
  }
  return merged;
}

function mergeEntries(base: Data, change: ReadonlyArray<DataFields>): DataFields[] {
  const merged = Array.isArray(base) ? [...base as DataFields[]] : [];
  for (const entry of change) {
    const { remove, ...fields } = entry;
    const index = merged.findIndex((one) => one.id === entry.id);
    if (remove === true) { if (index >= 0) merged.splice(index, 1); }
    else if (index >= 0) merged[index] = merge(merged[index]!, fields);
    else merged.push(merge({}, fields));
  }
  return merged;
}

/**
 * Make a change on a whole description, where a key of `state` can be a path.
 * Gives the new description, or what in the change leads nowhere.
 */
export function applyChange(base: DataFields, change: TerminalDraft): { readonly draft: DataFields } | { readonly problems: ReadonlyArray<TerminalProblem> } {
  const { state: given, ...rest } = change;
  const problems: TerminalProblem[] = [];
  let state = isFields(base.state) ? base.state : {};
  for (const [path, value] of Object.entries(isFields(given) ? given : {})) {
    const changed = setInState(state, path, value);
    if ("problem" in changed) problems.push(changed.problem);
    else state = changed.state;
  }
  if (problems.length) return { problems };
  const draft = merge(base, rest);
  return { draft: given === undefined ? draft : { ...draft, state } };
}

/**
 * Put `path` = `value` into the state, where a path such as
 * `listings.l2.price` changes that one value. Gives the new state, or why
 * the path leads nowhere.
 */
export function setInState(state: DataFields, path: string, value: Data): { readonly state: DataFields } | { readonly problem: TerminalProblem } {
  const [key, ...steps] = path.split(".") as [string, ...string[]];
  if (!steps.length) return { state: { ...state, [key]: value } };
  const changed = Object.hasOwn(state, key) ? setIn(state[key], steps, value) : undefined;
  return changed ? { state: { ...state, [key]: changed.value } } : { problem: { at: `state.${path}`, problem: "This path leads to nothing that is there." } };
}

function setIn(current: Data, [step, ...rest]: string[], value: Data): { value: Data } | undefined {
  if (step === undefined) return { value };
  if (Array.isArray(current)) {
    let index = current.findIndex((entry) => isFields(entry) && entry.id !== undefined && String(entry.id) === step);
    if (index < 0 && /^\d+$/.test(step) && Number(step) < current.length) index = Number(step);
    if (index < 0) return undefined;
    const changed = setIn(current[index], rest, value);
    return changed && { value: current.map((entry, place) => place === index ? changed.value : entry) };
  }
  if (!isFields(current) || step === "__proto__") return undefined;
  // The last step may add a field. The ones before it have to be there.
  if (rest.length && !Object.hasOwn(current, step)) return undefined;
  const changed = setIn(Object.hasOwn(current, step) ? current[step] : undefined, rest, value);
  return changed && { value: { ...current, [step]: changed.value } };
}
