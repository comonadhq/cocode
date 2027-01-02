import { requirePresent } from "@cocode/shared/testing/requirePresent";
import type { AtomCommandResult } from "@cocode/client-runtime/state/runtime";
import * as Cause from "effect/Cause";
import * as ClientRuntime from "@cocode/client-runtime/state/runtime";
import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@cocode/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { previewEnvironment } from "~/state/preview";

import {
  dispatchDueProfileReports,
  type ProfileReport,
  type ReportedProfiles,
  startBrowserProfileReporting,
  takeDueProfileReports,
} from "./BrowserProfileReporter";

const first = EnvironmentId.make("environment-1");
const second = EnvironmentId.make("environment-2");
const input = (recordingFrameRate: number) =>
  ({ profiles: [], defaultProfileId: "default", recordingFrameRate }) as unknown as ProfileReport;

describe("takeDueProfileReports", () => {
  it("reports each environment once per session generation and input", () => {
    const reported: ReportedProfiles = new Map();
    const settings = input(10);
    const targets = new Map([
      [first, 1],
      [second, 1],
    ]);

    expect(
      takeDueProfileReports(reported, targets, settings).map((due) => due.environmentId),
    ).toEqual([first, second]);
    expect(takeDueProfileReports(reported, new Map(targets), settings)).toEqual([]);

    expect(
      takeDueProfileReports(
        reported,
        new Map([
          [first, 2],
          [second, 1],
        ]),
        settings,
      ).map((due) => due.environmentId),
    ).toEqual([first]);
  });

  it("retries after failure without letting a late older failure erase a newer success", async () => {
    const reported: ReportedProfiles = new Map();
    const targets = new Map([[first, 1]]);
    const initial = input(10);
    const updated = input(30);
    const pending: Array<PromiseWithResolvers<AtomCommandResult<unknown, unknown>>> = [];
    const sent: Array<{ readonly environmentId: EnvironmentId; readonly input: ProfileReport }> =
      [];
    const send = (environmentId: EnvironmentId, reportInput: ProfileReport) => {
      sent.push({ environmentId, input: reportInput });
      const deferred = Promise.withResolvers<AtomCommandResult<unknown, unknown>>();
      pending.push(deferred);
      return deferred.promise;
    };

    const firstRun = dispatchDueProfileReports(reported, targets, initial, send);
    expect(dispatchDueProfileReports(reported, targets, initial, send)).toEqual([]);
    expect(sent).toHaveLength(1);

    requirePresent(pending[0]).resolve(AsyncResult.failure(Cause.fail(new Error("transient"))));
    await Promise.all(firstRun);

    const retryRun = dispatchDueProfileReports(reported, targets, initial, send);
    expect(sent).toHaveLength(2);

    const updatedRun = dispatchDueProfileReports(reported, targets, updated, send);
    requirePresent(pending[2]).resolve(AsyncResult.success(undefined));
    await Promise.all(updatedRun);

    const revertedRun = dispatchDueProfileReports(reported, targets, initial, send);
    requirePresent(pending[3]).resolve(AsyncResult.success(undefined));
    await Promise.all(revertedRun);
    expect(sent).toHaveLength(4);

    requirePresent(pending[1]).resolve(AsyncResult.failure(Cause.fail(new Error("stale failure"))));
    await Promise.all(retryRun);

    expect(dispatchDueProfileReports(reported, targets, initial, send)).toEqual([]);
    expect(sent).toHaveLength(4);
  });

  it("skips reports that are equal by content and reports any change", () => {
    const reported: ReportedProfiles = new Map();
    const targets = new Map([[first, 1]]);
    const work = { id: "work", name: "Work", kind: "persistent" } as const;
    const personal = { id: "personal", name: "Personal", kind: "incognito" } as const;
    const report = (profiles: ProfileReport["profiles"]): ProfileReport => ({
      profiles,
      defaultProfileId: "default",
      recordingFrameRate: 30,
      defaultViewport: { _tag: "fill" },
    });

    expect(takeDueProfileReports(reported, targets, report([work, personal]))).toHaveLength(1);
    expect(
      takeDueProfileReports(reported, targets, report([{ ...work }, { ...personal }])),
    ).toEqual([]);
    expect(takeDueProfileReports(reported, targets, report([personal, work]))).toHaveLength(1);
    expect(
      takeDueProfileReports(reported, targets, report([personal, { ...work, kind: "incognito" }])),
    ).toHaveLength(1);

    const sized = (width: number): ProfileReport => ({
      ...report([]),
      defaultViewport: { _tag: "freeform", width, height: 900 },
    });
    expect(takeDueProfileReports(reported, targets, sized(1440))).toHaveLength(1);
    expect(takeDueProfileReports(reported, targets, sized(1440))).toEqual([]);
    expect(takeDueProfileReports(reported, targets, sized(1280))).toHaveLength(1);
  });
});

describe("startBrowserProfileReporting", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("skips reporting in non-Electron web clients and reports in Electron", async () => {
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
      browserDefaultProfileId: "work",
    });
    vi.spyOn(appAtomRegistry, "get").mockReturnValue(new Map([[first, 1]]));
    const runCommand = vi
      .spyOn(ClientRuntime, "runAtomCommand")
      .mockResolvedValue(AsyncResult.success(undefined));
    const refresh = vi.spyOn(appAtomRegistry, "refresh").mockImplementation(() => undefined);

    const stopWeb = startBrowserProfileReporting(false);
    stopWeb();
    expect(runCommand).not.toHaveBeenCalled();

    const stopDesktop = startBrowserProfileReporting(true);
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
