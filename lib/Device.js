"use strict";
const AirconStatClass = require("./AirconStat.js");
const AirconCoderClass = require("./AirconStatCoder.js");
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
        this.connected_accounts = 0;
        this.name = name;
        this.lastError = "";
        this.autoHeating = 0;
        this.ledStat = 0;
        this.useHttps = false;
        this.acCoder = new AirconCoderClass(logger);
        // requests to the module are chained here, see MHIWFRac.queue()
        this.queue = Promise.resolve();
    }
}

module.exports = Device;
