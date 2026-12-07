import {
  OPTIONAL_NAVIGATION_ENTRIES,
  type OptionalNavigationEntry,
} from "@cocode/client-runtime/navigation-entries";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

const NAVIGATION_ENTRY_LABELS: Readonly<Record<OptionalNavigationEntry, string>> = {
  pullRequests: "Pull requests",
  issues: "Issues",
  usage: "Usage",
};

export function SidebarNavigationSettings() {
  const [hidden, setHidden] = useHiddenNavigationEntries();
  return (
    <SettingsRow
      {...searchableSetting("navigation-entries")}
      devicePreference
      description="Choose which links appear in the sidebar. Settings always stays visible. Saved on this device."
      resetAction={
        hidden.length > 0 ? (
          <SettingResetButton label="navigation entries" onClick={() => setHidden([])} />
        ) : null
      }
      control={
        <div className="flex w-44 flex-col gap-3">
          {OPTIONAL_NAVIGATION_ENTRIES.map((entry) => (
            <label key={entry} className="flex items-center justify-between gap-4 text-sm">
              {NAVIGATION_ENTRY_LABELS[entry]}
              <Switch
                aria-label={`Show ${NAVIGATION_ENTRY_LABELS[entry]} in navigation`}
                checked={!hidden.includes(entry)}
                onCheckedChange={(checked) =>
                  setHidden((current) =>
                    checked ? current.filter((value) => value !== entry) : [...current, entry],
                  )
                }
              />
            </label>
          ))}
        </div>
      }
    />
  );
}
