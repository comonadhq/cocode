import { describe, expect, it } from "vite-plus/test";
import { ProjectId } from "@cocode/contracts/baseSchemas";
import {
  INCOGNITO_BROWSER_PROFILE_ID,
  resolveBrowserProfiles,
} from "@cocode/contracts/browserProfile";
import { DEFAULT_SERVER_SETTINGS } from "@cocode/contracts/settings";

import { mergeBrowserProfiles, resolveProjectBrowserProfile } from "./browserDefaults";

describe("getBrowserDefaults profile resolution", () => {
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
