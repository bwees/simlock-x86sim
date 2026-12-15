import { describe, expect, it } from "vitest";

import { parseTarget, x86simSelector } from "./targets.js";

describe("parseTarget", () => {
  it("reads a ref with a generation pin", () => {
    expect(parseTarget(["@e12-s3", "rest"])).toEqual({ rest: ["rest"], target: { kind: "ref", ref: "@e12-s3" } });
  });

  it("reads a point", () => {
    expect(parseTarget(["100", "200.5"]).target).toEqual({ kind: "point", x: 100, y: 200.5 });
  });

  it("reads a selector and keeps the text after it", () => {
    expect(parseTarget(['label="Email"', "me@example.com"])).toEqual({
      rest: ["me@example.com"],
      target: { kind: "selector", selector: 'label="Email"' },
    });
  });

  it("refuses no target", () => {
    expect(() => parseTarget([])).toThrow(/Name a target/);
  });
});

describe("x86simSelector", () => {
  it.each([
    ['label="Continue"', "Continue"],
    ["id=login-button", "id:login-button"],
    ['role=button label="Save"', "button:Save"],
    ['text="A \\"quoted\\" word"', 'A "quoted" word'],
    ['label="First" || label="Second"', "First"],
    ["Settings", "Settings"],
  ])("maps %s to %s", (selector, expected) => {
    expect(x86simSelector(selector)).toBe(expected);
  });
});
