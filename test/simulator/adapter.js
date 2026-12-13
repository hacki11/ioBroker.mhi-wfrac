"use strict";
const assert = require("node:assert/strict");
const { describe, it } = require("mocha");
const { createAdapter, addDevice } = require("../lib/adapter.js");
const Device = require("../../lib/Device.js");

describe("adapter with the standalone simulator", function () {
    this.timeout(20000);
    it("initializes, recovers from an outage, and registers V2 after a runtime upgrade over HTTPS", async () => {
        const { Simulator } = require("../../tools/wfrac-simulator/simulator.js");
        const simulator = new Simulator({ profile: "https-v1", devicePort: 0, controlPort: 0, requestGapMs: 0 });
        const { adapter } = createAdapter(
            undefined,
            require("axios").create({ proxy: false }),
            require("node:timers/promises").setTimeout,
        );
        const device = addDevice(adapter, "127.0.0.1");
        adapter.buildDeviceUrl = (connection, command) =>
            `${connection.useHttps ? "https" : "http"}://127.0.0.1:${simulator.devicePort}/beaver/command/${command}`;
        try {
            await simulator.start();
            await adapter.updateDevice(device);
            assert.equal(device.status, Device.STATUS.READY);
            assert.equal(device.registeredApiVer, "1.0");
            assert.equal(device.firmwareVersion_mcu, "200");
            await simulator.control({ availability: "refused" });
            await adapter.updateDevice(device);
            assert.equal(device.status, Device.STATUS.OFFLINE);
            assert.equal(adapter.states[`${simulator.mac}.unreachable`].value, true);
            await simulator.control({ profile: "https-v2", availability: "online" });
            await adapter.updateDevice(device);
            assert.equal(device.status, Device.STATUS.READY);
            assert.equal(device.registeredApiVer, "2.0");
            assert.equal(device.firmwareVersion_mcu, "222");
            assert.equal(adapter.states[`${simulator.mac}.unreachable`].value, false);
            await adapter.setStateVal(`mhi-wfrac.0.${simulator.mac}.power`, { val: true });
            assert.equal(simulator.state.power, true);
            const registration = simulator.requests.filter(entry => entry.request.command === "updateAccountInfo");
            assert.deepEqual(
                registration.map(entry => entry.request.apiVer),
                ["1.0", "2.0"],
            );
            assert.equal(registration[1].request.operatorId, simulator.mac);
        } finally {
            await simulator.stop();
        }
    });
});

describe("adapter response timeout", function () {
    this.timeout(45000);
    it("retries after the real 20-second timeout and recovers on the next response", async () => {
        const { Simulator } = require("../../tools/wfrac-simulator/simulator.js");
        const simulator = new Simulator({ profile: "wfrac-v1", devicePort: 0, controlPort: 0, requestGapMs: 0 });
        const client = require("axios").create({ proxy: false });
        const { adapter } = createAdapter(
            undefined,
            client,
            require("node:timers/promises").setTimeout,
            require("axios-retry").default,
        );
        const device = addDevice(adapter, "127.0.0.1");
        adapter.buildDeviceUrl = (_connection, command) =>
            `http://127.0.0.1:${simulator.devicePort}/beaver/command/${command}`;
        try {
            await simulator.start();
            await adapter.updateDevice(device);
            assert.equal(device.status, Device.STATUS.READY);
            const baseline = simulator.requests.length;
            await simulator.control({ nextResponseDelayMs: 25000 });
            const started = Date.now();
            await adapter.updateDevice(device);
            assert.ok(Date.now() - started >= 20000, "must exercise the production 20-second timeout");
            const attempts = simulator.requests.slice(baseline);
            assert.equal(attempts.length, 2);
            assert.equal(attempts[0].responseDelayMs, 25000);
            assert.equal(attempts[0].delivered, false);
            assert.equal(attempts[1].responseDelayMs, 0);
            assert.equal(attempts[1].delivered, true);
            assert.equal(device.status, Device.STATUS.READY);
            assert.equal(adapter.states[`${simulator.mac}.online`].value, true);
            assert.equal(adapter.messages.error.length, 0);
            // Every adapter request, including requests in initialization, observes the gap.
            for (let index = 1; index < simulator.requests.length; index++) {
                assert.ok(
                    Date.parse(simulator.requests[index].startedAt) -
                        Date.parse(simulator.requests[index - 1].finishedAt) >=
                        995,
                );
            }
        } finally {
            await simulator.stop();
        }
    });
});
