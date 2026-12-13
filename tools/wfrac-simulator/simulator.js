"use strict";

const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");
const { once } = require("node:events");
const { setTimeout: wait } = require("node:timers/promises");
const profiles = require("./profiles.json");
const protocol = require("./protocol.js");

async function readJson(request) {
    let body = "";
    for await (const chunk of request) {
        body += chunk;
        if (Buffer.byteLength(body) > 65536) {
            throw new Error("Request exceeds 64 KiB");
        }
    }
    const value = JSON.parse(body || "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("Expected a JSON object");
    }
    return value;
}

function send(response, status, value) {
    response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(value));
}

class Simulator {
    constructor(options = {}) {
        this.host = options.host ?? "127.0.0.1";
        this.devicePort = options.devicePort ?? 51443;
        this.controlPort = options.controlPort ?? 8080;
        this.mac = options.mac ?? "020000000001";
        if (!/^[a-fA-F0-9]{12}$/.test(this.mac)) {
            throw new Error("MAC must be 12 hex characters without separators");
        }
        this.profileName = options.profile ?? "https-v1";
        if (!Object.hasOwn(profiles, this.profileName)) {
            throw new Error("Unknown firmware profile");
        }
        this.profile = profiles[this.profileName];
        this.state = protocol.initialState();
        this.availability = "online";
        this.accounts = new Set();
        this.requests = [];
        this.sequence = 0;
        this.expires = 0;
        this.writer = "";
        this.lockSeconds = 60;
        this.nextResult = null;
        this.nextResponseDelayMs = 0;
        this.requestGapMs = options.requestGapMs ?? 1000;
        this.requestQueue = Promise.resolve();
        this.nextRequestAt = 0;
        this.sockets = new Set();
        this.server = null;
        this.timers = new Set();
        this.lastScenarioError = "";
        // Serialize control mutations so simultaneous dashboard/scenario actions cannot race listeners.
        this.controlQueue = Promise.resolve();
        this.controlServer = http.createServer((request, response) => {
            this.controlRequest(request, response).catch(error => send(response, 400, { error: error.message }));
        });
    }

    snapshot() {
        return {
            mac: this.mac,
            profile: this.profileName,
            firmware: this.profile,
            availability: this.availability,
            state: this.state,
            accounts: [...this.accounts],
            expires: this.expires,
            writer: this.writer,
            lockSeconds: this.lockSeconds,
            nextResult: this.nextResult,
            nextResponseDelayMs: this.nextResponseDelayMs,
            requestGapMs: this.requestGapMs,
            requests: this.requests,
            profiles,
            devicePort: this.devicePort,
            lastScenarioError: this.lastScenarioError,
        };
    }

    async start() {
        await this.listenDevice();
        try {
            this.controlServer.listen(this.controlPort, this.host);
            await once(this.controlServer, "listening");
            const address = this.controlServer.address();
            if (address && typeof address !== "string") {
                this.controlPort = address.port;
            }
        } catch (error) {
            await this.closeDevice();
            throw error;
        }
        return this;
    }

    async listenDevice() {
        if (this.availability === "refused") {
            return;
        }
        const handler = (request, response) => {
            this.deviceRequest(request, response).catch(error => {
                send(response, 400, { apiVer: "1.0", result: 2, contents: {}, error: error.message });
            });
        };
        this.server =
            this.profile.transport === "https"
                ? https.createServer(
                      {
                          key: fs.readFileSync(path.join(__dirname, "certs/dev-key.pem")),
                          cert: fs.readFileSync(path.join(__dirname, "certs/dev-cert.pem")),
                      },
                      handler,
                  )
                : http.createServer(handler);
        this.server.on("connection", socket => {
            this.sockets.add(socket);
            socket.on("close", () => this.sockets.delete(socket));
        });
        this.server.listen(this.devicePort, this.host);
        await once(this.server, "listening");
        const address = this.server.address();
        if (address && typeof address !== "string") {
            this.devicePort = address.port;
        }
    }

    async closeDevice() {
        const server = this.server;
        this.server = null;
        if (!server || !server.listening) {
            return;
        }
        for (const socket of this.sockets) {
            socket.destroy();
        }
        await new Promise((resolve, reject) => server.close(error => (error ? reject(error) : resolve(undefined))));
    }

    async stop() {
        this.cancelScenario();
        await this.controlQueue;
        await this.closeDevice();
        if (this.controlServer.listening) {
            this.controlServer.closeAllConnections();
            await new Promise(resolve => this.controlServer.close(() => resolve(undefined)));
        }
    }

    cancelScenario() {
        for (const timer of this.timers) {
            clearTimeout(timer);
        }
        this.timers.clear();
    }

    async controlRequest(request, response) {
        if (request.method === "GET" && request.url === "/") {
            response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
            response.end(fs.readFileSync(path.join(__dirname, "public/index.html")));
        } else if (request.method === "GET" && request.url === "/api/status") {
            send(response, 200, this.snapshot());
        } else if (request.method === "POST" && request.url === "/api/control") {
            const patch = await readJson(request);
            await this.control(patch);
            send(response, 200, this.snapshot());
        } else if (request.method === "POST" && request.url === "/api/scenario") {
            const { steps } = await readJson(request);
            this.schedule(steps);
            send(response, 200, { scheduled: steps.length });
        } else if (request.method === "DELETE" && request.url === "/api/scenario") {
            this.cancelScenario();
            send(response, 200, { scheduled: 0 });
        } else {
            send(response, 404, { error: "Unknown endpoint" });
        }
    }

    validateControl(patch) {
        const allowed = [
            "profile",
            "availability",
            "state",
            "nextResult",
            "nextResponseDelayMs",
            "lockSeconds",
            "clearAccounts",
            "clearLog",
        ];
        if (Object.keys(patch).some(key => !allowed.includes(key))) {
            throw new Error("Unknown control field");
        }
        if (patch.profile !== undefined && !Object.hasOwn(profiles, patch.profile)) {
            throw new Error("Unknown profile");
        }
        if (patch.availability !== undefined && !["online", "refused", "timeout"].includes(patch.availability)) {
            throw new Error("Unknown availability mode");
        }
        if (patch.state !== undefined) {
            if (!patch.state || typeof patch.state !== "object" || Array.isArray(patch.state)) {
                throw new Error("Invalid state");
            }
            protocol.validateState(patch.state);
        }
        for (const key of ["nextResult", "lockSeconds"]) {
            if (
                patch[key] !== undefined &&
                !(key === "nextResult" && patch[key] === null) &&
                (!Number.isInteger(patch[key]) || patch[key] < 0 || patch[key] > 3600)
            ) {
                throw new Error(`Invalid ${key}`);
            }
        }
        for (const key of ["clearAccounts", "clearLog"]) {
            if (patch[key] !== undefined && typeof patch[key] !== "boolean") {
                throw new Error(`Invalid ${key}`);
            }
        }
        if (
            patch.nextResponseDelayMs !== undefined &&
            (!Number.isInteger(patch.nextResponseDelayMs) ||
                patch.nextResponseDelayMs < 0 ||
                patch.nextResponseDelayMs > 120000)
        ) {
            throw new Error("nextResponseDelayMs must be an integer between 0 and 120000");
        }
    }

    control(patch) {
        const run = this.controlQueue.then(async () => {
            this.validateControl(patch);
            const restart = patch.profile !== undefined || patch.availability !== undefined;
            if (restart) {
                await this.closeDevice();
            }
            if (patch.profile !== undefined) {
                this.profileName = patch.profile;
                this.profile = profiles[patch.profile];
                // Firmware changes keep the identity and accounts, but reboot clears the write lock.
                this.expires = 0;
                this.writer = "";
            }
            if (patch.availability !== undefined) {
                this.availability = patch.availability;
            }
            if (patch.state) {
                Object.assign(this.state, patch.state);
            }
            if (patch.lockSeconds !== undefined) {
                this.lockSeconds = patch.lockSeconds;
            }
            if (patch.nextResult !== undefined) {
                this.nextResult = patch.nextResult;
            }
            if (patch.nextResponseDelayMs !== undefined) {
                this.nextResponseDelayMs = patch.nextResponseDelayMs;
            }
            if (patch.clearAccounts) {
                this.accounts.clear();
            }
            if (patch.clearLog) {
                this.requests = [];
            }
            if (restart) {
                await this.listenDevice();
            }
        });
        this.controlQueue = run.catch(() => {});
        return run;
    }

    schedule(steps) {
        if (!Array.isArray(steps) || steps.length > 100) {
            throw new Error("Expected up to 100 scenario steps");
        }
        for (const step of steps) {
            if (!step || !Number.isFinite(step.afterMs) || step.afterMs < 0 || step.afterMs > 86400000) {
                throw new Error("Each step needs afterMs between 0 and 86400000");
            }
            if (!step.control || typeof step.control !== "object") {
                throw new Error("Each step needs control");
            }
            this.validateControl(step.control);
        }
        this.cancelScenario();
        this.lastScenarioError = "";
        for (const step of steps) {
            const timer = setTimeout(() => {
                this.timers.delete(timer);
                this.control(step.control).catch(error => {
                    this.lastScenarioError = error.message;
                });
            }, step.afterMs);
            this.timers.add(timer);
        }
    }

    async deviceRequest(request, response) {
        if (request.method !== "POST" || !request.url?.startsWith("/beaver/command/")) {
            send(response, 404, { result: 2 });
            return;
        }
        const body = await readJson(request);
        const command = request.url.slice("/beaver/command/".length);
        const entry = {
            id: ++this.sequence,
            time: new Date().toISOString(),
            request: body,
            result: null,
            responseDelayMs: 0,
            delivered: false,
            startedAt: "",
            finishedAt: "",
        };
        this.requests.push(entry);
        if (this.requests.length > 200) {
            this.requests.shift();
        }
        const controller = new AbortController();
        const abort = () => controller.abort();
        response.once("close", abort);
        const execute = async () => {
            try {
                controller.signal.throwIfAborted();
                const remaining = this.nextRequestAt - performance.now();
                if (remaining > 0) {
                    await wait(remaining, undefined, { signal: controller.signal });
                }
                controller.signal.throwIfAborted();
                entry.startedAt = new Date().toISOString();
                try {
                    await this.respondDevice(command, body, response, entry);
                } finally {
                    entry.finishedAt = new Date().toISOString();
                    this.nextRequestAt = performance.now() + this.requestGapMs;
                }
            } catch (error) {
                if (!controller.signal.aborted) {
                    throw error;
                }
            } finally {
                response.off("close", abort);
            }
        };
        const run = this.requestQueue.then(execute, execute);
        this.requestQueue = run.catch(() => {});
        await run;
    }

    async respondDevice(command, body, response, entry) {
        if (this.availability === "timeout") {
            await once(response, "close");
            return;
        } // Hold until the client's timeout or a control change closes it.
        const result =
            this.nextResult === null ? this.execute(command, body) : { result: this.nextResult, contents: {} };
        this.nextResult = null;
        entry.result = result.result;
        const delay = this.nextResponseDelayMs;
        this.nextResponseDelayMs = 0;
        entry.responseDelayMs = delay;
        // Apply the command first: a client timeout does not imply the write failed.
        if (delay > 0 && !response.destroyed) {
            await new Promise(resolve => {
                const done = () => {
                    clearTimeout(timer);
                    response.off("close", done);
                    resolve(undefined);
                };
                const timer = setTimeout(done, delay);
                response.once("close", done);
            });
        }
        if (response.destroyed) {
            return;
        }
        entry.delivered = true;
        send(response, 200, { apiVer: "1.0", command, ...result });
    }

    statusContents() {
        return {
            airconId: this.mac,
            airconStat: protocol.encode(this.state, this.profile.model),
            firmType: this.profile.firmType,
            wireless: { firmVer: this.profile.wireless },
            mcu: { firmVer: this.profile.mcu },
            numOfAccount: this.accounts.size,
            remoteList: [null],
            updatedBy: this.writer ? "local" : "",
            expires: this.expires,
            ledStat: 1,
            autoHeating: 0,
            timezone: "Europe/Berlin",
        };
    }

    execute(command, body) {
        const fail = result => ({ result, contents: {} });
        const ok = contents => ({ result: 0, contents });
        if (
            body.command !== command ||
            ["apiVer", "operatorId", "deviceId"].some(key => typeof body[key] !== "string") ||
            typeof body.timestamp !== "number" ||
            !Number.isFinite(body.timestamp) ||
            body.timestamp === 0
        ) {
            return fail(2);
        }
        if (command === "getDeviceInfo") {
            return ok({ airconId: this.mac, macAddress: this.mac, apMode: 0 });
        }
        const contents = body.contents;
        if (!contents || contents.airconId !== this.mac) {
            return fail(2);
        }
        if (command === "getAirconStat") {
            return ok(this.statusContents());
        }
        if (!["setAirconStat", "updateAccountInfo", "deleteAccountInfo"].includes(command)) {
            return fail(2);
        }
        if (this.profile.writeApi === "2.0") {
            if (body.apiVer !== "2.0") {
                return fail(this.profileName === "https-v2" && command === "setAirconStat" ? 2 : 20);
            }
            if (body.operatorId !== this.mac) {
                return fail(2);
            }
            if (command !== "setAirconStat" && contents.accountId !== this.mac) {
                return fail(2);
            }
            if (command === "setAirconStat" && body.opemode !== 0) {
                return fail(2);
            }
        }
        if (command === "updateAccountInfo") {
            if (
                typeof contents.accountId !== "string" ||
                !contents.accountId ||
                contents.remote !== 0 ||
                typeof contents.timezone !== "string"
            ) {
                return fail(2);
            }
            // Full-table refusal code is a simulator convention, not a verified firmware mapping.
            if (this.profile.writeApi === "1.0" && !this.accounts.has(contents.accountId) && this.accounts.size >= 4) {
                return fail(2);
            }
            this.accounts.add(contents.accountId);
            return ok({});
        }
        if (command === "deleteAccountInfo") {
            if (typeof contents.accountId !== "string" || !contents.accountId) {
                return fail(2);
            }
            this.accounts.delete(contents.accountId);
            return ok({});
        }
        if (!this.accounts.has(body.operatorId) && !(this.profile.writeApi === "1.0" && body.operatorId === "aws")) {
            return fail(2);
        }
        if (this.lockSeconds > 0 && this.writer && this.writer !== body.deviceId && this.expires >= body.timestamp) {
            return fail(12);
        }
        try {
            const next = protocol.applyCommand({ ...this.state }, contents.airconStat);
            protocol.validateState(next);
            this.state = next;
        } catch {
            return fail(2);
        }
        this.writer = body.deviceId;
        this.expires =
            body.timestamp + (this.profile.writeApi === "2.0" ? Math.min(1, this.lockSeconds) : this.lockSeconds);
        return ok(this.statusContents());
    }
}

module.exports = { Simulator };

if (require.main === module) {
    const simulator = new Simulator({
        host: process.env.SIM_HOST ?? "127.0.0.1",
        profile: process.env.SIM_PROFILE ?? "https-v1",
        mac: process.env.SIM_MAC ?? "020000000001",
        devicePort: Number(process.env.SIM_DEVICE_PORT ?? 51443),
        controlPort: Number(process.env.SIM_CONTROL_PORT ?? 8080),
    });
    simulator
        .start()
        .then(() => {
            process.stdout.write(
                `WF-RAC ${simulator.profileName}: ${simulator.profile.transport}://localhost:${simulator.devicePort}\nControls: http://localhost:${simulator.controlPort}\n`,
            );
        })
        .catch(error => {
            process.stderr.write(`${error.stack}\n`);
            process.exitCode = 1;
        });
    for (const signal of ["SIGTERM", "SIGINT"]) {
        process.once(signal, () =>
            simulator.stop().catch(error => {
                process.stderr.write(`${error}\n`);
                process.exitCode = 1;
            }),
        );
    }
}
