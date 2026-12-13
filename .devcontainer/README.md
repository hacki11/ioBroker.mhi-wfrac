# Devcontainer readme
This directory allows you to develop your adapter in a dedicated Docker container. To get started and for requirements, please read the getting started section at https://code.visualstudio.com/docs/remote/containers#_getting-started

Once you're done with that, VSCode will prompt you to reopen the adapter directory in a container.
## WF-RAC simulator

Three simulated units start automatically alongside ioBroker. Their dashboards
appear in VS Code's Ports tab as `wfrac-legacy` (8181), `wfrac-v2` (8182), and
`wfrac-zt` (8183).

See [the simulator guide](../tools/wfrac-simulator/README.md) for startup commands,
firmware profiles, dashboards, and offline/firmware-upgrade scenarios.
