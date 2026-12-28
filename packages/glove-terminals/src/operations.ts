// What a tap does. Pure functions, so it means the same in a client that
// runs a full screen itself and in the host, whose result stands.

import type { Data, DataFields, TerminalLayer, TerminalOperation } from "./document";
import { fillData, fillValue, fillWrite, same, type Scope } from "./path";

/** The part of a full screen that changes as people use it. */
export interface Screen {
  readonly state: DataFields;
  readonly stack: ReadonlyArray<string>;
}

/** What a list of operations comes to. Everything in it happens, or none of it does. */
export interface Effects extends Screen {
  readonly events: ReadonlyArray<{ readonly event: string; readonly payload?: Data }>;
  readonly writes: ReadonlyArray<{ readonly cache: string; readonly write: ReadonlyArray<DataFields> }>;
  readonly decides: boolean;
}

/** Close a layer and any above it. Without one, close the top one. */
export function closeLayer(stack: ReadonlyArray<string>, layer?: string): ReadonlyArray<string> {
  const from = layer === undefined ? stack.length - 1 : stack.lastIndexOf(layer);
  return from < 0 ? stack : stack.slice(0, from);
}

/** Open a layer on top, or go back to it when it is open. */
export function openLayer(stack: ReadonlyArray<string>, layer: string): ReadonlyArray<string> {
  const open = stack.lastIndexOf(layer);
  return open < 0 ? [...stack, layer] : stack.slice(0, open + 1);
}

/** The layers open at first. */
export function firstStack(layers: ReadonlyArray<TerminalLayer>, given: ReadonlyArray<string> | undefined): ReadonlyArray<string> {
  if (given) return given;
  const [first] = layers;
  return first && ["rail", "sheet"].includes(first.kind ?? "sheet") ? [first.id] : [];
}

/**
 * Run operations in order, each seeing what the ones before it did. `live`
 * gives the names that stand for something with the state as it is then, and
 * `extra` those of this tap: `$item`, `$inputs`, `$event`.
 */
export function runOperations(
  operations: ReadonlyArray<TerminalOperation>,
  screen: Screen,
  live: (state: DataFields) => Scope,
  extra: Scope = {},
): Effects {
  let { state, stack } = screen;
  let decides = false;
  const events: Array<Effects["events"][number]> = [];
  const writes: Array<Effects["writes"][number]> = [];
  for (const operation of operations) {
    const scope = { ...live(state), ...extra };
    const value = (given: Data) => typeof given === "string" ? fillValue(given, scope) ?? null : fillData(given, scope) ?? null;
    switch (operation.op) {
      case "set":
        state = { ...state, [operation.key]: value(operation.value) };
        break;
      case "toggle":
        state = { ...state, [operation.key]: toggled(state[operation.key], operation.value === undefined ? undefined : value(operation.value)) };
        break;
      case "push":
        stack = openLayer(stack, operation.layer);
        break;
      case "pop":
        stack = closeLayer(stack, operation.layer);
        break;
      case "emit": {
        const payload = operation.payload === undefined ? undefined : fillData(operation.payload, scope);
        events.push({ event: operation.event, ...(payload === undefined ? {} : { payload }) });
        break;
      }
      case "write":
        writes.push({ cache: operation.cache, write: fillWrite(operation.write, scope) });
        break;
      case "decide":
        decides = true;
        break;
    }
  }
  return { state, stack, events, writes, decides };
}

function toggled(current: Data, value: Data | undefined): Data {
  if (value === undefined) return !current || current === "false";
  const list = Array.isArray(current) ? current : [];
  return list.some((entry) => same(entry, value)) ? list.filter((entry) => !same(entry, value)) : [...list, value];
}
