import { PassthroughRefusedError, type PassthroughCommand } from "./simlock-internal.js";

export const PASSTHROUGH_TOOLS = ["simctl", "x86sim"] as const;

const PHONE_FLAG = "--phone";

// These change devices, runtimes or the host, which Simlock must own, or open host windows and servers.
const REFUSED_VERBS = new Set([
  "account",
  "aot",
  "build",
  "check",
  "clone",
  "ctl",
  "dev",
  "device",
  "erase",
  "gpu",
  "limits",
  "mcp",
  "open",
  "pair",
  "pair_activate",
  "pair_set",
  "pool",
  "runtime",
  "saved",
  "serve",
  "unpair",
  "update",
]);

export function x86simPassthrough(
  tool: string,
  binary: string,
  name: string | undefined,
  args: readonly string[],
): PassthroughCommand {
  if (name === undefined) {
    throw new PassthroughRefusedError(tool, `Pass --lease: \`simlock ${tool}\` acts on a leased x86sim device`);
  }
  if (args.includes(PHONE_FLAG)) {
    throw new PassthroughRefusedError(tool, `Refusing ${PHONE_FLAG}: Simlock picks the leased device`);
  }
  const verb = args.find((argument) => !argument.startsWith("-"));
  if (verb === undefined) {
    throw new PassthroughRefusedError(tool, "Name an x86sim command, such as snapshot or tap");
  }
  if (REFUSED_VERBS.has(verb)) {
    throw new PassthroughRefusedError(
      tool,
      `Refusing \`${verb}\`: it changes devices or the host behind Simlock. Use \`simlock release\` for a fresh device.`,
    );
  }
  return { args: [PHONE_FLAG, name, ...args], command: binary, env: {} };
}
