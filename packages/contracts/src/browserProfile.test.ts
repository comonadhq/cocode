import { describe, expect, it } from "@effect/vitest";

import {
  BUILT_IN_BROWSER_PROFILES,
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
  resolveBrowserProfiles,
  resolveEffectiveBrowserProfileId,
  type BrowserProfile,
} from "./browserProfile.ts";

const work: BrowserProfile = { id: "profile-work", name: "Work", kind: "persistent" };

describe("resolveBrowserProfiles", () => {
  it("drops stored entries that collide with a built-in id", () => {
    const resolved = resolveBrowserProfiles([
      { id: DEFAULT_BROWSER_PROFILE_ID, name: "Hijacked", kind: "persistent" },
      { id: INCOGNITO_BROWSER_PROFILE_ID, name: "Not incognito", kind: "persistent" },
      work,
    ]);

    expect(resolved).toEqual([...BUILT_IN_BROWSER_PROFILES, work]);
  });
});

describe("resolveBrowserProfiles normalization", () => {
  it("reports a custom incognito profile as persistent", () => {
    const resolved = resolveBrowserProfiles([
      { id: "throwaway", name: "Throwaway", kind: "incognito" },
    ]);

    expect(resolved.find((profile) => profile.id === "throwaway")).toEqual({
      id: "throwaway",
      name: "Throwaway",
      kind: "persistent",
    });
  });
});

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
