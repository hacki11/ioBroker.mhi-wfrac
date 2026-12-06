"use strict";

const assert = require("node:assert/strict");
const { describe, it } = require("mocha");
const usesAccountManagementV2 = require("./lib/AccountManagement.js");

describe("account management firmware detection", () => {
    it("detects V2 from the supported MCU firmware ranges", () => {
        assert.equal(usesAccountManagementV2(1, "033", "222"), true);
        assert.equal(usesAccountManagementV2(1, "033", "142"), true);
        assert.equal(usesAccountManagementV2(1, "033", "219"), false);
        assert.equal(usesAccountManagementV2(1, "033", "139"), false);
        assert.equal(usesAccountManagementV2(1, "033", "220"), true);
        assert.equal(usesAccountManagementV2(1, "033", "299"), true);
        assert.equal(usesAccountManagementV2(1, "033", "300"), false);
    });

    it("uses wireless firmware for ZT model 3", () => {
        assert.equal(usesAccountManagementV2(3, "040", "100"), true);
        assert.equal(usesAccountManagementV2(3, "039", "222"), false);
    });

    it("does not switch protocol when firmware is unknown", () => {
        assert.equal(usesAccountManagementV2(1, "unknown", "unknown"), false);
    });
});
