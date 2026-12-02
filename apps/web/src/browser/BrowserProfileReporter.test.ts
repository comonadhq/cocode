import type { EnvironmentServerConfig } from "@cocode/client-runtime/connection";
import * as ClientRuntime from "@cocode/client-runtime/state/runtime";
import { DEFAULT_CLIENT_SETTINGS, EnvironmentId } from "@cocode/contracts";
import { AsyncResult } from "effect/reactivity";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const env = vi.hoisted(() => ({ isElectron: false }));
vi.mock("~/env", () => env);

import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { previewEnvironment } from "~/state/preview";

import {
  type ProfileReport,
  type ReportedProfiles,
  startBrowserProfileReporting,
  takeDueProfileReports,
} from "./BrowserProfileReporter";

const first = EnvironmentId.make("environment-1");
const second = EnvironmentId.make("environment-2");
const config = (label: string) => ({ label }) as unknown as EnvironmentServerConfig;
const input = (recordingFrameRate: number) =>
  ({ profiles: [], defaultProfileId: "default", recordingFrameRate }) as unknown as ProfileReport;

describe("takeDueProfileReports", () => {
  it("reports each environment once per config and input", () => {
    const reported: ReportedProfiles = new Map();
    const configA = config("a");
    const configB = config("b");
    const settings = input(10);
    const targets = new Map([
      [first, configA],
      [second, configB],
    ]);

    expect(takeDueProfileReports(reported, targets, settings)).toEqual([first, second]);
    expect(takeDueProfileReports(reported, new Map(targets), settings)).toEqual([]);

    const restarted = config("a-restarted");
    expect(
      takeDueProfileReports(
        reported,
        new Map([
          [first, restarted],
          [second, configB],
        ]),
        settings,
      ),
    ).toEqual([first]);
  });

  it("reports every target again when the profile settings change", () => {
    const reported: ReportedProfiles = new Map();
    const targets = new Map([
      [first, config("a")],
      [second, config("b")],
    ]);
    takeDueProfileReports(reported, targets, input(10));

    expect(takeDueProfileReports(reported, targets, input(30))).toEqual([first, second]);
  });

  it("reports an environment again once it becomes operable again", () => {
    const reported: ReportedProfiles = new Map();
    const configA = config("a");
    const settings = input(10);
    takeDueProfileReports(reported, new Map([[first, configA]]), settings);

    expect(takeDueProfileReports(reported, new Map(), settings)).toEqual([]);
    expect(takeDueProfileReports(reported, new Map([[first, configA]]), settings)).toEqual([first]);
  });
});

describe("startBrowserProfileReporting", () => {
  afterEach(() => {
    env.isElectron = false;
    vi.restoreAllMocks();
  });

  it("skips reporting in non-Electron web clients and reports in Electron", async () => {
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
      browserDefaultProfileId: "work",
    });
    vi.spyOn(appAtomRegistry, "get").mockReturnValue(
      new Map([[first, config("a")]]) as unknown as ReturnType<typeof appAtomRegistry.get>,
    );
    const runCommand = vi
      .spyOn(ClientRuntime, "runAtomCommand")
      .mockResolvedValue(AsyncResult.success(undefined));
    const refresh = vi.spyOn(appAtomRegistry, "refresh").mockImplementation(() => undefined);

    env.isElectron = false;
    const stopWeb = startBrowserProfileReporting();
    stopWeb();
    expect(runCommand).not.toHaveBeenCalled();

    env.isElectron = true;
    const stopDesktop = startBrowserProfileReporting();
    await Promise.resolve();
    expect(runCommand).toHaveBeenCalledOnce();
    expect(runCommand).toHaveBeenCalledWith(
      appAtomRegistry,
      previewEnvironment.reportProfiles,
      {
        environmentId: first,
        input: {
          profiles: [{ id: "work", name: "Work", kind: "persistent" }],
          defaultProfileId: "work",
          recordingFrameRate: DEFAULT_CLIENT_SETTINGS.browserRecordingFrameRate,
        },
      },
      { reportFailure: false },
    );
    expect(refresh).toHaveBeenCalledWith(
      previewEnvironment.listProfiles({ environmentId: first, input: {} }),
    );
    stopDesktop();
  });
});
