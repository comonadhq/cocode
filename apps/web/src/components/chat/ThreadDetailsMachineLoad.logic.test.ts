import { HostResourcesSnapshot } from "@cocode/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { summarizeHostStorage } from "./ThreadDetailsMachineLoad.logic";

const decodeSnapshot = Schema.decodeUnknownSync(HostResourcesSnapshot);
const host = {
  sampledAt: 1,
  cpuUtilization: null,
  cpuCount: 2,
  availableMemoryBytes: 10,
  totalMemoryBytes: 20,
};

describe("summarizeHostStorage", () => {
  it("keeps the primary gauge for older peers without a disk list", () => {
    const snapshot = decodeSnapshot({ ...host, diskFreeBytes: 12, diskTotalBytes: 80 });
    expect(summarizeHostStorage(snapshot)).toEqual({
      primary: { freeBytes: 12, usedBytes: 68, totalBytes: 80, usedPercent: 85 },
      primarySource: "cocode",
      disks: [],
      totalAllBytes: 0,
      freeAllBytes: 0,
      usedAllBytes: 0,
      allUsedPercent: 0,
    });
  });

  it("keeps primary pressure separate from totals across local disks", () => {
    const system = { mount: "c:\\", freeBytes: 5, totalBytes: 100, isCoCodeStorage: true };
    const data = { mount: "D:\\", freeBytes: 195, totalBytes: 400 };
    const disks = [{ ...system, label: "System" }, data];
    const snapshot = decodeSnapshot({ ...host, diskFreeBytes: 5, diskTotalBytes: 100, disks });
    const summary = {
      primary: { freeBytes: 5, usedBytes: 95, totalBytes: 100, usedPercent: 95 },
      primarySource: "cocode",
      disks: [
        { ...system, displayName: "System (C:)", usedBytes: 95, usedPercent: 95 },
        { ...data, displayName: "D:", usedBytes: 205, usedPercent: 51, isCoCodeStorage: false },
      ],
      totalAllBytes: 500,
      freeAllBytes: 200,
      usedAllBytes: 300,
      allUsedPercent: 60,
    };
    expect(summarizeHostStorage(snapshot)).toEqual(summary);
    expect(summarizeHostStorage({ diskFreeBytes: null, diskTotalBytes: null, disks })).toEqual({
      ...summary,
      primary: { freeBytes: 200, usedBytes: 300, totalBytes: 500, usedPercent: 60 },
      primarySource: "disks",
    });
  });

  it("omits unknown disks and limits reported free space to capacity", () => {
    const empty = { mount: "/empty", freeBytes: 0, totalBytes: 0 };
    expect(summarizeHostStorage({})).toBeNull();
    expect(
      summarizeHostStorage({ diskTotalBytes: 0, diskFreeBytes: 0, disks: [empty] }),
    ).toBeNull();
    const summary = summarizeHostStorage({
      disks: [empty, { mount: "/", freeBytes: 101, totalBytes: 100 }],
    });
    expect(summary?.primary).toEqual({
      freeBytes: 100,
      usedBytes: 0,
      totalBytes: 100,
      usedPercent: 0,
    });
    expect(summary?.disks.map((disk) => disk.displayName)).toEqual(["/"]);
  });
});
