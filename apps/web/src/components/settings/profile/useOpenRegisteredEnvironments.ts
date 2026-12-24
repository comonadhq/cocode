import { useNavigate } from "@tanstack/react-router";

import { useAuth } from "../../../auth/AuthProvider";
import type { SettingsSearchItemId } from "../settingsSearch";

export function useOpenRegisteredEnvironments(): (() => void) | null {
  const navigate = useNavigate();
  const { isSignedIn } = useAuth();
  if (!isSignedIn) return null;
  return () =>
    void navigate({
      to: "/settings/profile",
      hash: "registered-environments" satisfies SettingsSearchItemId,
      hashScrollIntoView: false,
    });
}
