# Local WF-RAC simulator

A development-only HTTP/HTTPS device simulator. Run several firmware profiles alongside
ioBroker, change their firmware while the adapter is running, and reproduce outages.
It is self-contained and uses only Node.js built-ins. Node.js 22 or newer is required.
Nothing under `tools/` is included in the published adapter package.

## Run with the devcontainer

From the **host**, in the repository root:

```sh
docker compose -p iobrokermhi-wfrac_devcontainer -f .devcontainer/docker-compose.yml --profile simulator up -d --build wfrac-legacy wfrac-v2 wfrac-zt
```

The project name above matches this repository's current devcontainer. This uses its existing Compose network. In the adapter configuration,
add these hostnames in the IP/address column (without a scheme or port):

| Address in ioBroker | Initial firmware | Dashboard on the host |
| --- | --- | --- |
| `wfrac-legacy` | WF-RAC 010/131, HTTP, V1 | <http://localhost:8181> |
| `wfrac-v2` | WF-RAC-HTTPS 033/222, HTTPS, V2 | <http://localhost:8182> |
| `wfrac-zt` | WCBN4612L 054/999, model 3, HTTPS, V2 | <http://localhost:8183> |

Each unit listens on device port **51443** inside the Compose network. The device
ports are not published to the host; the adapter inside the devcontainer can reach
them directly. Dashboard ports are bound to host loopback only. Inside the devcontainer,
the corresponding control URLs are `http://wfrac-legacy:8080`, etc. If you use a custom
Compose project name for the devcontainer, use the same `-p NAME` when starting these
services so they join the same network.

The simulator is optional: ordinary devcontainer startup does not start it.
To stop just these services, preserving ioBroker:

```sh
docker compose -p iobrokermhi-wfrac_devcontainer -f .devcontainer/docker-compose.yml --profile simulator stop wfrac-legacy wfrac-v2 wfrac-zt
```

After changing simulator sources, rerun the `up -d --build` command.

## Run directly with Node.js

```sh
npm run simulator
```

Default device: HTTPS on `127.0.0.1:51443`, profile `https-v1`.
Dashboard: <http://127.0.0.1:8080>. Configure the adapter with `127.0.0.1` if it runs
in the same network namespace. A host process and an ioBroker container have different
loopback interfaces; use the Compose setup for the devcontainer.

Optional environment variables:

| Variable | Default |
| --- | --- |
| `SIM_PROFILE` | `https-v1` |
| `SIM_MAC` | `020000000001` (12 hex characters, no separators) |
| `SIM_HOST` | `127.0.0.1` |
| `SIM_DEVICE_PORT` | `51443` |
| `SIM_CONTROL_PORT` | `8080` |

For example, `SIM_PROFILE=wfrac-v1 SIM_CONTROL_PORT=8181 npm run simulator`.
Every concurrent unit needs its own device IP/container or a different device port;
the adapter itself always uses 51443.

## Profiles and protocol behavior

| Profile | Branch | Wireless / MCU | Model | Writes | Transport |
| --- | --- | --- | --- | --- | --- |
| `wfrac-v1` | WF-RAC | 010 / 131 | 0 | V1 | HTTP |
| `wfrac-v2` | WF-RAC | 010 / 142 | 0 | V2 | HTTP |
| `https-v1` | WF-RAC-HTTPS | 025 / 200 | 1 | V1 | HTTPS |
| `https-v2` | WF-RAC-HTTPS | 033 / 222 | 1 | V2 | HTTPS |
| `zt-v1` | WCBN4612L | 039 / 999 | 3 | V1 | HTTPS |
| `zt-v2` | WCBN4612L | 054 / 999 | 3 | V2 | HTTPS |

Profiles explicitly declare expected write API versions; the simulator does not call
the adapter's version detector. Older profiles are representative test configurations,
not a claim that every listed combination was captured from hardware.

Supported POST endpoints under `/beaver/command/`:

- `getDeviceInfo`: identity; works without account registration.
- `getAirconStat`: firmware, account count, and a valid base64 status frame.
- `updateAccountInfo`, `deleteAccountInfo`: four-slot V1 table; V2 uses the unit MAC.
- `setAirconStat`: requires registration, applies command flags, and returns updated status.

V2 writes require `apiVer: "2.0"`, the MAC as operator/account ID, and `opemode: 0`
for `setAirconStat`. Read requests still work with V1 envelopes. An incorrect V1
registration on V2 receives result 20. Old-format status writes on `https-v2` receive
result 2. Response envelopes retain `apiVer: "1.0"`.

The frame implementation is independent of the adapter coder and verifies both CRCs.
Power, mode, target temperature, fan speed, and vertical/horizontal swing are modeled.
Sensor temperatures and energy use fixed baseline telemetry; there is no thermal model.

Protocol basis: [blues-sechseck's WF-RAC module reference](https://github.com/blues-sechseck/Mitsubishi-WF-RAC-Integration/blob/main/docs/wf-rac-module-reference.md),
especially account management V2. Thanks to its author for documenting the protocol.

## Controls and repeatable scenarios

The dashboard controls power/settings, firmware profile, availability, account clearing,
and one-shot result injection. It shows the last 200 requests, including their envelope
and returned result. The control server remains available when the device is offline.
Firmware changes preserve the MAC, settings, and accounts and clear the write lock.
Use same-branch profile pairs to reproduce an actual firmware upgrade. Restarting the
process/container resets the simulator; there is no persistent storage.

Control endpoints on dashboard port 8080:

- `GET /api/status`: current settings, profiles, accounts, and request log.
- `POST /api/control`: change the fields below.
- `POST /api/scenario`: schedule `{ "steps": [...] }` relative to the request time.
- `DELETE /api/scenario`: cancel pending scenario steps.

```sh
curl -X POST http://localhost:8181/api/control \
  -H 'Content-Type: application/json' \
  -d '{"availability":"refused"}'

curl -X POST http://localhost:8181/api/control \
  -H 'Content-Type: application/json' \
  -d '{"profile":"wfrac-v2","availability":"online"}'
```

Availability modes: `online`, `refused` (listener closed, active sockets destroyed),
and `timeout` (accept requests but never answer until the client times out).
Other controls: `state`, `nextResult` (nonnegative integer, once on the next device
request; `null` cancels), `clearAccounts`, `clearLog`, and `lockSeconds`.
Example state: `{ "state": { "power": true, "targetTemperature": 22.5 } }`.

The dashboard accepts this scenario directly, or POST it wrapped in `{ "steps": ... }`:

```json
[
    { "afterMs": 0, "control": { "profile": "https-v1", "availability": "online" } },
    { "afterMs": 20000, "control": { "availability": "refused" } },
    { "afterMs": 40000, "control": { "profile": "https-v2", "availability": "online" } }
]
```

Run against `wfrac-v2` to reproduce a 025/200 → 033/222 upgrade. The adapter should
publish `online: false` / `unreachable: true` during the outage, then detect new
firmware, register with V2, and resume control. The request log makes the sequence
reviewable. Allow for the configured polling interval and Axios retry delays.

## Tests and limits

```sh
npm run test:simulator
npm run check
npm run lint
```

The simulator tests also run as part of `npm run test:js`. They use real ephemeral
HTTP/HTTPS ports, verify frames with the real adapter coder, and test registration,
upgrades, timeout/refusal recovery, bad requests, CRC rejection, and scenarios.

This is a protocol simulator, not an exact firmware emulator. No mDNS, MQTT/cloud,
Wi-Fi provisioning, physical OTA, network rate limiting, or legacy TLS quirks are modeled.
The V1 write lock lasts 60 seconds; V2 uses the reported one-second window as a
simulation choice (cross-client V2 locking is not established by the reference).
`lockSeconds: 0` disables the timed window for manual tests. Table-full refusal uses
result 2 as a simulator convention. Not all model-specific command capabilities are
implemented. Unknown commands are refused.

The HTTPS certificate and key in `certs/` are public **test fixtures**, never suitable
for a real device or production server. The control API has no authentication; keep
it on loopback or the private development network.
