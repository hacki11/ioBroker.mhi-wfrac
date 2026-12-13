"use strict";
const AirconStatClass = require("./AirconStat.js");
const AirconCoderClass = require("./AirconStatCoder.js");
const OPERATORID = "d2bc4571-1cea-4858-b0f2-34c18bef1901";
const AIRCON_DEVICEID = "18547566-315b-4941-bb9b-90cedef4bbb7";

class Device {
    static STATUS = Object.freeze({
        DISCONNECTED: "disconnected",
        READY: "ready",
        OFFLINE: "offline",
    });

    constructor(logger, name, address) {
        this.name = "";
        // eslint-disable-next-line jsdoc/check-tag-names, jsdoc/valid-types -- TypeScript checks this indexed access type.
        /** @type {(typeof Device.STATUS)[keyof typeof Device.STATUS]} */
        this.status = Device.STATUS.DISCONNECTED;
        this.statesCreated = false;
        this.offlineSince = 0;
        this.online = false;
        this.airconStat = new AirconStatClass();
        this.airconAddress = address;
        this.deviceId = AIRCON_DEVICEID;
        this.airconId = "";
        this.airconMac = "";
        this.airconApMode = 0;
        this.firmwareVersion_wireless = "";
        this.firmwareVersion_mcu = "";
        this.firmwareType = "";
        this.registeredApiVer = "";
        this.connected_accounts = 0;
        this.name = name;
        this.lastError = "";
        this.autoHeating = 0;
        this.ledStat = 0;
        this.useHttps = false;
        this.acCoder = new AirconCoderClass(logger);
        // requests to the module are chained here, see MHIWFRac.queue()
        this.queue = Promise.resolve();
        // HTTP serialization is separate from the queue for complete poll/write operations.
        this.requestQueue = Promise.resolve();
        this.nextRequestAt = 0;
    }

    /**
     * Returns the operator ID for the request API; reads must pass "1.0".
     *
     * @param {string} [api]
     */
    getOperatorId(api = this.getApiVer()) {
        if (api === "2.0") {
            if (!this.airconMac) {
                throw new Error("Cannot send an API V2 write without the device MAC address");
            }
            return this.airconMac;
        }
        return OPERATORID;
    }

    /**
     * Returns the local operation mode for setAirconStat; V1 omits the field.
     */
    getOpemode() {
        return this.getApiVer() === "2.0" ? 0 : undefined;
    }

    /** Returns the write API version required by the unit's current model and firmware. */
    getApiVer() {
        if (this.airconStat.modelNoRaw === 3) {
            const wireless = Device.firmwareNumber(this.firmwareVersion_wireless);
            return wireless !== undefined && wireless >= 40 ? "2.0" : "1.0";
        }
        const mcu = Device.firmwareNumber(this.firmwareVersion_mcu);
        return mcu !== undefined && ((mcu >= 140 && mcu <= 199) || (mcu >= 220 && mcu <= 299)) ? "2.0" : "1.0";
    }

    /**
     * @param {string} value
     */
    static firmwareNumber(value) {
        if (typeof value !== "string" || !/^\d+$/.test(value.trim())) {
            return undefined;
        }
        return Number(value.trim());
    }
}

module.exports = Device;
