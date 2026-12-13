"use strict";
const assert = require("node:assert/strict");
const http = require("node:http");
const https = require("node:https");
const { describe, it } = require("mocha");
const { Simulator } = require("./simulator.js");
const protocol = require("./protocol.js");
const Coder = require("../../lib/AirconStatCoder.js");
const AirconStat = require("../../lib/AirconStat.js");

function envelope(simulator, command, apiVer = "1.0", contents = {}) {
    return {
        command,
        apiVer,
        deviceId: "simulator-test-client",
        operatorId: apiVer === "2.0" ? simulator.mac : "test-operator",
        timestamp: Math.floor(Date.now() / 1000),
        contents: { airconId: simulator.mac, ...contents },
    };
}

function request(simulator, command, api = "1.0", contents = {}, extra = {}) {
    return new Promise((resolve, reject) => {
        const body = JSON.stringify({ ...envelope(simulator, command, api, contents), ...extra });
        const transport = simulator.profile.transport === "https" ? https : http;
        const req = transport.request(
            {
                hostname: "127.0.0.1",
                port: simulator.devicePort,
                path: `/beaver/command/${command}`,
                method: "POST",
                rejectUnauthorized: false,
                headers: { "Content-Type": "application/json", Connection: "close" },
            },
            res => {
                let response = "";
                res.on("data", chunk => {
                    response += chunk;
                });
                res.on("end", () => {
                    try {
                        resolve(JSON.parse(response));
                    } catch (error) {
                        reject(error);
                    }
                });
            },
        );
        req.on("error", reject);
        req.setTimeout(150, () => req.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
        req.end(body);
    });
}

async function control(simulator, patch) {
    const response = await fetch(`http://127.0.0.1:${simulator.controlPort}/api/control`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
    });
    return { status: response.status, body: await response.json() };
}

async function withSimulator(profile, fn, requestGapMs = 0) {
    const simulator = new Simulator({ profile, devicePort: 0, controlPort: 0, requestGapMs });
    try {
        await simulator.start();
        await fn(simulator);
    } finally {
        await simulator.stop();
    }
}

describe("WF-RAC simulator over real sockets", function () {
    this.timeout(10000);

    it("uses valid independent CRCs and generates status the adapter decodes", async () => {
        assert.equal(protocol.crc16(Buffer.from("123456789")), 0x29b1);
        await withSimulator("https-v1", async simulator => {
            const info = await request(simulator, "getDeviceInfo");
            assert.equal(info.contents.macAddress, simulator.mac);
            const response = await request(simulator, "getAirconStat");
            protocol.parse(response.contents.airconStat);
            const state = new AirconStat();
            new Coder(null).fromBase64(state, response.contents.airconStat);
            assert.equal(state.presetTemp, 24);
            assert.equal(state.modelNoRaw, 1);
            assert.equal(state.operation, false);
            assert.equal(state.operationMode, 0);
        });
    });

    for (const profile of ["wfrac-v1", "wfrac-v2", "https-v1", "https-v2", "zt-v1", "zt-v2"]) {
        it(`enforces registration and applies adapter commands on ${profile}`, async () => {
            await withSimulator(profile, async simulator => {
                const api = simulator.profile.writeApi;
                const state = new AirconStat();
                Object.assign(state, {
                    operation: true,
                    operationMode: 2,
                    presetTemp: 22.5,
                    airFlow: 3,
                    windDirectionUD: 2,
                    windDirectionLR: 4,
                });
                const coder = new Coder(null);
                const frame = coder.toBase64(state);
                assert.equal(
                    (await request(simulator, "setAirconStat", api, { airconStat: frame }, { opemode: 0 })).result,
                    2,
                );
                assert.equal(
                    (
                        await request(simulator, "updateAccountInfo", api, {
                            accountId: api === "2.0" ? simulator.mac : "test-operator",
                            remote: 0,
                            timezone: "Europe/Berlin",
                        })
                    ).result,
                    0,
                );
                const response = await request(
                    simulator,
                    "setAirconStat",
                    api,
                    { airconStat: frame },
                    api === "2.0" ? { opemode: 0 } : {},
                );
                assert.equal(response.result, 0);
                coder.fromBase64(state, response.contents.airconStat);
                assert.equal(state.operation, true);
                assert.equal(state.operationMode, 2);
                assert.equal(state.presetTemp, 22.5);
                assert.equal(state.airFlow, 3);
                assert.equal(state.windDirectionUD, 2);
                assert.equal(state.windDirectionLR, 4);
                assert.equal(state.modelNoRaw, simulator.profile.model);
            });
        });
    }

    it("delays exactly one response and keeps subsequent responses fast", async () => {
        await withSimulator("wfrac-v1", async simulator => {
            assert.equal((await control(simulator, { nextResponseDelayMs: 60 })).status, 200);
            const started = Date.now();
            assert.equal((await request(simulator, "getAirconStat")).result, 0);
            assert.ok(Date.now() - started >= 45);
            assert.equal(simulator.nextResponseDelayMs, 0);
            assert.equal(simulator.requests.at(-1).responseDelayMs, 60);
            assert.equal(simulator.requests.at(-1).delivered, true);
            assert.equal((await request(simulator, "getAirconStat")).result, 0);
            assert.equal(simulator.requests.at(-1).responseDelayMs, 0);
            assert.equal((await control(simulator, { nextResponseDelayMs: -1 })).status, 400);
        });
    });

    it("applies a write even when its delayed confirmation exceeds the client's timeout", async () => {
        await withSimulator("wfrac-v1", async simulator => {
            await request(simulator, "updateAccountInfo", "1.0", {
                accountId: "test-operator",
                remote: 0,
                timezone: "UTC",
            });
            const state = new AirconStat();
            Object.assign(state, {
                operation: true,
                operationMode: 0,
                presetTemp: 24,
                airFlow: 0,
                windDirectionUD: 0,
                windDirectionLR: 0,
            });
            await control(simulator, { nextResponseDelayMs: 500 });
            await assert.rejects(
                request(simulator, "setAirconStat", "1.0", { airconStat: new Coder(null).toBase64(state) }),
                { code: "ETIMEDOUT" },
            );
            assert.equal(simulator.state.power, true);
            assert.equal(simulator.requests.at(-1).responseDelayMs, 500);
            assert.equal(simulator.requests.at(-1).delivered, false);
            assert.equal((await request(simulator, "getAirconStat")).result, 0);
        });
    });

    it("uses one queue across different clients and waits between responses", async () => {
        await withSimulator(
            "wfrac-v1",
            async simulator => {
                await control(simulator, { nextResponseDelayMs: 30 });
                const [first, second] = await Promise.all([
                    request(simulator, "getDeviceInfo", "1.0", {}, { deviceId: "client-a" }),
                    request(simulator, "getDeviceInfo", "1.0", {}, { deviceId: "client-b" }),
                ]);
                assert.equal(first.result, 0);
                assert.equal(second.result, 0);
                assert.equal(simulator.requests.length, 2);
                assert.ok(
                    Date.parse(simulator.requests[1].startedAt) - Date.parse(simulator.requests[0].finishedAt) >= 45,
                );
            },
            50,
        );
    });

    it("upgrades firmware with the same identity and refuses V1 writes while allowing reads", async () => {
        await withSimulator("https-v1", async simulator => {
            await request(simulator, "updateAccountInfo", "1.0", {
                accountId: "test-operator",
                remote: 0,
                timezone: "Europe/Berlin",
            });
            const mac = simulator.mac;
            assert.equal((await control(simulator, { profile: "https-v2" })).status, 200);
            const response = await request(simulator, "getAirconStat");
            assert.equal(response.contents.airconId, mac);
            assert.equal(response.contents.mcu.firmVer, "222");
            assert.equal(
                (await request(simulator, "updateAccountInfo", "1.0", { accountId: "test-operator" })).result,
                20,
            );
            assert.equal(
                (
                    await request(simulator, "updateAccountInfo", "2.0", {
                        accountId: mac,
                        remote: 0,
                        timezone: "Europe/Berlin",
                    })
                ).result,
                0,
            );
            assert.ok(simulator.accounts.has("test-operator"));
            assert.ok(simulator.accounts.has(mac));
        });
    });

    it("keeps controls available during refusal and timeout outages", async () => {
        await withSimulator("wfrac-v1", async simulator => {
            await control(simulator, { availability: "refused" });
            await assert.rejects(request(simulator, "getDeviceInfo"), { code: "ECONNREFUSED" });
            await control(simulator, { availability: "timeout" });
            await assert.rejects(request(simulator, "getDeviceInfo"), { code: "ETIMEDOUT" });
            await control(simulator, { availability: "online" });
            assert.equal((await request(simulator, "getDeviceInfo")).result, 0);
        });
    });

    it("injects a rejection once without applying the command and validates controls atomically", async () => {
        await withSimulator("wfrac-v1", async simulator => {
            await control(simulator, { nextResult: 12 });
            assert.equal((await request(simulator, "getAirconStat")).result, 12);
            assert.equal((await request(simulator, "getAirconStat")).result, 0);
            assert.equal(
                (await control(simulator, { profile: "wfrac-v2", state: { targetTemperature: 90 } })).status,
                400,
            );
            assert.equal(simulator.profileName, "wfrac-v1");
            assert.equal((await request(simulator, "getDeviceInfo")).result, 0);
        });
    });

    it("rejects malformed envelopes, wrong identities, bad CRCs, and V2 writes without opemode", async () => {
        await withSimulator("wfrac-v2", async simulator => {
            assert.equal((await request(simulator, "getAirconStat", "1.0", {}, { timestamp: 0 })).result, 2);
            assert.equal((await request(simulator, "getAirconStat", "1.0", { airconId: "wrong" })).result, 2);
            await request(simulator, "updateAccountInfo", "2.0", {
                accountId: simulator.mac,
                remote: 0,
                timezone: "UTC",
            });
            const frame = protocol.encode(protocol.initialState(), 0);
            assert.equal((await request(simulator, "setAirconStat", "2.0", { airconStat: frame })).result, 2);
            const corrupt = Buffer.from(frame, "base64");
            corrupt[4] ^= 1;
            assert.equal(
                (
                    await request(
                        simulator,
                        "setAirconStat",
                        "2.0",
                        { airconStat: corrupt.toString("base64") },
                        { opemode: 0 },
                    )
                ).result,
                2,
            );
        });
    });

    it("retains V1 accounts across outages, deletes accounts, and enforces the write lock", async () => {
        await withSimulator("wfrac-v1", async simulator => {
            await request(simulator, "updateAccountInfo", "1.0", {
                accountId: "test-operator",
                remote: 0,
                timezone: "UTC",
            });
            const frame = protocol.encode(protocol.initialState(), 0);
            assert.equal((await request(simulator, "setAirconStat", "1.0", { airconStat: frame })).result, 0);
            assert.equal(
                (await request(simulator, "setAirconStat", "1.0", { airconStat: frame }, { deviceId: "other-client" }))
                    .result,
                12,
            );
            await control(simulator, { availability: "refused" });
            await control(simulator, { availability: "online" });
            assert.ok(simulator.accounts.has("test-operator"));
            assert.equal(
                (await request(simulator, "deleteAccountInfo", "1.0", { accountId: "test-operator" })).result,
                0,
            );
            assert.equal(simulator.accounts.size, 0);
        });
    });

    it("runs scheduled firmware/outage changes and serves the dashboard", async () => {
        await withSimulator("wfrac-v1", async simulator => {
            const base = `http://127.0.0.1:${simulator.controlPort}`;
            assert.match(await (await fetch(base)).text(), /WF-RAC simulator/);
            const response = await fetch(`${base}/api/scenario`, {
                method: "POST",
                body: JSON.stringify({
                    steps: [
                        { afterMs: 0, control: { availability: "refused" } },
                        { afterMs: 30, control: { profile: "wfrac-v2", availability: "online" } },
                    ],
                }),
            });
            assert.equal(response.status, 200);
            const deadline = Date.now() + 2000;
            while (simulator.profileName !== "wfrac-v2" && Date.now() < deadline) {
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            await simulator.controlQueue;
            assert.equal(simulator.profileName, "wfrac-v2");
            assert.equal((await request(simulator, "getDeviceInfo")).result, 0);
            const snapshot = await (await fetch(`${base}/api/status`)).json();
            assert.ok(snapshot && typeof snapshot === "object" && "requests" in snapshot);
            assert.ok(Array.isArray(snapshot.requests) && snapshot.requests.length > 0);
        });
    });
});
