#!/usr/bin/env node
import { readFileSync } from "node:fs";

const VERSION_FLAG = "--version";
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

if (process.argv.includes(VERSION_FLAG)) {
  console.log(version);
} else {
  console.error("This is the x86sim stand-in for the agent-device daemon. Simlock starts it.");
  process.exitCode = 2;
}
