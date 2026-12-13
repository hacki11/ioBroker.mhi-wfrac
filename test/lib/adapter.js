"use strict";
const proxyquire = require("proxyquire").noCallThru();
const Device = require("../../lib/Device.js");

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
 * @param {any} [requestWait]
 * @param {any} [retrySetup]
 */
function createAdapter(
    respond = async request => ({ result: 0, contents: request.command === "getDeviceInfo" ? info : status }),
    axiosTransport = undefined,
    requestWait = async () => {},
    retrySetup = () => {},
) {
    const requests = [];
    const create = proxyquire("../../main.js", {
        "@iobroker/adapter-core": { Adapter: TestAdapter },
        axios: axiosTransport ?? {
            post: async (url, data, options) => {
                requests.push({ url, data, options });
                return { data: await respond(data, url, options) };
            },
        },
        "axios-retry": { default: retrySetup },
        "node:timers/promises": { setTimeout: requestWait },
    });
    const adapter = create({});
    return { adapter, requests };
}

function addDevice(adapter, address = "192.0.2.1") {
    const device = new Device(adapter.log, "AC", address);
    adapter.devices.push(device);
    return device;
}

module.exports = { STATE, info, status, TestAdapter, createAdapter, addDevice };
