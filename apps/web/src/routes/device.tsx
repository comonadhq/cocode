import { createFileRoute, redirect } from "@tanstack/react-router";

import { connectCliAuthRoutesEnabled } from "../cloud/connectCliAuth";
import { DeviceAuthSurface } from "../components/cloud/DeviceAuthSurface";

export const Route = createFileRoute("/device")({
  beforeLoad: () => {
    if (!connectCliAuthRoutesEnabled()) {
      throw redirect({ to: "/", replace: true });
    }
  },
  component: DeviceAuthSurface,
});
