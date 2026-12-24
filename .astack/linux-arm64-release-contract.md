# Linux arm64 release contract

Node's own builder makes the Linux arm64 program of the CLI archive, so that native packages load from it. A program that does not fit 64 KiB pages never reaches a release. [criterion:RELEASE-LINUX-ARM64]

Each scenario of the routing benchmark is a test with its own time limit. [criterion:ROUTING-SCENARIOS]

The desktop packaging caches the server also when the bundler writes more than one `server-` file. [criterion:RELEASE-SERVER-CACHE]
