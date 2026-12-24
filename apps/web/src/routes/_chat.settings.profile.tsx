import { createFileRoute } from "@tanstack/react-router";

import { ProfileSettingsPage } from "../components/settings/profile/ProfileSettingsPage";

export const Route = createFileRoute("/_chat/settings/profile")({
  component: ProfileSettingsPage,
});
