import { describe, expect, it } from "vitest";

import { simhidLines } from "./simhid-input.js";

const SCREEN = { height: 2622, width: 1206 };

describe("simhidLines", () => {
  it("maps touch phases to simhid touch commands", () => {
    expect(simhidLines({ kind: "touch", type: "begin", x: 0.25, y: 0.5 }, SCREEN)).toEqual([
      "touch down 0.25 0.5",
    ]);
    expect(simhidLines({ kind: "touch", type: "move", x: 0.3, y: 0.5 }, SCREEN)).toEqual([
      "touch move 0.3 0.5",
    ]);
    expect(simhidLines({ kind: "touch", type: "end", x: 0.3, y: 0.5 }, SCREEN)).toEqual([
      "touch up 0.3 0.5",
    ]);
  });

  it("presses and releases the home and lock buttons", () => {
    expect(simhidLines({ button: "home", kind: "button" }, SCREEN)).toEqual([
      "button home down",
      "button home up",
    ]);
    expect(simhidLines({ button: "lock", kind: "button" }, SCREEN)).toEqual([
      "button lock down",
      "button lock up",
    ]);
  });

  it("opens the app switcher and ignores back", () => {
    expect(simhidLines({ button: "app_switcher", kind: "button" }, SCREEN)).toEqual(["appswitcher"]);
    expect(simhidLines({ button: "back", kind: "button" }, SCREEN)).toEqual([]);
  });

  it("sends keyboard usages", () => {
    expect(simhidLines({ kind: "key", type: "down", usage: 4 }, SCREEN)).toEqual(["key down 4"]);
  });

  it("turns scroll fractions into pixels at the pointer", () => {
    expect(simhidLines({ dx: 0, dy: 0.1, kind: "scroll", x: 0.5, y: 0.4 }, SCREEN)).toEqual([
      "wheel px 0 262 0.5 0.4 1206 2622",
    ]);
  });

  it("names orientations as x86sim does", () => {
    expect(simhidLines({ kind: "orientation", orientation: "landscape_left" }, SCREEN)).toEqual([
      "orientation landscapeLeft",
    ]);
  });
});
