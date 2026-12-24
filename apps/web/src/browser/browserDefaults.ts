import type { ProjectId } from "@cocode/contracts/baseSchemas";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  resolveBrowserProfiles,
  resolveEffectiveBrowserProfileId,
  type BrowserProfile,
} from "@cocode/contracts/browserProfile";
import type { DesktopPreviewTabDefaults } from "@cocode/contracts/ipc";
import type {
  PreviewAppearancePreference,
  PreviewViewportSetting,
  PreviewZoomFactor,
} from "@cocode/contracts/preview";
import type { ServerSettings } from "@cocode/contracts/settings";
import { resolveProjectSettings } from "@cocode/shared/projectSettings";

import {
  ensureClientSettingsHydrated,
  getClientSettings,
  useClientSettings,
} from "~/hooks/useSettings";

import { resolveResponsiveBrowserViewportSize } from "./browserViewportLayout";

export interface BrowserDefaults {
  readonly viewport: PreviewViewportSetting;
  readonly zoomFactor: PreviewZoomFactor;
  readonly appearance: PreviewAppearancePreference;
  readonly autoShowFloatingPreview: boolean;
  readonly profiles: ReadonlyArray<BrowserProfile>;
  readonly profileId: string;
}

const toBrowserDefaults = (settings: {
  readonly browserDefaultViewport: PreviewViewportSetting;
  readonly browserDefaultZoomFactor: PreviewZoomFactor;
  readonly browserDefaultAppearance: PreviewAppearancePreference;
  readonly browserAutoShowFloatingPreview: boolean;
  readonly browserProfiles: ReadonlyArray<BrowserProfile>;
  readonly browserDefaultProfileId: string;
}): BrowserDefaults => {
  const profiles = resolveBrowserProfiles(settings.browserProfiles);
  return {
    viewport: settings.browserDefaultViewport,
    zoomFactor: settings.browserDefaultZoomFactor,
    appearance: settings.browserDefaultAppearance,
    autoShowFloatingPreview: settings.browserAutoShowFloatingPreview,
    profiles,
    profileId:
      profiles.find(
        (profile) =>
          profile.id === settings.browserDefaultProfileId && profile.kind !== "incognito",
      )?.id ?? DEFAULT_BROWSER_PROFILE_ID,
  };
};

export function getBrowserDefaults(): BrowserDefaults {
  return toBrowserDefaults(getClientSettings());
}

/** New tabs retain their initial defaults, so wait for settings hydration. Read failures reject. */
export async function resolveBrowserDefaults(): Promise<BrowserDefaults> {
  await ensureClientSettingsHydrated();
  return getBrowserDefaults();
}

export function useBrowserDefaults(): BrowserDefaults {
  return useClientSettings(toBrowserDefaults);
}

export function browserDefaultTabState(defaults: BrowserDefaults): DesktopPreviewTabDefaults {
  return { zoomFactor: defaults.zoomFactor, colorScheme: defaults.appearance };
}

const FALLBACK_RESPONSIVE_VIEWPORT_SIZE = { width: 1024, height: 768 } as const;

export function browserResponsiveViewportForToggle(input: {
  readonly defaults?: BrowserDefaults;
  readonly panelRect: { readonly width: number; readonly height: number } | null;
  readonly zoomFactor: number | undefined;
}): PreviewViewportSetting {
  const defaults = input.defaults ?? getBrowserDefaults();
  if (defaults.viewport._tag !== "fill") return defaults.viewport;
  const size = input.panelRect
    ? resolveResponsiveBrowserViewportSize(input.panelRect, input.zoomFactor)
    : FALLBACK_RESPONSIVE_VIEWPORT_SIZE;
  return { _tag: "freeform", ...size };
}

export function mergeBrowserProfiles(
  ...profileLists: ReadonlyArray<ReadonlyArray<BrowserProfile>>
): ReadonlyArray<BrowserProfile> {
  const seen = new Set<string>();
  const combined: BrowserProfile[] = [];
  for (const list of profileLists) {
    for (const profile of list) {
      if (seen.has(profile.id)) continue;
      seen.add(profile.id);
      combined.push(profile);
    }
  }
  return resolveBrowserProfiles(combined);
}

export function resolveProjectBrowserProfile(input: {
  readonly profiles: ReadonlyArray<BrowserProfile>;
  readonly fallbackProfileId: string;
  readonly serverSettings: ServerSettings | null;
  readonly projectId: ProjectId | null;
  readonly explicitProfileId?: string | undefined;
}) {
  const projectBrowserProfileId =
    input.serverSettings === null
      ? null
      : resolveProjectSettings(input.serverSettings, input.projectId).settings
          .projectBrowserProfileId;
  return resolveEffectiveBrowserProfileId({
    profiles: input.profiles,
    fallbackProfileId: input.fallbackProfileId,
    projectBrowserProfileId,
    explicitProfileId: input.explicitProfileId,
  });
}
