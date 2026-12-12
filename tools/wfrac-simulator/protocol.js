"use strict";

// Standalone frame handling: do not use the adapter's coder or firmware detection here.
// Baseline status fixture also used by main.test.js (025/200, 24 C target).
const FIXTURE = "AAern7D/AAAAAAATigAAAAAAAf////+fK4EECRcwnAAAiAIAAwAAAAAAAAOAIJz/gBDo/5QQBgCLOQ==";
const MODES = [0, 8, 16, 12, 4];
const FANS = [7, 0, 1, 2, 6];

function crc16(bytes) {
    let crc = 0xffff;
    for (const byte of bytes) {
        crc ^= byte << 8;
        for (let bit = 0; bit < 8; bit++) {
            crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
        }
    }
    return crc;
}

function block(data) {
    const result = Buffer.alloc(data.length + 2);
    data.copy(result);
    result.writeUInt16LE(crc16(data), data.length);
    return result;
}

function parse(encoded) {
    if (typeof encoded !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
        throw new Error("Invalid base64 frame");
    }
    const bytes = Buffer.from(encoded, "base64");
    const blocks = [];
    let offset = 0;
    for (let index = 0; index < 2; index++) {
        if (offset + 21 > bytes.length) {
            throw new Error("Truncated frame");
        }
        const length = 21 + bytes[offset + 18] * 4;
        if (offset + length > bytes.length) {
            throw new Error("Truncated segments");
        }
        const data = bytes.subarray(offset, offset + length - 2);
        if (crc16(data) !== bytes.readUInt16LE(offset + length - 2)) {
            throw new Error("Invalid CRC");
        }
        blocks.push(Buffer.from(data));
        offset += length;
    }
    if (offset !== bytes.length) {
        throw new Error("Trailing frame data");
    }
    return blocks;
}

// The historical test fixture has a stale receive CRC; use its payload only and
// calculate fresh CRCs for every generated response.
const fixtureBytes = Buffer.from(FIXTURE, "base64");
const baseline = [fixtureBytes.subarray(0, 23), fixtureBytes.subarray(25, 56)];

function initialState() {
    return { power: false, mode: 0, targetTemperature: 24, fanSpeed: 0, swingUD: 0, swingLR: 0 };
}

function encode(state, model) {
    const command = Buffer.from(baseline[0]);
    const receive = Buffer.from(baseline[1]);
    command[0] = model;
    receive[0] = model;
    receive[2] = (state.power ? 1 : 0) | MODES[state.mode] | (state.swingUD === 0 ? 64 : 0);
    receive[3] = FANS[state.fanSpeed] | (state.swingUD === 0 ? 0 : (state.swingUD - 1) << 4);
    receive[4] = Math.round(state.targetTemperature * 2);
    receive[11] = state.swingLR === 0 ? 0 : state.swingLR - 1;
    receive[12] = (receive[12] & ~3) | (state.swingLR === 0 ? 1 : 2);
    return Buffer.concat([block(command), block(receive)]).toString("base64");
}

function applyCommand(state, encoded) {
    const [command] = parse(encoded);
    // Apply command bits, not the echoed receive block sent by the client.
    if (command[2] & 2) {
        state.power = Boolean(command[2] & 1);
    }
    if (command[2] & 32) {
        state.mode = MODES.indexOf(command[2] & 28);
    }
    if (command[3] & 8) {
        state.fanSpeed = FANS.indexOf(command[3] & 7);
    }
    if (command[4] & 128) {
        state.targetTemperature = (command[4] & 127) / 2;
    }
    if (command[2] & 128) {
        state.swingUD = command[2] & 64 ? 0 : ((command[3] >> 4) & 3) + 1;
    }
    if (command[11] & 16) {
        state.swingLR = (command[12] & 3) === 3 ? 0 : (command[11] & 7) + 1;
    }
    return state;
}

function validateState(patch) {
    const ranges = { mode: [0, 4], targetTemperature: [16, 30], fanSpeed: [0, 4], swingUD: [0, 4], swingLR: [0, 7] };
    for (const [key, value] of Object.entries(patch)) {
        if (key === "power" && typeof value === "boolean") {
            continue;
        }
        const range = Object.hasOwn(ranges, key) ? ranges[key] : undefined;
        if (!range || typeof value !== "number" || !Number.isFinite(value) || value < range[0] || value > range[1]) {
            throw new Error(`Invalid state field: ${key}`);
        }
        if (key !== "targetTemperature" && !Number.isInteger(value)) {
            throw new Error(`Invalid integer: ${key}`);
        }
        if (key === "targetTemperature" && value * 2 !== Math.round(value * 2)) {
            throw new Error("Use 0.5 C steps");
        }
    }
}

module.exports = { initialState, encode, applyCommand, validateState, crc16, parse };
