# Handoff: Simlock driver for x86sim iOS simulators (PoC)

## Goal

iOS simulators that run on Linux through x86sim are leased through Simlock. They show in this T3 Code server's Device panel and work with the `device_*` tools. Work on this machine (the "t3" environment).

1. Write a custom Simlock driver and load it with `SIMLOCK_DRIVERS_MODULE`. Do not fork Simlock.
2. Run a Simlock gateway and a worker.
3. Add the gateway to this T3 server as a Simlock host.
4. Verify these items: device list, open, panel video, panel input, screenshot, and agent-device commands (snapshot, press).

Later the user will run this standalone on `bwees-fedora`, so that Simlock also handles the Android emulators there. Keep the design portable:
- Standalone in Docker or Kubernetes: one container with the gateway and a worker.
- Distributed: many worker pods connect out to one gateway that is on Tailscale.

## Permissions

- You may commit to the user's homelab project on this machine to deploy to the Kubernetes cluster. Use Conventional Commits with single-line messages. Stage only your own changes.
- For this repo (`simlock-x86sim`), ask before each commit.
- You may open a public GitHub repo for the driver only if it is necessary. The user prefers that you do not do this yet. Ask first.
- Do no other commits or pushes.

## Prior art (checked 2026-12-14)

No one has built a Simlock driver for x86sim yet.

- **callstackincubator/simlock issue #2284** (open, no replies or PRs) asks for x86Sim iOS workers.
  - The built-in iOS driver loads only on `darwin`.
  - The `Driver` interface is not in the package exports.
- **wobsoriano/agent-device-x86sim** (MIT) is an agent-device provider plugin with a WebDriver server on port 4723.
  - Start the server with `npx agent-device-x86sim serve`. The plugin reads `X86SIM_WEBDRIVER_ENDPOINT`.
  - Enable it with `agent-device plugins add agent-device-x86sim`. Restart the daemon, then run `agent-device connect x86sim`.
  - It needs agent-device 0.21.35 or later, and it pins x86Sim 0.5.3.
  - It does not support `fill`, `back`, orientation, or the clipboard.
- **callstack/agent-device issue #5478**: an official x86Sim backend does not exist yet.
- **shkumbinhasani/x86sim-t3-bridge** patches the T3 binary. Do not use this approach.
- **x86sim/x86sim** (GPL-3.0):
  - Pool commands: `x86sim pool up N --model ...`, `pool take --ttl`, and `pool release`.
  - Commands similar to simctl: `install`, `launch`, `terminate`, `openurl`, `listapps --json`, and `screenshot`.
  - `x86sim serve` starts a hub on port 7380 with MCP at `/mcp`.
  - It runs in Podman or Docker in nonroot mode (as a normal user, not as container root).
  - It needs x86-64 Linux, glibc 2.39 or later, 8 to 16 GB of RAM, and 45 GB of disk.
  - It downloads the iOS 27.2 runtime (about 8 GB) from Apple.
- **Developing-Gamer/agent-sim** (Apache-2.0) wraps x86sim. Its `serve` command shows the formats below. You can call x86sim directly from the driver instead, because agent-sim needs systemd user units.
  - Video: H.264 Annex-B on a WebSocket at `/{token}/ws`. Each frame has a 25-byte header: u8 flags (bit 0 = keyframe), u64 seq, u64 published_ns, u64 sent_ns. SPS/PPS come in-band on keyframes.
  - Input: JSON messages `{"t":"touch","p":"down|move|up","x":0..1,"y":0..1}`, `button` (home, lock, volup, voldown), `text`, and `keyframe`.
  - Raw input goes to the device's `data/simhid.sock` as text lines, for example `touch down x y edge`.
  - Raw frames come from an mmap ring named `SFBR` under `~/.cache/x86sim/rings`.

## T3 Code facts (from the T3 0.1.16 bundle)

**Settings**
- Settings → Labs: turn on "Simlock device hosts" (`simlockDeviceHostsEnabled`).
- Settings → Devices: add a host with "Simlock pool (alpha)". The fields are `label`, `gatewayUrl` (origin only, no path), `agentToken` (kept in the secret store), `maxLeases` (1 to 20), and `maxLeaseMinutes` (5 to 240).

**Gateway routes that T3 calls**
- `GET /v1/identity`, `GET /v1/catalog`, `GET /v1/status`
- `POST /v1/leases/<id>/renew`, `DELETE /v1/leases/<id>`
- The panel's `/vendor/serve-sim/helper/<id>/stream.avcc` maps to `/v1/leases/<id>/stream`.
- The panel's `helper/ws` maps to `/v1/leases/<id>/input`.

**Agent control**
- The local agent-device runs `connect proxy --daemon-base-url <gw>/v1/agent-device`, then `open --platform ios --device <model>`.
- The lease ID comes from `remote-connections/<session>.json`.

**Panel stream format**
- Each frame is a u32 big-endian length, then 1 tag byte, then the payload.
- Tags: 1 description (avcC), 2 keyframe, 3 delta, 4 seed, 7 end.

**Panel input format**
- A WebSocket with 1 tag byte plus JSON: 3 touch, 4 button, 6 key (HID usage), 11 scroll.
- The server sends `0x83` (admitted) and `0x82` (config). The config must have a width and a height above 0.

## Simlock facts (callstackincubator/simlock 0.11.0, MIT)

**Driver module**
- The worker daemon imports the file in `SIMLOCK_DRIVERS_MODULE` (`src/daemon/driver-discovery.ts:165`, `loadDriversModule` near line 621). This replaces all driver discovery.
- The module must export:
  - `createDrivers(context)`, which returns `Driver[]`.
  - `deviceDataTables`, a `Map` from platform to `DeviceDataTable`. The daemon does not start without it.
  - `prerequisiteChecks`. This is optional.
- Use `e2e/fake-driver/index.ts` and `e2e/fake-driver/fake-driver.ts` as the template.
- The interface is in `src/driver-api/driver.ts`. The I/O contracts are in `src/driver-api/io/{screen,input}`.
- Simlock's screen tags are the same as T3's (`SCREEN_FRAME_TAG`, with a 5-byte header). Simlock also has meta (`0x05`) and alive (`0x06`). `INPUT_TAG` uses the serve-sim tags.

**agent-device in Simlock**
- Simlock runs two agent-device daemons for each worker (`src/agent-device`).
- `Driver.agentDeviceEnvironment?()` can pass environment variables to these daemons.
- **Main risk:** find out whether the agent-device-x86sim plugin loads in the simulator daemon that Simlock starts.

**Gateway and tokens**
- Start the gateway with `simlock --gateway daemon start`. The default address is 127.0.0.1:4700.
- Workers connect out to `/v1/uplink` with a worker token (`simlock --gateway token create --role worker`).
- Make agent tokens with `simlock token create --role agent`.

## Plan

1. Check this machine: CPU architecture, glibc version, RAM, disk, Kubernetes access, the homelab repo location, and whether T3 runs here.
2. Install x86sim (or use `agent-device-x86sim setup`). Boot one phone.
3. Write the driver module in TypeScript, from the fake-driver template:
   - Map `provision`, `makeReady`, `reclaim`, `shutdown`, `destroy`, `listManaged`, and `listCatalog` to x86sim.
   - Implement `screenCapture`: convert Annex-B to Simlock frames.
   - Implement `input`: send input to `simhid`.
   - Stub the methods for physical devices, components, and sources.
4. Start a Simlock gateway and a worker with `SIMLOCK_DRIVERS_MODULE`. Make the tokens. Expose the gateway on Tailscale.
5. Add the Simlock host to this T3 server's settings. Test `device_list`, `device_open`, the panel stream, input, `device_screenshot`, and the agent-device snapshot and press commands.
6. Report the results with evidence (screenshots), the gaps, and the next steps for Kubernetes and `bwees-fedora`.

## Rules for this work

- Use TypeScript and pnpm. Use mise for tool versions and scripts.
- Do not write comments that only describe the code.
- Do not use magic numbers or strings. Use constants.
- Pin the Simlock version, because the driver uses internal types.
