"use strict";

const assert = require("node:assert/strict");
const { describe, it } = require("mocha");
const proxyquire = require("proxyquire").noCallThru();
const Device = require("./lib/Device.js");

const STATE = "AAern7D/AAAAAAATigAAAAAAAf////+fK4EECRcwnAAAiAIAAwAAAAAAAAOAIJz/gBDo/5QQBgCLOQ==";
const info = { airconId: "unit", macAddress: "unit", apMode: 0 };
const status = { airconStat: STATE, wireless: { firmVer: "025" }, mcu: { firmVer: "200" } };

class TestAdapter {
    constructor() {
        this.config = { interval: 20, devices: [{ enabled: true, ip: "192.0.2.1", name: "AC" }] };
        this.messages = { silly: [], debug: [], info: [], warn: [], error: [] };
        this.log = Object.fromEntries(
            Object.keys(this.messages).map(level => [level, message => this.messages[level].push(message)]),
        );
        this.objects = {};
        this.states = {};
        this.timers = [];
        this.FORBIDDEN_CHARS = /[\s.]/g;
    }
    on() {}
    getStatesOf(callback) {
        callback(null, []);
    }
    async getObjectAsync(id) {
        return this.objects[id] ?? this.objects[id.replace(/^mhi-wfrac\.0\./, "")];
    }
    async setObjectNotExistsAsync(id, object) {
        this.objects[id] ??= object;
    }
    subscribeStates() {}
    async setState(id, value, ack) {
        this.states[id] = { value, ack };
    }
    setTimeout(callback) {
        this.timers.push(callback);
        return this.timers.length;
    }
    clearTimeout() {
        this.timers = [];
    }
}

/**
 * @param {(request: any, url: string, options: any) => Promise<any>} [respond]
 * @param {any} [axiosTransport]
 */
function createAdapter(
    respond = async request => ({ result: 0, contents: request.command === "getDeviceInfo" ? info : status }),
    axiosTransport = undefined,
) {
    const requests = [];
    const create = proxyquire("./main.js", {
        "@iobroker/adapter-core": { Adapter: TestAdapter },
        axios: axiosTransport ?? {
            post: async (url, data, options) => {
                requests.push({ url, data, options });
                return { data: await respond(data, url, options) };
            },
        },
        "axios-retry": { default: () => {} },
    });
    const adapter = create({});
    return { adapter, requests };
}

function addDevice(adapter, address = "192.0.2.1") {
    const device = new Device(adapter.log, "AC", address);
    adapter.devices.push(device);
    return device;
}

function deferred() {
    let resolve = value => {};
    const promise = new Promise(done => {
        resolve = done;
    });
    return { promise, resolve };
}

function count(requests, command) {
    return requests.filter(request => request.data.command === command).length;
}

// Simulates device availability at the HTTP boundary while retaining the real adapter and decoder.
class SimulatedDevice {
    constructor(address = "192.0.2.1", airconId = "unit") {
        this.address = address;
        this.airconId = airconId;
        this.online = false;
        this.ledStat = 1;
    }

    async respond(request) {
        if (!this.online) {
            throw Object.assign(new Error("Device unavailable"), { code: "ECONNREFUSED" });
        }
        switch (request.command) {
            case "getDeviceInfo":
                return { result: 0, contents: { ...info, airconId: this.airconId, macAddress: this.airconId } };
            case "updateAccountInfo":
                assert.equal(request.contents.airconId, this.airconId);
                return { result: 0 };
            case "getAirconStat":
                assert.equal(request.contents.airconId, this.airconId);
                return { result: 0, contents: { ...status, ledStat: this.ledStat } };
            default:
                throw new Error(`Unexpected command: ${request.command}`);
        }
    }
}

function simulatedAdapter(...units) {
    return createAdapter(async (request, url) => {
        const unit = units.find(unit => unit.address === new URL(url).hostname);
        assert.ok(unit, `No simulated device at ${url}`);
        return unit.respond(request);
    });
}

async function startAdapter(adapter) {
    // Capture the initial update: onReady starts it without awaiting its completion.
    const update = adapter.update.bind(adapter);
    let initialUpdate = Promise.resolve();
    adapter.update = () => (initialUpdate = update());
    await adapter.onReady();
    await initialUpdate;
    adapter.update = update;
}

async function nextPoll(adapter) {
    const callback = adapter.timers.shift();
    assert.ok(callback, "The adapter must schedule another poll");
    await callback();
}

describe("simulated device availability", () => {
    it("initializes a device that is absent at startup when it later appears", async () => {
        const unit = new SimulatedDevice();
        const { adapter, requests } = simulatedAdapter(unit);
        adapter.config.devices.push({ enabled: false, ip: "192.0.2.2", name: "disabled" });
        await startAdapter(adapter);
        const device = adapter.devices[0];
        assert.equal(adapter.devices.length, 1);
        assert.equal(device.status, Device.STATUS.DISCONNECTED);
        assert.equal(device.online, false);
        assert.equal(adapter.states["info.connection"].value, false);
        await nextPoll(adapter);
        assert.equal(device.status, Device.STATUS.DISCONNECTED);
        assert.equal(adapter.messages.error.length, 1);

        unit.online = true;
        await nextPoll(adapter);
        assert.equal(adapter.devices[0], device);
        assert.equal(device.status, Device.STATUS.READY);
        assert.equal(device.online, true);
        assert.equal(device.statesCreated, true);
        assert.equal(count(requests, "updateAccountInfo"), 1);
        assert.equal(count(requests, "getAirconStat"), 1);
        assert.equal(adapter.states["unit.online"].value, true);
        assert.equal(adapter.states["unit.unreachable"].value, false);
        assert.equal(adapter.states["unit.targetTemperature"].value, 24);
        assert.equal(adapter.states["info.connection"].value, true);
    });

    it("moves a ready device offline and back to ready when it returns", async () => {
        const unit = new SimulatedDevice();
        unit.online = true;
        const { adapter, requests } = simulatedAdapter(unit);
        await startAdapter(adapter);
        const device = adapter.devices[0];
        assert.equal(device.status, Device.STATUS.READY);
        assert.equal(adapter.states["unit.ledStatus"].value, 1);

        unit.online = false;
        await nextPoll(adapter);
        assert.equal(device.status, Device.STATUS.OFFLINE);
        assert.equal(adapter.states["unit.online"].value, false);
        assert.equal(adapter.states["unit.unreachable"].value, true);
        assert.equal(adapter.states["info.connection"].value, false);
        await nextPoll(adapter);
        assert.equal(device.status, Device.STATUS.OFFLINE);
        assert.equal(adapter.messages.error.length, 1);

        unit.online = true;
        unit.ledStat = 0;
        await nextPoll(adapter);
        assert.equal(device.status, Device.STATUS.READY);
        assert.equal(adapter.states["unit.online"].value, true);
        assert.equal(adapter.states["unit.unreachable"].value, false);
        assert.equal(adapter.states["unit.ledStatus"].value, 0);
        assert.equal(adapter.states["info.connection"].value, true);
        assert.equal(count(requests, "updateAccountInfo"), 1);
        assert.equal(adapter.messages.info.filter(message => message.includes("reachable again")).length, 1);
    });

    it("continues polling a healthy device while another device appears and disappears", async () => {
        const first = new SimulatedDevice();
        const second = new SimulatedDevice("192.0.2.2", "second");
        second.online = true;
        const { adapter, requests } = simulatedAdapter(first, second);
        adapter.config.devices.push({ enabled: true, ip: second.address, name: "Second AC" });
        await startAdapter(adapter);
        assert.equal(adapter.devices[0].status, Device.STATUS.DISCONNECTED);
        assert.equal(adapter.devices[1].status, Device.STATUS.READY);
        assert.equal(adapter.states["second.online"].value, true);
        assert.equal(adapter.states["info.connection"].value, false);

        first.online = true;
        await nextPoll(adapter);
        assert.equal(adapter.states["unit.online"].value, true);
        assert.equal(adapter.states["unit.unreachable"].value, false);
        assert.equal(adapter.states["info.connection"].value, true);

        first.online = false;
        second.ledStat = 0;
        await nextPoll(adapter);
        assert.equal(adapter.devices[0].status, Device.STATUS.OFFLINE);
        assert.equal(adapter.devices[1].status, Device.STATUS.READY);
        assert.equal(adapter.states["second.online"].value, true);
        assert.equal(adapter.states["second.ledStatus"].value, 0);
        assert.equal(adapter.states["info.connection"].value, false);
        const healthyPolls = requests.filter(
            request => request.data.command === "getAirconStat" && new URL(request.url).hostname === second.address,
        );
        assert.equal(healthyPolls.length, 3);
    });

    it("stays disconnected until the first status response arrives", async () => {
        const unit = new SimulatedDevice();
        unit.online = true;
        const statusRequested = deferred();
        const allowStatus = deferred();
        const { adapter, requests } = createAdapter(async request => {
            if (request.command === "getAirconStat") {
                statusRequested.resolve(undefined);
                await allowStatus.promise;
            }
            return unit.respond(request);
        });
        const startup = startAdapter(adapter);
        await statusRequested.promise;
        const device = adapter.devices[0];
        assert.equal(device.status, Device.STATUS.DISCONNECTED);
        assert.equal(device.online, false);
        assert.equal(device.statesCreated, true);
        assert.equal(count(requests, "updateAccountInfo"), 0);
        allowStatus.resolve(undefined);
        await startup;
        assert.equal(device.status, Device.STATUS.READY);
        assert.equal(device.online, true);
        assert.equal(device.statesCreated, true);
        assert.equal(count(requests, "getAirconStat"), 1);
    });
});

describe("device lifecycle", () => {
    for (const apiError of [false, true]) {
        it(`retries initialization after account registration ${apiError ? "is rejected" : "times out"}`, async () => {
            let attempts = 0;
            const { adapter, requests } = createAdapter(async request => {
                if (request.command === "updateAccountInfo" && ++attempts === 1) {
                    if (apiError) return { result: 2 };
                    throw new Error("timeout");
                }
                return { result: 0, contents: request.command === "getDeviceInfo" ? info : status };
            });
            const device = addDevice(adapter);
            await adapter.updateDevice(device);
            assert.equal(device.status, Device.STATUS.DISCONNECTED);
            assert.equal(device.statesCreated, true);
            assert.equal(device.online, false);
            await adapter.updateDevice(device);
            assert.equal(adapter.devices[0], device);
            assert.equal(device.status, Device.STATUS.READY);
            assert.equal(device.online, true);
            assert.equal(attempts, 2);
            await adapter.updateDevice(device);
            assert.equal(count(requests, "updateAccountInfo"), 2);
        });
    }

    it("recovers from a polling outage without registering again and logs once per outage", async () => {
        let fail = false;
        const { adapter, requests } = createAdapter(async request => {
            if (request.command === "getAirconStat" && fail) throw new Error("timeout");
            return { result: 0, contents: request.command === "getDeviceInfo" ? info : status };
        });
        const device = addDevice(adapter);
        await adapter.updateDevice(device);
        fail = true;
        await adapter.updateDevice(device);
        await adapter.updateDevice(device);
        assert.equal(device.status, Device.STATUS.OFFLINE);
        assert.equal(device.online, false);
        assert.equal(adapter.messages.error.length, 1);
        fail = false;
        await adapter.updateDevice(device);
        assert.equal(device.status, Device.STATUS.READY);
        assert.equal(device.online, true);
        assert.equal(count(requests, "updateAccountInfo"), 1);
        assert.equal(adapter.messages.info.filter(message => message.includes("reachable again")).length, 1);
        fail = true;
        await adapter.updateDevice(device);
        assert.equal(adapter.messages.error.length, 2);
    });

    it("retries failed ioBroker initialization and continues updating other devices", async () => {
        const { adapter } = createAdapter();
        const first = addDevice(adapter);
        const second = addDevice(adapter, "192.0.2.2");
        const init = adapter.initIOBStates.bind(adapter);
        let fail = true;
        adapter.initIOBStates = async device => {
            if (device === first && fail) throw new Error("database unavailable");
            return init(device);
        };
        await adapter.update();
        assert.equal(first.status, Device.STATUS.DISCONNECTED);
        assert.equal(second.status, Device.STATUS.READY);
        fail = false;
        await adapter.update();
        assert.equal(first.status, Device.STATUS.READY);
    });

    it("publishes the logged device online even if another state cannot be written", async () => {
        const airconId = "e81656c0f418";
        const { adapter } = createAdapter(async request => ({
            result: 0,
            contents:
                request.command === "getDeviceInfo"
                    ? { ...info, airconId, macAddress: airconId }
                    : {
                          ...status,
                          airconId,
                          airconStat:
                              "AAcAEjD/AACAAAACAAAAAAAAAf/////R/IEECDYkqAAAiAAAAgAAAAAAAAOAIKj/gBBn/5QQAAD3KQ==",
                          wireless: { firmVer: "010" },
                          mcu: { firmVer: "131" },
                      },
        }));
        const device = addDevice(adapter, "192.168.1.43");
        adapter.states[`${airconId}.online`] = { value: false, ack: true };
        const setState = adapter.setState.bind(adapter);
        adapter.setState = async (id, value, ack) => {
            if (id === `${airconId}.indoorTemperature`) throw new Error("state write failed");
            return setState(id, value, ack);
        };
        await adapter.updateDevice(device);
        assert.equal(device.status, Device.STATUS.READY);
        assert.equal(device.online, true);
        assert.equal(device.airconStat.presetTemp, 18);
        assert.equal(device.airconStat.indoorTemp, 27.2);
        assert.equal(adapter.states[`${airconId}.online`].value, true);
        assert.equal(adapter.messages.warn.length, 1);
    });

    it("logs a failed online-state publication and retries it on the next poll", async () => {
        const { adapter } = createAdapter();
        const device = addDevice(adapter);
        adapter.states["unit.online"] = { value: false, ack: true };
        const setState = adapter.setState.bind(adapter);
        let fail = true;
        const onlineWrites = [];
        adapter.setState = async (id, value, ack) => {
            if (id === "unit.online") {
                onlineWrites.push(value);
                if (fail) throw new Error("online state write failed");
            }
            return setState(id, value, ack);
        };
        await adapter.updateDevice(device);
        assert.equal(device.status, Device.STATUS.READY);
        assert.equal(device.online, true);
        assert.equal(adapter.states["unit.online"].value, false);
        assert.equal(adapter.states["unit.unreachable"].value, false);
        assert.equal(adapter.states["unit.targetTemperature"].value, 24);
        assert.equal(adapter.messages.error.length, 1);
        assert.match(adapter.messages.error[0], /AC: Could not set unit\.online: Error: online state write failed/);
        assert.deepEqual(onlineWrites, [true]);

        fail = false;
        await adapter.updateDevice(device);
        assert.equal(adapter.states["unit.online"].value, true);
        assert.equal(adapter.states["unit.unreachable"].value, false);
        assert.deepEqual(onlineWrites, [true, true]);
    });

    it("preserves metadata omitted by a partial poll", async () => {
        let partial = false;
        const { adapter } = createAdapter(async request => ({
            result: 0,
            contents: request.command === "getDeviceInfo" ? info : partial ? { airconStat: STATE } : status,
        }));
        const device = addDevice(adapter);
        await adapter.updateDevice(device);
        partial = true;
        await adapter.updateDevice(device);
        assert.equal(device.firmwareVersion_wireless, "025");
        assert.equal(device.firmwareVersion_mcu, "200");
        assert.equal(device.status, Device.STATUS.READY);
    });
});

describe("queued state changes", () => {
    it("applies a write to the latest poll result instead of sending an old snapshot", async () => {
        const pollStarted = deferred();
        const pollResponse = deferred();
        const writes = [];
        const { adapter } = createAdapter(async request => {
            if (request.command === "getAirconStat") {
                pollStarted.resolve(undefined);
                return pollResponse.promise;
            }
            writes.push(JSON.parse(request.contents.airconStat));
            return { result: 0, contents: { airconStat: request.contents.airconStat } };
        });
        const device = addDevice(adapter);
        device.airconId = "unit";
        device.status = Device.STATUS.READY;
        device.statesCreated = true;
        device.registeredApiVer = "1.0";
        device.airconStat.presetTemp = 24;
        device.airconStat.operation = false;
        device.acCoder.toBase64 = stat => JSON.stringify(stat);
        device.acCoder.fromBase64 = (stat, encoded) => Object.assign(stat, JSON.parse(encoded));
        adapter.objects["mhi-wfrac.0.unit.power"] = { native: { airconId: "unit" } };
        const poll = adapter.updateDevice(device);
        await pollStarted.promise;
        const write = adapter.setStateVal("mhi-wfrac.0.unit.power", { val: true });
        await Promise.resolve();
        assert.equal(device.airconStat.operation, false);
        assert.equal(writes.length, 0);
        pollResponse.resolve({
            result: 0,
            contents: { airconStat: JSON.stringify({ presetTemp: 26, operation: false }) },
        });
        await Promise.all([poll, write]);
        assert.equal(writes[0].operation, true);
        assert.equal(writes[0].presetTemp, 26);
    });

    for (const result of [2, 1, 11, 12]) {
        it(`handles write result ${result} with the appropriate recovery`, async () => {
            const { adapter, requests } = createAdapter(async request => {
                if (request.command === "setAirconStat") return { result };
                return { result: 0, contents: request.command === "getDeviceInfo" ? info : status };
            });
            const device = addDevice(adapter);
            await adapter.updateDevice(device);
            const previousPower = device.airconStat.operation;
            await adapter.setStateVal("mhi-wfrac.0.unit.power", { val: true });
            assert.equal(device.status, result === 2 ? Device.STATUS.DISCONNECTED : Device.STATUS.OFFLINE);
            assert.equal(device.online, false);
            assert.equal(device.airconStat.operation, previousPower);
            await adapter.updateDevice(device);
            assert.equal(device.status, Device.STATUS.READY);
            assert.equal(count(requests, "updateAccountInfo"), result === 2 ? 2 : 1);
        });
    }

    it("rejects direct state writes for an unknown device", async () => {
        const { adapter, requests } = createAdapter();
        const id = "mhi-wfrac.0.unknown.power";
        adapter.objects[id] = { native: { airconId: "unknown" } };

        await assert.rejects(adapter.setStateVal(id, { val: true }), /Device unknown not found!/);

        assert.equal(requests.length, 0);
    });

    it("catches and logs unknown-device rejections in onStateChange", async () => {
        const { adapter, requests } = createAdapter();
        const id = "mhi-wfrac.0.unknown.power";
        adapter.objects[id] = { native: { airconId: "unknown" } };
        const logged = deferred();
        const logError = adapter.log.error;
        adapter.log.error = message => {
            logError(message);
            logged.resolve(message);
        };

        adapter.onStateChange(id, { val: true, ack: false });
        const message = await logged.promise;
        // Allow unhandled rejections to surface through the test setup's rejection handler.
        await new Promise(setImmediate);

        assert.equal(message, `Could not set ${id}: Error: Device unknown not found!`);
        assert.equal(adapter.messages.error.length, 1);
        assert.equal(requests.length, 0);
    });

    it("ignores state writes for an uninitialized device", async () => {
        const { adapter, requests } = createAdapter();
        const device = addDevice(adapter);
        device.airconId = "unit";
        adapter.objects["mhi-wfrac.0.unit.power"] = { native: { airconId: "unit" } };
        await adapter.setStateVal("mhi-wfrac.0.unit.power", { val: true });
        assert.equal(requests.length, 0);
        assert.equal(adapter.messages.warn.length, 1);
    });

    it("does not block a second device behind the first device's queue", async () => {
        const { adapter } = createAdapter();
        const first = addDevice(adapter);
        const second = addDevice(adapter, "192.0.2.2");
        const hold = deferred();
        const blocked = adapter.queue(first, () => hold.promise);
        await adapter.updateDevice(second);
        assert.equal(second.status, Device.STATUS.READY);
        hold.resolve(undefined);
        await blocked;
    });

    it("skips queued requests and future polling after unload", async () => {
        const { adapter, requests } = createAdapter();
        const device = addDevice(adapter);
        const hold = deferred();
        const started = deferred();
        const blocked = adapter.queue(device, () => {
            started.resolve(undefined);
            return hold.promise;
        });
        await started.promise;
        const queued = adapter.updateDevice(device);
        let unloaded = false;
        const unload = adapter.onUnload(() => {
            unloaded = true;
        });
        hold.resolve(undefined);
        await Promise.all([blocked, queued, unload]);
        await adapter.update();
        assert.equal(unloaded, true);
        assert.equal(requests.length, 0);
        assert.equal(adapter.timers.length, 0);
        assert.equal(device.online, false);
    });

    it("cancels an active poll, skips queued commands, and keeps shutdown states offline", async () => {
        let holdPoll = false;
        const pollStarted = deferred();
        const { adapter, requests } = createAdapter(async (request, _url, options) => {
            if (request.command === "getAirconStat" && holdPoll) {
                return new Promise((_resolve, reject) => {
                    options.signal.addEventListener(
                        "abort",
                        () => {
                            reject(Object.assign(new Error("request canceled"), { code: "ERR_CANCELED" }));
                        },
                        { once: true },
                    );
                    pollStarted.resolve(undefined);
                });
            }
            return { result: 0, contents: request.command === "getDeviceInfo" ? info : status };
        });
        await startAdapter(adapter);
        const device = adapter.devices[0];
        holdPoll = true;
        const running = nextPoll(adapter);
        await pollStarted.promise;
        const command = adapter.setStateVal("mhi-wfrac.0.unit.power", { val: true });
        await Promise.resolve();
        let unloaded = false;
        const unload = adapter.onUnload(() => {
            unloaded = true;
        });
        await Promise.all([running, command, unload]);

        assert.equal(unloaded, true);
        assert.equal(adapter.requestController.signal.aborted, true);
        assert.equal(device.online, false);
        assert.equal(adapter.states["unit.online"].value, false);
        assert.equal(adapter.states["unit.unreachable"].value, true);
        assert.equal(adapter.states["info.connection"].value, false);
        assert.equal(adapter.timers.length, 0);
        assert.equal(count(requests, "setAirconStat"), 0);
        assert.deepEqual(adapter.messages.error, []);
    });

    it("does not mark a device online when a successful response arrives after unload", async () => {
        let holdPoll = false;
        const pollStarted = deferred();
        const response = deferred();
        const { adapter } = createAdapter(async request => {
            if (request.command === "getAirconStat" && holdPoll) {
                pollStarted.resolve(undefined);
                return response.promise;
            }
            return { result: 0, contents: request.command === "getDeviceInfo" ? info : status };
        });
        await startAdapter(adapter);
        holdPoll = true;
        const running = nextPoll(adapter);
        await pollStarted.promise;
        await adapter.onUnload(() => {});
        response.resolve({ result: 0, contents: status });
        await running;

        assert.equal(adapter.devices[0].online, false);
        assert.equal(adapter.states["unit.online"].value, false);
        assert.equal(adapter.states["unit.unreachable"].value, true);
        assert.equal(adapter.states["info.connection"].value, false);
        assert.equal(adapter.timers.length, 0);
    });

    it("does not probe another protocol after shutdown cancels discovery", async () => {
        const probeStarted = deferred();
        const { adapter, requests } = createAdapter(
            async (_request, _url, options) =>
                new Promise((_resolve, reject) => {
                    options.signal.addEventListener(
                        "abort",
                        () => {
                            reject(Object.assign(new Error("request canceled"), { code: "ERR_CANCELED" }));
                        },
                        { once: true },
                    );
                    probeStarted.resolve(undefined);
                }),
        );
        const startup = startAdapter(adapter);
        await probeStarted.promise;
        await adapter.onUnload(() => {});
        await startup;

        assert.equal(requests.length, 1);
        assert.equal(adapter.timers.length, 0);
        assert.equal(adapter.devices[0].online, false);
        assert.deepEqual(adapter.messages.error, []);
    });
});


describe("firmware-dependent API", () => {
    it("selects the write version from current firmware on every call", () => {
        const { adapter } = createAdapter();
        const device = addDevice(adapter);
        assert.equal(device.getApiVer(), "1.0");
        for (const [mcu, expected] of [
            ["139", "1.0"], ["140", "2.0"], ["199", "2.0"], ["200", "1.0"],
            ["219", "1.0"], ["220", "2.0"], ["299", "2.0"], ["300", "1.0"],
            ["unknown", "1.0"], ["", "1.0"], ["222x", "1.0"],
        ]) {
            device.firmwareVersion_mcu = mcu;
            assert.equal(device.getApiVer(), expected, mcu);
        }
        device.airconStat.modelNoRaw = 3;
        device.firmwareVersion_mcu = "222";
        device.firmwareVersion_wireless = "039";
        assert.equal(device.getApiVer(), "1.0");
        device.firmwareVersion_wireless = "040";
        assert.equal(device.getApiVer(), "2.0");
    });

    it("reads firmware before registering a V2 device and keeps reads on V1", async () => {
        const { adapter, requests } = createAdapter(async request => ({
            result: 0,
            contents: request.command === "getDeviceInfo" ? info : { ...status, mcu: { firmVer: "222" } },
        }));
        const device = addDevice(adapter);
        await adapter.updateDevice(device);
        assert.equal(device.status, Device.STATUS.READY);
        const commands = requests.map(request => request.data.command);
        assert.ok(commands.indexOf("getAirconStat") < commands.indexOf("updateAccountInfo"));
        const registration = requests.find(request => request.data.command === "updateAccountInfo").data;
        assert.equal(registration.apiVer, "2.0");
        assert.equal(registration.operatorId, info.macAddress);
        assert.equal(registration.contents.accountId, info.macAddress);
        for (const { data } of requests.filter(request => request.data.command.startsWith("get"))) {
            assert.equal(data.apiVer, "1.0");
            assert.equal(data.operatorId, "d2bc4571-1cea-4858-b0f2-34c18bef1901");
            assert.equal(Object.hasOwn(data, "opemode"), false);
        }
        await adapter.sendDataToDevice(device);
        const write = requests.at(-1).data;
        assert.equal(write.apiVer, "2.0");
        assert.equal(write.operatorId, info.macAddress);
        assert.equal(write.opemode, 0);
        assert.equal(write.deviceId, registration.deviceId);
    });

    it("re-registers after a runtime firmware upgrade and retains the format on partial polls", async () => {
        /** @type {{ airconStat: string, wireless?: { firmVer: string }, mcu?: { firmVer: string } }} */
        let contents = status;
        const { adapter, requests } = createAdapter(async request => ({
            result: 0, contents: request.command === "getDeviceInfo" ? info : contents,
        }));
        const device = addDevice(adapter);
        await adapter.updateDevice(device);
        await adapter.sendDataToDevice(device);
        const oldWrite = requests.at(-1).data;
        assert.equal(oldWrite.apiVer, "1.0");
        assert.equal(Object.hasOwn(oldWrite, "opemode"), false);
        contents = { ...status, mcu: { firmVer: "222" } };
        await adapter.updateDevice(device);
        assert.equal(device.getApiVer(), "2.0");
        assert.equal(device.registeredApiVer, "2.0");
        assert.equal(count(requests, "updateAccountInfo"), 2);
        contents = { airconStat: STATE };
        await adapter.updateDevice(device);
        assert.equal(device.getApiVer(), "2.0");
        assert.equal(count(requests, "updateAccountInfo"), 2);
        await adapter.sendDataToDevice(device);
        assert.equal(requests.at(-1).data.apiVer, "2.0");
    });

    it("retries a failed V2 registration before marking the upgraded unit ready", async () => {
        let upgraded = false;
        let fail = true;
        const { adapter, requests } = createAdapter(async request => {
            if (request.command === "updateAccountInfo" && upgraded && fail) throw new Error("timeout");
            return { result: 0, contents: request.command === "getDeviceInfo" ? info : {
                ...status, mcu: { firmVer: upgraded ? "222" : "200" },
            } };
        });
        const device = addDevice(adapter);
        await adapter.updateDevice(device);
        upgraded = true;
        await adapter.updateDevice(device);
        assert.equal(device.status, Device.STATUS.OFFLINE);
        assert.equal(device.registeredApiVer, "1.0");
        fail = false;
        await adapter.updateDevice(device);
        assert.equal(device.status, Device.STATUS.READY);
        assert.equal(device.registeredApiVer, "2.0");
        assert.equal(count(requests, "updateAccountInfo"), 3);
    });

    it("retains raw model 3 when decoding a ZT status", () => {
        const { adapter } = createAdapter();
        const device = addDevice(adapter);
        const bytes = Buffer.from(STATE, "base64");
        const offset = bytes[18] * 4 + 21;
        bytes[offset] = 0x83;
        device.acCoder.fromBase64(device.airconStat, bytes.toString("base64"));
        assert.equal(device.airconStat.modelNoRaw, 3);
        device.firmwareVersion_wireless = "054";
        device.firmwareVersion_mcu = "999";
        assert.equal(device.getApiVer(), "2.0");
    });
});


describe("device reachability states", () => {
    it("creates the new role while retaining the legacy online state", async () => {
        const { adapter } = createAdapter();
        const device = addDevice(adapter);
        await adapter.updateDevice(device);
        assert.equal(adapter.objects["unit.online"].common.role, "indicator.reachable");
        assert.equal(adapter.objects["unit.unreachable"].common.role, "indicator.maintenance.unreach");
        assert.equal(adapter.objects["unit.unreachable"].common.write, false);
        assert.equal(adapter.states["unit.unreachable"].ack, true);
    });

    it("resets persisted reachability states at startup", async () => {
        const { adapter } = createAdapter();
        adapter.getStatesOf = callback => callback(null, [
            { _id: "mhi-wfrac.0.unit.online" },
            { _id: "mhi-wfrac.0.unit.unreachable" },
        ]);
        adapter.resetConnectionState();
        await Promise.resolve();
        assert.deepEqual(adapter.states["mhi-wfrac.0.unit.online"], { value: false, ack: true });
        assert.deepEqual(adapter.states["mhi-wfrac.0.unit.unreachable"], { value: true, ack: true });
    });
});


describe("adapter with the standalone simulator", function () {
    this.timeout(10000);
    it("initializes, recovers from an outage, and registers V2 after a runtime upgrade over HTTPS", async () => {
        const { Simulator } = require("./tools/wfrac-simulator/simulator.js");
        const simulator = new Simulator({ profile: "https-v1", devicePort: 0, controlPort: 0 });
        const { adapter } = createAdapter(undefined, require("axios").create({ proxy: false }));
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
            assert.deepEqual(registration.map(entry => entry.request.apiVer), ["1.0", "2.0"]);
            assert.equal(registration[1].request.operatorId, simulator.mac);
        } finally {
            await simulator.stop();
        }
    });
});
