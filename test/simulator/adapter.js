"use strict";
const assert = require("node:assert/strict");
const { describe, it } = require("mocha");
const { createAdapter, addDevice } = require("../lib/adapter.js");
const Device = require("../../lib/Device.js");

describe("adapter with the standalone simulator", function () {
    this.timeout(20000);
    for (const profile of ["wfrac-v1", "https-v2"]) {
        it(`recovers a ${profile} unit absent at startup on a scheduled poll without restarting (#39)`, async () => {
            const { Simulator } = require("../../tools/wfrac-simulator/simulator.js");
            const late = new Simulator({ profile, devicePort: 0, controlPort: 0 });
            const healthy = new Simulator({
                profile: "wfrac-v1",
                mac: "020000000002",
                devicePort: 0,
                controlPort: 0,
            });
            const { adapter } = createAdapter(
                undefined,
                require("axios").create({ proxy: false }),
                require("node:timers/promises").setTimeout,
                require("axios-retry").default,
            );
            adapter.config.devices = [
                { name: "Late unit", ip: "late-unit", enabled: true },
                { name: "Healthy unit", ip: "healthy-unit", enabled: true },
            ];
            adapter.buildDeviceUrl = (connection, command) => {
                const simulator = connection.airconAddress === "late-unit" ? late : healthy;
                return `${connection.useHttps ? "https" : "http"}://127.0.0.1:${simulator.devicePort}/beaver/command/${command}`;
            };
            const nextPoll = async () => {
                const callback = adapter.timers.shift();
                assert.ok(callback, "polling must remain scheduled after failed registration");
                await callback();
            };
            try {
                await late.start();
                await healthy.start();
                // Close the real TCP listener before onReady creates and initializes devices.
                await late.control({ availability: "refused" });
                const update = adapter.update.bind(adapter);
                let initialUpdate = Promise.resolve();
                adapter.update = () => (initialUpdate = update());
                await adapter.onReady();
                await initialUpdate;
                adapter.update = update;

                assert.equal(adapter.devices.length, 2, "unreachable configured units must not be discarded");
                const [lateDevice, healthyDevice] = adapter.devices;
                assert.equal(lateDevice.status, Device.STATUS.DISCONNECTED);
                assert.equal(lateDevice.online, false);
                assert.equal(lateDevice.statesCreated, false);
                assert.equal(late.requests.length, 0);
                assert.equal(healthyDevice.status, Device.STATUS.READY);
                assert.equal(adapter.states["info.connection"].value, false);
                assert.ok(adapter.messages.error.some(message => message.includes("Unable to detect local API mode")));

                // Another failed scheduled poll must still leave the unit eligible for initialization.
                await nextPoll();
                assert.equal(lateDevice.status, Device.STATUS.DISCONNECTED);
                assert.equal(healthyDevice.status, Device.STATUS.READY);

                await late.control({ availability: "online" });
                await nextPoll();
                assert.equal(adapter.devices[0], lateDevice, "recover the original device without restarting");
                assert.equal(lateDevice.status, Device.STATUS.READY);
                assert.equal(lateDevice.airconId, late.mac);
                assert.equal(lateDevice.registeredApiVer, late.profile.writeApi);
                assert.equal(adapter.states[`${late.mac}.online`].value, true);
                assert.equal(adapter.states[`${late.mac}.unreachable`].value, false);
                assert.equal(adapter.states["info.connection"].value, true);

                await adapter.setStateVal(`mhi-wfrac.0.${late.mac}.power`, { val: true });
                assert.equal(late.state.power, true, "the recovered unit must accept control commands");
                const polls = late.requests.filter(entry => entry.request.command === "getAirconStat").length;
                await nextPoll();
                assert.equal(
                    late.requests.filter(entry => entry.request.command === "getAirconStat").length,
                    polls + 1,
                );
                assert.equal(late.requests.filter(entry => entry.request.command === "updateAccountInfo").length, 1);
                assert.equal(adapter.timers.length, 1);
            } finally {
                await adapter.onUnload(() => {});
                await late.stop();
                await healthy.stop();
            }
        });
    }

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
