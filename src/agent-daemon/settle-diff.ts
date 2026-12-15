import { nodeLine, type IssuedNode } from "./snapshot-nodes.js";

const REF_PREFIX = /^@\S+\s/;

export interface DiffLine {
  readonly kind: "added" | "removed";
  readonly text: string;
  readonly ref?: string;
}

export interface SnapshotDiff {
  readonly summary: { readonly additions: number; readonly removals: number; readonly unchanged: number };
  readonly lines: readonly DiffLine[];
  readonly truncated: false;
}

function contentKey(issued: IssuedNode): string {
  return nodeLine(issued.node).replace(REF_PREFIX, "");
}

export function sameScreen(left: readonly IssuedNode[], right: readonly IssuedNode[]): boolean {
  return left.length === right.length && left.every((node, index) => {
    const other = right[index];
    return other !== undefined && contentKey(node) === contentKey(other);
  });
}

/** Compares two interactive trees by what each line says, since refs renumber on every capture. */
export function diffSnapshots(before: readonly IssuedNode[], after: readonly IssuedNode[]): SnapshotDiff {
  const remaining = new Map<string, number>();
  for (const node of after) remaining.set(contentKey(node), (remaining.get(contentKey(node)) ?? 0) + 1);
  const removed: DiffLine[] = [];
  for (const node of before) {
    const key = contentKey(node);
    const count = remaining.get(key) ?? 0;
    if (count > 0) remaining.set(key, count - 1);
    else removed.push({ kind: "removed", text: nodeLine(node.node) });
  }
  const leftovers = new Map<string, number>();
  for (const node of before) leftovers.set(contentKey(node), (leftovers.get(contentKey(node)) ?? 0) + 1);
  const added: DiffLine[] = [];
  for (const node of after) {
    const key = contentKey(node);
    const count = leftovers.get(key) ?? 0;
    if (count > 0) leftovers.set(key, count - 1);
    else added.push({ kind: "added", ref: node.node.ref, text: nodeLine(node.node) });
  }
  return {
    lines: [...removed, ...added],
    summary: { additions: added.length, removals: removed.length, unchanged: after.length - added.length },
    truncated: false,
  };
}
