#!/bin/bash

set -e

iob object set system.adapter.mhi-wfrac.0 native.interval=10
iob object set system.adapter.mhi-wfrac.0 'native.devices=[{"name":"Device1"},{"name":"Device2"},{"name":"Device3"},{"name":"Simulator Legacy"},{"name":"Simulator V2"},{"name":"Simulator ZT"}]'

iob object set system.adapter.mhi-wfrac.0 native.devices[0].ip=192.168.1.41
iob object set system.adapter.mhi-wfrac.0 native.devices[0].enabled=true

iob object set system.adapter.mhi-wfrac.0 native.devices[1].ip=192.168.1.42
iob object set system.adapter.mhi-wfrac.0 native.devices[1].enabled=false

iob object set system.adapter.mhi-wfrac.0 native.devices[2].ip=192.168.1.43
iob object set system.adapter.mhi-wfrac.0 native.devices[2].enabled=true

# Optional simulator services must be started separately with the simulator Compose profile.
iob object set system.adapter.mhi-wfrac.0 native.devices[3].ip=wfrac-legacy
iob object set system.adapter.mhi-wfrac.0 native.devices[3].enabled=true

iob object set system.adapter.mhi-wfrac.0 native.devices[4].ip=wfrac-v2
iob object set system.adapter.mhi-wfrac.0 native.devices[4].enabled=true

iob object set system.adapter.mhi-wfrac.0 native.devices[5].ip=wfrac-zt
iob object set system.adapter.mhi-wfrac.0 native.devices[5].enabled=true
