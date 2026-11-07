import { createFileRoute } from "@tanstack/react-router";

import { SharedContextSettingsPage } from "../components/settings/sharedContext/SharedContextSettingsPage";

export const Route = createFileRoute("/_chat/settings/shared-context")({
  component: SharedContextSettingsPage,
});
