"use strict";

/*
 * Created with @iobroker/create-adapter v2.6.5
 */

const utils = require("@iobroker/adapter-core");
const Device = require("./lib/Device.js");
const axios = require("axios");
const https = require("node:https");
const { setTimeout: wait } = require("node:timers/promises");
const axiosRetry = require("axios-retry").default;
axiosRetry(axios, {
    retries: 4,
    retryDelay: retryCount => {
        return retryCount * 3000;
    },
    shouldResetTimeout: true,
    retryCondition: error => error.code !== "ERR_CANCELED", // Retry all failures except canceled requests.
});

const KEY_AIRCON_ID = "airconId";
const KEY_AIRCON_STAT = "airconStat";

const TIMEZONE = "Europe/Berlin";
const AIRCON_PORT = 51443;
const AIRCON_DEVICEID = "18547566-315b-4941-bb9b-90cedef4bbb7";

const BEAVER_COMMAND_PATH = "/beaver/command";
const HTTPS_AGENT = new https.Agent({ rejectUnauthorized: false });

class MHIWFRac extends utils.Adapter {
    /**
     * @param {Partial<utils.AdapterOptions>} [options={}]
     */
    constructor(options) {
        super({
            ...options,
            name: "mhi-wfrac",
        });
        this.on("ready", this.onReady.bind(this));
        this.on("stateChange", this.onStateChange.bind(this));
        this.on("unload", this.onUnload.bind(this));
        // eslint-disable-next-line jsdoc/check-tag-names -- Required for JavaScript type checking.
        /** @type {Device[]} */
        this.devices = [];
        this.stopping = false;
        this.requestController = new AbortController();
    }

    /**
     * Is called when databases are connected and adapter received configuration.
     */
    async onReady() {
        // Reset the connection indicator during startup
        this.resetConnectionState();
        this.setState("info.connection", false, true);

        // validate interval and set fallback values
        if (!this.config.interval) {
            this.log.warn("Interval not set, setting to default value (20s)!");
            this.config.interval = 20;
        } else if (this.config.interval > 3600) {
            this.log.warn("Interval too high, setting to highest value (3600s)!");
            this.config.interval = 3600;
        } else if (this.config.interval < 5) {
            this.log.warn("Interval too low, set to default value (20s)!");
            this.config.interval = 20;
        }

        // create devices, but do not register them here but in the update handler
        for (const device of this.config.devices) {
            if (device["enabled"]) {
                this.devices.push(new Device(this.log, device["name"], device["ip"]));
            }
        }

        this.update();
    }

    resetConnectionState() {
        this.getStatesOf((error, states) => {
            if (states) {
                for (const state of states) {
                    if (state._id.endsWith("online")) {
                        this.setState(state._id, false, true);
                    } else if (state._id.endsWith(".unreachable")) {
                        this.setState(state._id, true, true);
                    }
                }
            }
        });
    }

    async setStateVal(id, state) {
        if (this.stopping) {
            return;
        }
        const airconId = await this.getObjectAsync(id).then(obj => obj?.native?.airconId);
        const val = state.val;
        const device = this.devices.find(device => device.airconId === airconId);
        if (!device) {
            // a user may write to a state for an air conditioner that is no longer configured.
            throw new Error(`Device ${airconId} not found!`);
        }
        const idS = id.split(".").pop();
        await this.queue(device, async () => {
            // send write requests for READY & OFFLINE (could be temporarily, recovering possible)
            if (device.status !== Device.STATUS.READY && device.status !== Device.STATUS.OFFLINE) {
                this.log.warn(`${device.name}: Cannot set ${id}, device not initialized`);
                return;
            }
            let valchange = 0;
            // save the previous data to restore them in case of an communication error
            const previous = { ...device.airconStat };
            switch (idS) {
                case "power":
                    device.airconStat.operation = val;
                    valchange++;
                    break;
                case "mode":
                    device.airconStat.operationMode = val;
                    valchange++;
                    break;
                case "fanSpeed":
                    device.airconStat.airFlow = val;
                    valchange++;
                    break;
                case "targetTemperature":
                    device.airconStat.presetTemp = val;
                    valchange++;
                    break;
                case "swingLeftRight":
                    device.airconStat.windDirectionLR = val;
                    valchange++;
                    break;
                case "swingUpDown":
                    device.airconStat.windDirectionUD = val;
                    valchange++;
                    break;
                case "3dAuto":
                    device.airconStat.entrust = val;
                    valchange++;
                    break;
            }
            if (valchange > 0) {
                try {
                    await this.sendDataToDevice(device);
                    await this.deviceReady(device);
                } catch (error) {
                    // restore previous values
                    Object.assign(device.airconStat, previous);
                    await this.errorHandler(device, error);
                }
                await this.setIOBStates(device);
                this.updateConnectionInfo();
            }
        });
    }

    async setIOBStates(device) {
        if (this.stopping || !device.statesCreated) {
            return;
        }
        const airconChannel = this.name2id(device.airconId);
        try {
            await this.setState(`${airconChannel}.power`, device.airconStat.operation, true);
            await this.setState(`${airconChannel}.mode`, device.airconStat.operationMode, true);
            await this.setState(`${airconChannel}.fanSpeed`, device.airconStat.airFlow, true);
            await this.setState(`${airconChannel}.model`, device.airconStat.modelNo.toString(), true);
            await this.setState(`${airconChannel}.indoorTemperature`, device.airconStat.indoorTemp, true);
            await this.setState(`${airconChannel}.outdoorTemperature`, device.airconStat.outdoorTemp, true);
            await this.setState(`${airconChannel}.targetTemperature`, device.airconStat.presetTemp, true);
            await this.setState(`${airconChannel}.swingLeftRight`, device.airconStat.windDirectionLR, true);
            await this.setState(`${airconChannel}.swingUpDown`, device.airconStat.windDirectionUD, true);
            await this.setState(`${airconChannel}.coolHotJudge`, device.airconStat.coolHotJudge, true);
            await this.setState(`${airconChannel}.electric`, device.airconStat.electric, true);
            await this.setState(`${airconChannel}.3dAuto`, device.airconStat.entrust, true);
            await this.setState(`${airconChannel}.errorCode`, device.airconStat.errorCode, true);
            await this.setState(`${airconChannel}.selfCleanOperation`, device.airconStat.isSelfCleanOperation, true);
            await this.setState(`${airconChannel}.selfCleanReset`, device.airconStat.isSelfCleanReset, true);
            await this.setState(`${airconChannel}.vacant`, device.airconStat.isVacantProperty == 1, true);
            await this.setState(`${airconChannel}.apMode`, device.airconApMode, true);
            await this.setState(`${airconChannel}.airconId`, device.airconId, true);
            await this.setState(`${airconChannel}.macAddress`, device.airconMac, true);
            await this.setState(`${airconChannel}.ledStatus`, device.ledStat, true);
            await this.setState(`${airconChannel}.firmwareType`, device.firmwareType, true);
            await this.setState(`${airconChannel}.wirelessFirmwareVersion`, device.firmwareVersion_wireless, true);
            await this.setState(`${airconChannel}.mcuFirmwareVersion`, device.firmwareVersion_mcu, true);
            await this.setState(`${airconChannel}.accounts`, device.connected_accounts, true);
            await this.setState(`${airconChannel}.autoHeating`, device.autoHeating, true);
        } catch (e) {
            // a problem writing ioBroker states says nothing about the device connection - don't set it offline
            this.log.warn(
                `${device.name}: Error setting ioBroker state! | ${e} | \n${JSON.stringify(device.airconStat, null, 2)}`,
            );
        }
    }

    async initIOBStates(device) {
        if (this.stopping || device.statesCreated) {
            return;
        }

        const airconChannel = this.name2id(device.airconId);
        const airconId = device.airconId;

        await this.setObjectNotExistsAsync(airconChannel, {
            type: "channel",
            common: {
                name: device.name,
            },
            native: {},
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.power`, {
            type: "state",
            common: {
                name: "Power",
                type: "boolean",
                role: "switch.power",
                read: true,
                write: true,
            },
            native: { airconId: airconId },
        });
        this.subscribeStates(`${airconChannel}.power`);

        await this.setObjectNotExistsAsync(`${airconChannel}.mode`, {
            type: "state",
            common: {
                name: "Operation Mode",
                type: "number",
                role: "level.mode.airconditioner",
                read: true,
                write: true,
                min: 0,
                max: 4,
                states: {
                    0: "Auto",
                    1: "Cool",
                    2: "Heat",
                    3: "FanOnly",
                    4: "Dry",
                },
            },
            native: { airconId: airconId },
        });
        this.subscribeStates(`${airconChannel}.mode`);

        await this.setObjectNotExistsAsync(`${airconChannel}.fanSpeed`, {
            type: "state",
            common: {
                name: "Fan Speed",
                type: "number",
                role: "level.mode.fan",
                read: true,
                write: true,
                min: 0,
                max: 4,
                states: {
                    0: "Auto",
                    1: "Min",
                    2: "Medium",
                    3: "High",
                    4: "Turbo",
                },
            },
            native: { airconId: airconId },
        });
        this.subscribeStates(`${airconChannel}.fanSpeed`);

        await this.setObjectNotExistsAsync(`${airconChannel}.model`, {
            type: "state",
            common: {
                name: "Model Number",
                type: "string",
                role: "info.model",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });
        this.subscribeStates(`${airconChannel}.model`);

        await this.setObjectNotExistsAsync(`${airconChannel}.indoorTemperature`, {
            type: "state",
            common: {
                name: "Indoor Temperature",
                type: "number",
                role: "value.temperature",
                unit: "°C",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.outdoorTemperature`, {
            type: "state",
            common: {
                name: "Outdoor Temperature",
                type: "number",
                role: "value.temperature",
                unit: "°C",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.targetTemperature`, {
            type: "state",
            common: {
                name: "Target Temperature",
                type: "number",
                role: "level.temperature",
                unit: "°C",
                read: true,
                write: true,
                min: 18,
                max: 30,
                step: 0.5,
            },
            native: { airconId: airconId },
        });
        this.subscribeStates(`${airconChannel}.targetTemperature`);

        await this.setObjectNotExistsAsync(`${airconChannel}.swingLeftRight`, {
            type: "state",
            common: {
                name: "Swing Left/Right",
                type: "number",
                role: "level.mode.swing",
                read: true,
                write: true,
                min: 0,
                max: 7,
                states: {
                    0: "Auto",
                    1: "Left",
                    2: "SlightlyLeft",
                    3: "Middle",
                    4: "SlightlyRight",
                    5: "Right",
                    6: "Wide",
                    7: "Spot",
                },
            },
            native: { airconId: airconId },
        });
        this.subscribeStates(`${airconChannel}.swingLeftRight`);

        await this.setObjectNotExistsAsync(`${airconChannel}.swingUpDown`, {
            type: "state",
            common: {
                name: "Swing Up/Down",
                type: "number",
                role: "level.mode.swing",
                read: true,
                write: true,
                min: 0,
                max: 4,
                states: {
                    0: "Auto",
                    1: "Higher",
                    2: "SlightlyHigher",
                    3: "SlightlyLower",
                    4: "Lower",
                },
            },
            native: { airconId: airconId },
        });
        this.subscribeStates(`${airconChannel}.swingUpDown`);

        await this.setObjectNotExistsAsync(`${airconChannel}.coolHotJudge`, {
            type: "state",
            common: {
                name: "Cool Hot Judge",
                type: "boolean",
                role: "indicator",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.electric`, {
            type: "state",
            common: {
                name: "electric",
                type: "number",
                role: "value.energy",
                unit: "kWh",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.3dAuto`, {
            type: "state",
            common: {
                name: "3D Auto",
                type: "boolean",
                role: "switch",
                read: true,
                write: true,
            },
            native: { airconId: airconId },
        });
        this.subscribeStates(`${airconChannel}.3dAuto`);

        await this.setObjectNotExistsAsync(`${airconChannel}.errorCode`, {
            type: "state",
            common: {
                name: "Error Code",
                type: "string",
                role: "value.warning",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.selfCleanOperation`, {
            type: "state",
            common: {
                name: "Self Clean Operation",
                type: "boolean",
                role: "indicator",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.selfCleanReset`, {
            type: "state",
            common: {
                name: "Self Clean Reset",
                type: "boolean",
                role: "indicator",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.vacant`, {
            type: "state",
            common: {
                name: "Vacant",
                type: "boolean",
                role: "indicator",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.apMode`, {
            type: "state",
            common: {
                name: "AP Mode",
                type: "number",
                role: "value",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.airconId`, {
            type: "state",
            common: {
                name: "Airconditioner ID",
                type: "string",
                role: "info.address",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.macAddress`, {
            type: "state",
            common: {
                name: "MAC Address",
                type: "string",
                role: "info.mac",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.ledStatus`, {
            type: "state",
            common: {
                name: "LED Status",
                type: "number",
                role: "info.status",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.firmwareType`, {
            type: "state",
            common: {
                name: "Firmware Type",
                type: "string",
                role: "text",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.wirelessFirmwareVersion`, {
            type: "state",
            common: {
                name: "Wireless Firmware Version",
                type: "string",
                role: "info.firmware",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.mcuFirmwareVersion`, {
            type: "state",
            common: {
                name: "MCU Firmware Version",
                type: "string",
                role: "info.firmware",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.accounts`, {
            type: "state",
            common: {
                name: "Accounts",
                type: "number",
                role: "value",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.autoHeating`, {
            type: "state",
            common: {
                name: "Auto Heating",
                type: "number",
                role: "value",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });

        await this.setObjectNotExistsAsync(`${airconChannel}.online`, {
            type: "state",
            common: {
                name: "Device Online",
                type: "boolean",
                role: "indicator.reachable",
                read: true,
                write: false,
            },
            native: { airconId: airconId },
        });
        this.subscribeStates(`${airconChannel}.online`);
        await this.setObjectNotExistsAsync(`${airconChannel}.unreachable`, {
            type: "state",
            common: {
                name: "Device Unreachable",
                type: "boolean",
                role: "indicator.maintenance.unreach",
                read: true,
                write: false,
                def: true,
            },
            native: { airconId: airconId },
        });
        device.statesCreated = true;
    }

    async update() {
        if (this.stopping) {
            return;
        }
        for (const device of this.devices) {
            await this.updateDevice(device);
        }
        if (this.stopping) {
            return;
        }
        this.updateConnectionInfo();
        this.timeout = this.setTimeout(() => this.update(), this.config.interval * 1000);
    }

    /**
     * Disconnected devices initialize; ready/offline devices poll. Only complete initialization reaches ready.
     *
     * @param {Device} device
     */
    async updateDevice(device) {
        return this.queue(device, async () => {
            try {
                switch (device.status) {
                    case Device.STATUS.DISCONNECTED:
                        await this.connectDevice(device);
                        break;
                    case Device.STATUS.READY:
                    case Device.STATUS.OFFLINE:
                        break;
                    default:
                        throw new Error(`Unknown device status: ${device.status}`);
                }
                await this.getDataFromDevice(device);
                await this.deviceReady(device);
                await this.setIOBStates(device);
            } catch (error) {
                await this.errorHandler(device, error);
            }
        });
    }

    /**
     * Is called when adapter shuts down - callback has to be called under any circumstances!
     *
     * @param {() => void} callback
     */
    async onUnload(callback) {
        // Skip pending work and cancel HTTP requests before publishing the offline states.
        this.stopping = true;
        this.requestController.abort();
        try {
            // Here you must clear all timeouts or intervals that may still be active
            if (this.timeout) {
                this.clearTimeout(this.timeout);
            }
            // set online state to false for all devices
            await Promise.all(this.devices.map(device => this.setOnlineState(device, false)));
            await this.setState("info.connection", false, true);
        } catch (e) {
            this.log.warn(`Could not publish shutdown states: ${e}`);
        } finally {
            callback();
        }
    }

    /**
     * Is called if a subscribed state changes
     *
     * @param {string} id
     * @param {ioBroker.State | null | undefined} state
     */
    onStateChange(id, state) {
        if (state) {
            // The state was changed
            if (state.ack === false) {
                this.log.debug(`state ${id} changed: ${state.val} (ack = ${state.ack})`);
                this.setStateVal(id, state).catch(e => this.log.error(`Could not set ${id}: ${e}`));
            }
        } else {
            // The state was deleted
            this.log.info(`state ${id} deleted`);
        }
    }

    buildDeviceUrl(connection, cmd) {
        const address = connection.airconAddress || connection.address;
        const protocol = connection.useHttps ? "https" : "http";
        const baseUrl = `${protocol}://${address}:${AIRCON_PORT}`;
        return `${baseUrl}${BEAVER_COMMAND_PATH}/${cmd}`;
    }

    /**
     * @param {Device} device
     * @param {string} cmd
     * @param {object | string | undefined} contents
     * @param {string} apiVer
     * @param {boolean} [disableRetry]
     * @param {number} [opemode]
     */
    async _postConnection(device, cmd, contents, apiVer, disableRetry = false, opemode = undefined) {
        const execute = async () => {
            this.requestController.signal.throwIfAborted();
            const remaining = device.nextRequestAt - performance.now();
            if (remaining > 0) {
                await wait(remaining, undefined, { signal: this.requestController.signal });
            }
            this.requestController.signal.throwIfAborted();
            try {
                return await this._sendRequest(device, cmd, contents, apiVer, disableRetry, opemode);
            } finally {
                // Retry delays are already at least 3 seconds; hold the slot until all attempts finish.
                device.nextRequestAt = performance.now() + 1000;
            }
        };
        const run = device.requestQueue.then(execute, execute);
        device.requestQueue = run.then(
            () => {},
            () => {},
        );
        return run;
    }

    /**
     * @param {Device} device
     * @param {string} cmd
     * @param {object | string | undefined} contents
     * @param {string} apiVer
     * @param {boolean} [disableRetry]
     * @param {number} [opemode]
     */
    async _sendRequest(device, cmd, contents, apiVer, disableRetry = false, opemode = undefined) {
        this.requestController.signal.throwIfAborted();
        const url = this.buildDeviceUrl(device, cmd);

        const data = {
            apiVer: apiVer,
            command: cmd,
            deviceId: AIRCON_DEVICEID,
            operatorId: device.getOperatorId(apiVer),
            timestamp: Math.floor(Date.now() / 1000),
        };
        if (opemode !== undefined) {
            data["opemode"] = opemode;
        }
        if (contents !== undefined && contents !== "") {
            data["contents"] = contents;
        }

        const ret = { error: "", response: {} };
        this.log.silly(`${device.name} | req: url:${url}::data: ${cmd}::\n${JSON.stringify(data, null, 2)}`);

        await axios
            .post(url, data, {
                timeout: 20000, // Allow slow modules up to 20 seconds to respond.
                signal: this.requestController.signal,
                httpsAgent: device.useHttps ? HTTPS_AGENT : undefined,
                // Only override the retry option when retries are disabled: axios-retry merges this object over the
                // global config, so `retries: undefined` would replace the configured 4 retries and disable them all.
                ...(disableRetry ? { "axios-retry": { retries: 0 } } : {}),
                headers: {
                    Connection: "close",
                    "Content-Type": "application/json;charset=UTF-8",
                    "Access-Control-Allow-Origin": "*",
                    accept: "application/json",
                },
            })
            .then(response => {
                ret.response = response.data;
                this.log.silly(`${device.name} | ret: ${cmd}::\n${JSON.stringify(response.data, null, 2)}`);
                if (response.data?.result !== 0) {
                    throw new Error(`Device API rejected ${cmd}: \n${JSON.stringify(response.data, null, 2)}`, {
                        cause: response.data,
                    });
                }
            });

        return ret;
    }

    async detectDeviceConnection(device) {
        for (const useHttps of [false, true]) {
            try {
                device.useHttps = useHttps;
                const contents = await this.getDeviceInfo(device, true);
                this.log.info(
                    `${device.name}: Detected local API for ${device.airconAddress}: ${useHttps ? "https" : "http"}`,
                );
                this.log.debug(`${device.name}: getDeviceInfo() | ret: \n${JSON.stringify(contents, null, 2)}`);
                return;
            } catch (error) {
                if (this.stopping) {
                    throw error;
                }
                this.log.debug(
                    `${device.name}: Device probe failed for ${device.airconAddress} via ${useHttps ? "https" : "http"}: ${error}`,
                );
            }
        }

        throw new Error(`Unable to detect local API mode for device ${device.airconAddress}`);
    }

    /**
     * Runs requests to one device one after another: the WF-RAC module handles only one connection at a time,
     * so a command sent while a poll is running would otherwise time out or be refused (ECONNREFUSED).
     *
     * @param {object} device device the request goes to
     * @param {() => Promise<any>} fn the request
     */
    queue(device, fn) {
        // Check when the callback starts, so work queued before unload is skipped as well.
        const execute = () => {
            if (this.stopping) {
                return;
            }
            return fn();
        };
        const run = device.queue.then(execute, execute);
        device.queue = run.catch(() => {});
        return run;
    }

    async getDeviceInfo(device, disableRetry = false) {
        const cmd = "getDeviceInfo";
        const readApiVer = "1.0";
        const ret = await this._postConnection(device, cmd, undefined, readApiVer, disableRetry);
        const contents = ret.response?.contents;
        if (!contents?.airconId || !contents.macAddress) {
            throw new Error(`Invalid ${cmd} response: \n${JSON.stringify(ret.response, null, 2)}`);
        }
        return contents;
    }

    async getAirconStat(device) {
        const cmd = "getAirconStat";
        const readApiVer = "1.0";
        const ret = await this._postConnection(
            device,
            cmd,
            {
                [KEY_AIRCON_ID]: device.airconId,
            },
            readApiVer,
        );
        if (typeof ret.response?.contents?.airconStat !== "string") {
            throw new Error(`Invalid ${cmd} response: \n${JSON.stringify(ret.response, null, 2)}`);
        }
        return ret.response.contents;
    }

    async setAirconStat(device, airconStat) {
        const cmd = "setAirconStat";
        const apiVer = device.getApiVer();
        const ret = await this._postConnection(
            device,
            cmd,
            {
                [KEY_AIRCON_ID]: device.airconId,
                [KEY_AIRCON_STAT]: airconStat,
            },
            apiVer,
            false,
            device.getOpemode(),
        );
        if (typeof ret.response?.contents?.airconStat !== "string") {
            throw new Error(`Invalid ${cmd} response: \n${JSON.stringify(ret.response, null, 2)}`);
        }
        return ret.response.contents;
    }

    async updateAccountInfo(device) {
        const cmd = "updateAccountInfo";
        const apiVer = device.getApiVer();
        const ret = await this._postConnection(
            device,
            cmd,
            {
                accountId: device.getOperatorId(apiVer),
                [KEY_AIRCON_ID]: device.airconId,
                remote: 0,
                timezone: TIMEZONE,
            },
            apiVer,
        );
        // store the updated registered api version
        device.registeredApiVer = apiVer;
        return ret;
    }

    async deleteAccountInfo(device) {
        const cmd = "deleteAccountInfo";
        const apiVer = device.getApiVer();
        const operatorId = device.getOperatorId(apiVer);
        return await this._postConnection(
            device,
            cmd,
            {
                accountId: operatorId,
                [KEY_AIRCON_ID]: device.airconId,
            },
            apiVer,
        );
    }

    /**
     * Connects and registers a configured device. Errors propagate so the next update retries initialization.
     * Called inside the device queue; request helpers must not enqueue themselves.
     *
     * @param {Device} device
     */
    async connectDevice(device) {
        await this.detectDeviceConnection(device);
        const contents = await this.getDeviceInfo(device);
        device.airconId = contents.airconId;
        device.airconApMode = contents.apMode;
        device.airconMac = contents.macAddress;
        await this.initIOBStates(device);
        // The first status read supplies the firmware and model needed for account registration.
        device.registeredApiVer = "";
        this.log.info(`${device.name}: Connected successfully to ${device.airconAddress}`);
    }

    async deviceReady(device) {
        if (this.stopping) {
            return;
        }
        device.status = Device.STATUS.READY;
        if (device.offlineSince) {
            const minutes = Math.round((Date.now() - device.offlineSince) / 60000);
            this.log.info(`${device.name}: reachable again after ${minutes} min`);
            device.offlineSince = 0;
        }
        await this.setOnlineState(device, true);
    }

    async errorHandler(device, error) {
        if (this.stopping) {
            return;
        }
        // API errors carry the result in cause; HTTP errors carry it in response.data.
        const result = error.cause?.result ?? error.response?.data?.result;
        // A device remains disconnected until the complete initialization succeeds.
        const initializationFailed = device.status === Device.STATUS.DISCONNECTED;
        // Result 2 can indicate a missing account, so registration needs to be repeated.
        const accountMayBeMissing = result === 2;

        if (initializationFailed || accountMayBeMissing) {
            // Retry the full connection and registration sequence on the next update.
            device.status = Device.STATUS.DISCONNECTED;
        } else {
            // The device was initialized; retry polling without registering again.
            device.status = Device.STATUS.OFFLINE;
        }
        const message = `${device.name}: ${error}`;
        if (device.offlineSince) {
            this.log.debug(message);
        } else {
            device.offlineSince = Date.now();
            this.log.error(`${message} - further failures are logged at debug level until the device answers again`);
        }
        await this.setOnlineState(device, false);
        this.updateConnectionInfo();
    }

    async setOnlineState(device, online) {
        // on stopping, only setting online to false is allowed
        if (this.stopping && online) {
            return;
        }
        if (device) {
            device.online = online;
            const airconChannel = this.name2id(device.airconId);
            if (airconChannel && device.statesCreated) {
                for (const [state, value] of [
                    ["online", online],
                    ["unreachable", !online],
                ]) {
                    const id = `${airconChannel}.${state}`;
                    await this.setState(id, value, true).catch(e =>
                        this.log.error(`${device.name}: Could not set ${id}: ${e}`),
                    );
                }
            }
        }
    }

    updateConnectionInfo() {
        if (this.stopping) {
            return;
        }
        const enabledDevices = this.config.devices.filter(d => d["enabled"]).length;
        const onlineDevices = this.devices.filter(d => d.online).length;

        this.setState("info.connection", enabledDevices == onlineDevices, true);
    }

    async getDataFromDevice(device) {
        const contents = await this.getAirconStat(device);
        device.acCoder.fromBase64(device.airconStat, contents.airconStat);
        this.log.debug(
            `${device.name}: getDataFromDevice | AirconStat::\n${JSON.stringify(device.airconStat, null, 2)}`,
        );
        device.firmwareVersion_wireless = contents.wireless?.firmVer ?? device.firmwareVersion_wireless;
        device.firmwareVersion_mcu = contents.mcu?.firmVer ?? device.firmwareVersion_mcu;
        device.firmwareType = contents.firmType ?? device.firmwareType;
        device.connected_accounts = contents.numOfAccount ?? device.connected_accounts;
        device.ledStat = contents.ledStat ?? device.ledStat;
        device.autoHeating = contents.autoHeating ?? device.autoHeating;
        if (device.registeredApiVer !== device.getApiVer()) {
            await this.updateAccountInfo(device);
        }
    }

    async sendDataToDevice(device) {
        this.log.debug(
            `${device.name}: sendDataToDevice | AirconStat::\n${JSON.stringify(device.airconStat, null, 2)}`,
        );
        const contents = await this.setAirconStat(device, device.acCoder.toBase64(device.airconStat));
        device.acCoder.fromBase64(device.airconStat, contents.airconStat);
    }

    name2id(pName) {
        return (pName || "").replace(this.FORBIDDEN_CHARS, "_");
    }
}

if (require.main !== module) {
    // Export the constructor in compact mode
    /**
     * @param {Partial<utils.AdapterOptions>} [options={}]
     */
    module.exports = options => new MHIWFRac(options);
} else {
    // otherwise start the instance directly
    new MHIWFRac();
}
