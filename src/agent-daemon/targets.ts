import { AgentDeviceError, ERROR_CODE } from "./agent-device-error.js";
import { isRef } from "./snapshot-nodes.js";

const SELECTOR_TERM = /(\w+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+))/g;
const ALTERNATIVE = "||";
const ID_PREFIX = "id:";
const TEXT_KEYS = new Set(["label", "text", "value", "name"]);
const ID_KEYS = new Set(["id", "identifier"]);
const ROLE_KEY = "role";

export type Target =
  | { readonly kind: "ref"; readonly ref: string }
  | { readonly kind: "point"; readonly x: number; readonly y: number }
  | { readonly kind: "selector"; readonly selector: string };

function isNumber(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== "" && Number.isFinite(Number(value));
}

export function parseTarget(positionals: readonly string[]): { target: Target; rest: readonly string[] } {
  const [first, second, ...others] = positionals;
  if (first === undefined) throw new AgentDeviceError(ERROR_CODE.invalidArgs, "Name a target: @ref, a selector, or x y");
  if (isRef(first)) return { rest: positionals.slice(1), target: { kind: "ref", ref: first.trim() } };
  if (isNumber(first) && isNumber(second)) {
    return { rest: others, target: { kind: "point", x: Number(first), y: Number(second) } };
  }
  return { rest: positionals.slice(1), target: { kind: "selector", selector: first } };
}

/** Turns an agent-device selector into an x86sim target: `id:X`, `ROLE:text`, or the text itself. */
export function x86simSelector(selector: string): string {
  const first = selector.split(ALTERNATIVE)[0]?.trim() ?? selector;
  const terms = new Map<string, string>();
  for (const match of first.matchAll(SELECTOR_TERM)) {
    const [, key, quoted, single, bare] = match;
    if (key !== undefined) terms.set(key.toLowerCase(), (quoted ?? single ?? bare ?? "").replace(/\\(.)/g, "$1"));
  }
  if (terms.size === 0) return first;
  const id = [...ID_KEYS].map((key) => terms.get(key)).find((value) => value !== undefined);
  if (id !== undefined) return `${ID_PREFIX}${id}`;
  const text = [...TEXT_KEYS].map((key) => terms.get(key)).find((value) => value !== undefined);
  const role = terms.get(ROLE_KEY);
  if (text !== undefined) return role === undefined ? text : `${role}:${text}`;
  if (role !== undefined) return `${role}:`;
  return first;
}
