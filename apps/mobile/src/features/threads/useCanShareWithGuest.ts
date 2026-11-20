import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@cocode/contracts";

import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";

/**
 * Whether this environment offers "Share with guest": the user may create links there, and its
 * Guest links beta is on (Settings > Labs). The server refuses links while the beta is off.
 */
export function useCanShareWithGuest(environmentId: EnvironmentId | null): boolean {
  const permitted = useAtomValue(serverEnvironment.createGuestShare.permissionAtom(environmentId));
  return useAtomValue(
    environmentServerConfigsAtom,
    (configs) =>
      permitted &&
      environmentId !== null &&
      configs.get(environmentId)?.settings.guestSharingEnabled === true,
  );
}
