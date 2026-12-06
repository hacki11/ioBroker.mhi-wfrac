"use strict";

function firmwareNumber(value) {
    if (typeof value !== "string" || !/^\d+$/.test(value.trim())) {
        return undefined;
    }

    return Number(value.trim());
}

function usesAccountManagementV2(modelNoRaw, wirelessFirmware, mcuFirmware) {
    if (modelNoRaw === 3) {
        const wireless = firmwareNumber(wirelessFirmware);
        return wireless !== undefined && wireless >= 40;
    }

    const mcu = firmwareNumber(mcuFirmware);
    return mcu !== undefined && ((mcu >= 140 && mcu <= 199) || (mcu >= 220 && mcu <= 299));
}

module.exports = usesAccountManagementV2;
