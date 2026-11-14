import { TriangleAlertIcon } from "lucide-react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Meter } from "../ui/meter";

/** "2 of 3 tunnels in use" with one bar slot per tunnel. */
export function TunnelUsageMeter({
  used,
  limit,
}: {
  readonly used: number;
  readonly limit: number;
}) {
  return (
    <Meter
      label="CoCode Connect tunnels in use"
      value={used}
      max={limit}
      text={`${used} of ${limit} tunnels in use`}
      tone={used >= limit ? "warning" : "neutral"}
      segmented
    />
  );
}

/** Shown when the relay refuses a new tunnel because the account is at its cap. */
export function TunnelLimitAlert({
  onManageTunnels,
}: {
  readonly onManageTunnels: (() => void) | null;
}) {
  return (
    <Alert variant="warning">
      <TriangleAlertIcon />
      <AlertTitle>You&apos;re out of tunnels (they cost us money).</AlertTitle>
      <AlertDescription>
        Switch to Tailscale or deregister an environment you no longer use (sorry!)
      </AlertDescription>
      {onManageTunnels ? (
        <AlertAction>
          <Button size="sm" variant="outline" onClick={onManageTunnels}>
            Manage tunnels
          </Button>
        </AlertAction>
      ) : null}
    </Alert>
  );
}
