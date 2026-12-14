import { describe, expect, it } from "vitest";

import { x86simPassthrough } from "./passthrough.js";

const BINARY = "/opt/x86sim";

describe("x86simPassthrough", () => {
  it("runs agent commands on the leased device", () => {
    expect(x86simPassthrough("simctl", BINARY, "slk-1", ["tap", "@e3"])).toEqual({
      args: ["--phone", "slk-1", "tap", "@e3"],
      command: BINARY,
      env: {},
    });
  });

  it("refuses commands without a lease", () => {
    expect(() => x86simPassthrough("simctl", BINARY, undefined, ["snapshot"])).toThrow(/--lease/);
  });

  it("refuses another device", () => {
    expect(() =>
      x86simPassthrough("simctl", BINARY, "slk-1", ["--phone", "other", "snapshot"]),
    ).toThrow(/--phone/);
  });

  it.each(["device", "erase", "pool", "runtime", "serve", "aot"])("refuses %s", (verb) => {
    expect(() => x86simPassthrough("simctl", BINARY, "slk-1", [verb, "x"])).toThrow(/Refusing/);
  });

  it("refuses an empty command", () => {
    expect(() => x86simPassthrough("simctl", BINARY, "slk-1", [])).toThrow(/Name an x86sim command/);
  });
});
