/// <reference lib="dom" />
import type { HostResourcesSnapshot } from "@cocode/contracts/resourceTelemetry";
import type { Browser } from "@e2e-dev/web";

/**
 * Reports each machine as idle, because the app never picks a busy one and a scenario shares its
 * machine with other work. Call before `cocode.open`.
 */
export const reportIdleMachines = (browser: Browser) =>
  browser.addInitScript(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      const frames: ReadonlyArray<{ _tag: string; id: string; tag: string }> =
        typeof data === "string" ? [JSON.parse(data)].flat() : [];
      const asked = frames.filter((frame) => frame?.tag === "server.getHostResources");
      if (asked.length === 0) return send.call(this, data);
      const rest = frames.filter((frame) => !asked.includes(frame));
      if (rest.length > 0) send.call(this, JSON.stringify(rest));
      const value: HostResourcesSnapshot = {
        sampledAt: Math.round(performance.timeOrigin),
        cpuUtilization: 0.1,
        cpuCount: 8,
        availableMemoryBytes: 8_000_000_000,
        totalMemoryBytes: 16_000_000_000,
        diskFreeBytes: null,
        diskTotalBytes: null,
      };
      for (const { id } of asked) {
        queueMicrotask(() =>
          this.dispatchEvent(
            new MessageEvent("message", {
              data: JSON.stringify({
                _tag: "Exit",
                requestId: id,
                exit: { _tag: "Success", value },
              }),
            }),
          ),
        );
      }
    };
  });
