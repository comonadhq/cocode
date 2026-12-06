import { describe, expect, it } from "@effect/vitest";

import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
  resolveBrowserProfiles,
  resolveEffectiveBrowserProfileId,
  type BrowserProfile,
} from "./browserProfile.ts";

const work: BrowserProfile = { id: "profile-work", name: "Work", kind: "persistent" };

describe("resolveEffectiveBrowserProfileId", () => {
  const profiles = resolveBrowserProfiles([work]);

  it("[control:b03-project-profile-resolution] resolves project overrides (persistent and incognito), falls back cleanly on missing profiles, and lets explicit picks win", () => {
    expect(
      resolveEffectiveBrowserProfileId({
        profiles,
        fallbackProfileId: DEFAULT_BROWSER_PROFILE_ID,
        projectBrowserProfileId: work.id,
      }),
    ).toEqual({ profileId: work.id, staleProjectProfileId: null });

    expect(
      resolveEffectiveBrowserProfileId({
        profiles,
        fallbackProfileId: work.id,
        projectBrowserProfileId: INCOGNITO_BROWSER_PROFILE_ID,
      }),
    ).toEqual({ profileId: INCOGNITO_BROWSER_PROFILE_ID, staleProjectProfileId: null });

    expect(
      resolveEffectiveBrowserProfileId({
        profiles,
        fallbackProfileId: work.id,
        projectBrowserProfileId: null,
      }),
    ).toEqual({ profileId: work.id, staleProjectProfileId: null });

    expect(
      resolveEffectiveBrowserProfileId({
        profiles,
        fallbackProfileId: INCOGNITO_BROWSER_PROFILE_ID,
        projectBrowserProfileId: null,
      }),
    ).toEqual({ profileId: DEFAULT_BROWSER_PROFILE_ID, staleProjectProfileId: null });

    expect(
      resolveEffectiveBrowserProfileId({
        profiles,
        fallbackProfileId: work.id,
        projectBrowserProfileId: "profile-deleted",
      }),
    ).toEqual({ profileId: work.id, staleProjectProfileId: "profile-deleted" });

    expect(
      resolveEffectiveBrowserProfileId({
        profiles,
        fallbackProfileId: DEFAULT_BROWSER_PROFILE_ID,
        projectBrowserProfileId: work.id,
        explicitProfileId: INCOGNITO_BROWSER_PROFILE_ID,
      }),
    ).toEqual({ profileId: INCOGNITO_BROWSER_PROFILE_ID, staleProjectProfileId: null });
  });
});
