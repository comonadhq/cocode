import { describe, expect, it, vi } from "vite-plus/test";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  DEFAULT_SERVER_SETTINGS,
  INCOGNITO_BROWSER_PROFILE_ID,
  ProjectId,
  resolveBrowserProfiles,
} from "@cocode/contracts";

const settings = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock("~/hooks/useSettings", () => ({
  getClientSettings: () => settings.current,
  useClientSettings: () => undefined,
  ensureClientSettingsHydrated: vi.fn(async () => undefined),
}));

const { getBrowserDefaults, mergeBrowserProfiles, resolveProjectBrowserProfile } =
  await import("./browserDefaults");

const withDefaultProfile = (browserDefaultProfileId: string) => {
  settings.current = {
    browserDefaultViewport: { _tag: "fill" },
    browserDefaultZoomFactor: 1,
    browserDefaultAppearance: "system",
    browserAutoShowFloatingPreview: true,
    browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
    browserDefaultProfileId,
  };
  return getBrowserDefaults();
};

describe("getBrowserDefaults profile resolution", () => {
  it("refuses incognito as the default", () => {
    expect(withDefaultProfile(INCOGNITO_BROWSER_PROFILE_ID).profileId).toBe(
      DEFAULT_BROWSER_PROFILE_ID,
    );
  });

  it("merges local and reported profiles without duplicating ids", () => {
    const merged = mergeBrowserProfiles(
      resolveBrowserProfiles([{ id: "work", name: "Work", kind: "persistent" }]),
      resolveBrowserProfiles([
        { id: "work", name: "Work remote", kind: "persistent" },
        { id: "personal", name: "Personal", kind: "persistent" },
      ]),
    );
    expect(merged.map((profile) => [profile.id, profile.name])).toEqual([
      ["default", "Default"],
      ["incognito", "Incognito"],
      ["work", "Work"],
      ["personal", "Personal"],
    ]);
  });

  it("resolves project overrides, explicit overrides, incognito, and stale fallbacks", () => {
    const profiles = resolveBrowserProfiles([
      { id: "work", name: "Work", kind: "persistent" },
      { id: "personal", name: "Personal", kind: "persistent" },
    ]);
    const projectA = ProjectId.make("project-a");
    const projectB = ProjectId.make("project-b");
    const projectC = ProjectId.make("project-c");
    const serverSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: {
        [projectA]: { projectBrowserProfileId: "work" },
        [projectB]: { projectBrowserProfileId: INCOGNITO_BROWSER_PROFILE_ID },
        [projectC]: { projectBrowserProfileId: "deleted-profile" },
      },
    };

    expect(
      resolveProjectBrowserProfile({
        profiles,
        fallbackProfileId: "personal",
        serverSettings,
        projectId: projectA,
      }),
    ).toEqual({ profileId: "work", staleProjectProfileId: null });

    expect(
      resolveProjectBrowserProfile({
        profiles,
        fallbackProfileId: "personal",
        serverSettings,
        projectId: projectA,
        explicitProfileId: "personal",
      }),
    ).toEqual({ profileId: "personal", staleProjectProfileId: null });

    expect(
      resolveProjectBrowserProfile({
        profiles,
        fallbackProfileId: "personal",
        serverSettings,
        projectId: projectB,
      }),
    ).toEqual({ profileId: INCOGNITO_BROWSER_PROFILE_ID, staleProjectProfileId: null });

    expect(
      resolveProjectBrowserProfile({
        profiles,
        fallbackProfileId: "personal",
        serverSettings,
        projectId: projectC,
      }),
    ).toEqual({ profileId: "personal", staleProjectProfileId: "deleted-profile" });
  });
});
