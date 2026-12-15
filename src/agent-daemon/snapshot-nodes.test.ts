import { describe, expect, it } from "vitest";

import { issueNodes, nodeCenter, nodeLine, refNumber } from "./snapshot-nodes.js";
import { diffSnapshots, sameScreen } from "./settle-diff.js";
import type { X86simSnapshot } from "./x86sim-agent.js";

function snapshot(...labels: readonly string[]): X86simSnapshot {
  return {
    elements: [
      { frame: [0, 0, 40, 20], label: "11:03", layer: "status", ref: "e1", role: "text" },
      ...labels.map((label, index) => ({
        frame: [16, 100 + index * 50, 370, 50] as const,
        label,
        layer: "app",
        ref: `e${index + 40}`,
        role: "button",
      })),
      { frame: [28, 808, 346, 28], label: "Search", layer: "app", ref: "e90", role: "searchfield" },
    ],
    front: ["com.apple.Preferences"],
    screen: [402, 874],
  };
}

describe("issueNodes", () => {
  it("numbers the interactive list densely and keeps the x86sim ref", () => {
    const issued = issueNodes(snapshot("General", "Privacy"), true);
    expect(issued.map(({ node }) => node.ref)).toEqual(["e1", "e2", "e3"]);
    expect(issued.map(({ x86simRef }) => x86simRef)).toEqual(["@e40", "@e41", "@e90"]);
  });

  it("keeps the status bar in a full snapshot", () => {
    expect(issueNodes(snapshot("General"), false)).toHaveLength(3);
  });

  it("prints lines as the agent-device CLI does", () => {
    const lines = issueNodes(snapshot("General"), true).map(({ node }) => nodeLine(node));
    expect(lines).toEqual(['@e1 [button] "General"', '@e2 [search] "Search" [editable]']);
  });

  it("finds the center of a node in points", () => {
    const [first] = issueNodes(snapshot("General"), true);
    expect(first && nodeCenter(first.node)).toEqual({ x: 201, y: 125 });
  });
});

describe("refNumber", () => {
  it.each([
    ["@e3", 3],
    ["e12-s4", 12],
    ["@x3", undefined],
  ])("reads %s", (ref, expected) => {
    expect(refNumber(ref)).toBe(expected);
  });
});

describe("diffSnapshots", () => {
  it("compares lines without their refs", () => {
    const before = issueNodes(snapshot("General", "Privacy"), true);
    const after = issueNodes(snapshot("Privacy", "About"), true);
    const diff = diffSnapshots(before, after);
    expect(diff.summary).toEqual({ additions: 1, removals: 1, unchanged: 2 });
    expect(diff.lines).toEqual([
      { kind: "removed", text: '@e1 [button] "General"' },
      { kind: "added", ref: "e2", text: '@e2 [button] "About"' },
    ]);
  });

  it("treats a renumbered but equal screen as the same", () => {
    expect(sameScreen(issueNodes(snapshot("A"), true), issueNodes(snapshot("A"), true))).toBe(true);
    expect(sameScreen(issueNodes(snapshot("A"), true), issueNodes(snapshot("B"), true))).toBe(false);
  });
});
