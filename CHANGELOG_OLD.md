# Older changes
## 2.3.1 (2026-12-06)
* (copilot) Detect WF-RAC firmware that requires account API V2
* (copilot) Send V2 writes and account registration using the unit MAC; keep reads and older firmware on V1
* (copilot) Improve state ID handling and API response error reporting

## 2.1.4 (2025-04-27)
* (hacki11) Use sanitized ID to check if online state can be modified

## 2.1.3 (2025-04-10)
* (hacki11) Add Dev Container
* (hacki11) Fix: Use only enabled devices for adapter connection indicator

## 2.1.2 (2025-03-31)
* (hacki11) Fix review findings

## 2.1.1 (2025-03-13)
* (hacki11) Migrate to eslint9

## 2.1.0 (2025-03-11)
* (hacki11) Add `online` datapoint representing the reachability of each device
* (hacki11) Workaround the built-in hourly reboot of the WF-RAC module

## 2.0.0 (2025-03-09)
* (hacki11) Bring Adapter Stable
* (hacki11) Support multiple devices
* (hacki11) Fix Read Operation Mode 'Auto'
* (hacki11) Set `info.connection` to `false` when adpater is unloading

## 1.0.2
* (wolkeSoftware) made Entrust (3D Auto) changeable

## 1.0.1
* (wolkeSoftware) initial release
