"use strict";

const assert = require("node:assert/strict");
const { describe, it } = require("mocha");
const proxyquire = require("proxyquire").noCallThru();

class TestAdapter {
    constructor() {
        this.log = { debug: () => {} };
    }

    on() {}
}

function createAdapter() {
    let request;
    const axios = {
        post: async (url, data) => {
            request = { url, data };
            return { data: { result: 0 } };
        },
    };
    const createInstance = proxyquire("./main.js", {
        "@iobroker/adapter-core": { Adapter: TestAdapter },
        axios,
        "axios-retry": { default: () => {} },
    });

    return {
        adapter: createInstance({}),
        getRequest: () => request,
    };
}

describe("API request format", () => {
    it("uses the V2 envelope for setAirconStat on V2 firmware", async () => {
        const { adapter, getRequest } = createAdapter();
        const device = {
            airconAddress: "192.0.2.1",
            airconMac: "AA:BB:CC:DD:EE:FF",
            accountManagementV2: true,
            useHttps: false,
        };

        await adapter._postConnection(device, "setAirconStat", {
            airconId: "unit-id",
            airconStat: "encoded-state",
        });

        assert.equal(getRequest().data.apiVer, "2.0");
        assert.equal(getRequest().data.operatorId, "AA:BB:CC:DD:EE:FF");
        assert.equal(getRequest().data.opemode, 0);
    });

    it("keeps read requests in the V1 envelope on V2 firmware", async () => {
        const { adapter, getRequest } = createAdapter();
        const device = {
            airconAddress: "192.0.2.1",
            airconMac: "AA:BB:CC:DD:EE:FF",
            accountManagementV2: true,
            useHttps: false,
        };

        await adapter._postConnection(device, "getAirconStat", { airconId: "unit-id" });

        assert.equal(getRequest().data.apiVer, "1.0");
        assert.equal(getRequest().data.operatorId, "d2bc4571-1cea-4858-b0f2-34c18bef1901");
        assert.equal(Object.hasOwn(getRequest().data, "opemode"), false);
    });

    it("keeps V1 write requests unchanged on older firmware", async () => {
        const { adapter, getRequest } = createAdapter();
        const device = {
            airconAddress: "192.0.2.1",
            airconMac: "AA:BB:CC:DD:EE:FF",
            accountManagementV2: false,
            useHttps: false,
        };

        await adapter._postConnection(device, "setAirconStat", {});

        assert.equal(getRequest().data.apiVer, "1.0");
        assert.equal(getRequest().data.operatorId, "d2bc4571-1cea-4858-b0f2-34c18bef1901");
        assert.equal(Object.hasOwn(getRequest().data, "opemode"), false);
    });

    it("registers the V2 account under the device MAC", async () => {
        const { adapter, getRequest } = createAdapter();
        const device = {
            airconAddress: "192.0.2.1",
            airconId: "unit-id",
            airconMac: "AA:BB:CC:DD:EE:FF",
            accountManagementV2: true,
            useHttps: false,
        };

        await adapter.update_account_info(device);

        assert.equal(getRequest().data.apiVer, "2.0");
        assert.equal(getRequest().data.operatorId, "AA:BB:CC:DD:EE:FF");
        assert.equal(getRequest().data.contents.accountId, "AA:BB:CC:DD:EE:FF");
        assert.equal(device.accountInfoUpdated, true);
    });
});
