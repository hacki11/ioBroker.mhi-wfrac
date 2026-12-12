"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { describe, it } = require("mocha");
const { Simulator } = require("./simulator.js");

// Exercise the actual dashboard script with a small DOM stub, without a browser dependency.
function dashboard() {
    const elements = new Map();
    const element = id => {
        if (!elements.has(id)) {
            elements.set(id, { value: "", textContent: "", oninput: () => {}, append: () => {} });
        }
        return elements.get(id);
    };
    const simulator = new Simulator({ profile: "https-v1" });
    const document = { getElementById: element, createElement: () => ({}), activeElement: null };
    const context = vm.createContext({
        document,
        setInterval: () => {},
        fetch: async (_url, options) => {
            if (options.body) {
                await simulator.control(JSON.parse(options.body));
            }
            return { ok: true, json: async () => simulator.snapshot() };
        },
    });
    const html = fs.readFileSync(path.join(__dirname, "public/index.html"), "utf8");
    const script = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(script);
    vm.runInContext(script[1], context);
    const refresh = () => vm.runInContext("refresh()", context);
    return { simulator, element, context, document, refresh };
}

describe("simulator dashboard synchronization", () => {
    it("reflects incoming power and target changes after every refresh", async () => {
        const { simulator, element, refresh } = dashboard();
        await refresh();
        assert.equal(element("power").value, "false");
        simulator.state.power = true;
        simulator.state.targetTemperature = 21.5;
        await refresh();
        assert.equal(element("power").value, "true");
        assert.equal(element("targetTemperature").value, "21.5");
        simulator.state.power = false;
        await refresh();
        assert.equal(element("power").value, "false");
    });

    it("preserves pending edits and resumes synchronization after applying them", async () => {
        const { simulator, element, context, refresh } = dashboard();
        await refresh();
        element("targetTemperature").value = "22";
        element("targetTemperature").oninput();
        simulator.state.targetTemperature = 20;
        simulator.state.power = true;
        await refresh();
        assert.equal(element("targetTemperature").value, "22");
        assert.equal(element("power").value, "true");
        await vm.runInContext("control({state: {targetTemperature: 22}})", context);
        assert.equal(simulator.state.targetTemperature, 22);
        simulator.state.targetTemperature = 23;
        await refresh();
        assert.equal(element("targetTemperature").value, "23");
    });
});
