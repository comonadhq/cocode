import { TriangleAlertIcon } from "lucide-react";
import { T, useGT } from "gt-react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Meter } from "../ui/meter";
import { Skeleton } from "../ui/skeleton";

/** Holds the meter's height while usage loads, so the rows below it stay put. */
export function TunnelUsageMeterSkeleton() {
  return (
    <div aria-hidden className="flex max-w-sm flex-col gap-1.5">
      <div className="flex h-4 items-center">
        <Skeleton shape="pill" className="h-3 w-32" />
      </div>
      <Skeleton shape="pill" className="h-1.5 w-full" />
    </div>
  );
}

/** "2 of 3 tunnels in use" with one bar slot per tunnel. */
export function TunnelUsageMeter({
  used,
  limit,
}: {
  readonly used: number;
  readonly limit: number;
}) {
  const gt = useGT();
  return (
    <Meter
      label={gt`CoCode Connect tunnels in use`}
      value={used}
      max={limit}
      text={gt`${{ used }} of ${{ limit }} tunnels in use`}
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
      <AlertTitle>
        <T>You&apos;re out of tunnels (they cost us money).</T>
      </AlertTitle>
      <AlertDescription>
        <T>Switch to Tailscale or deregister an environment you no longer use (sorry!)</T>
      </AlertDescription>
      {onManageTunnels ? (
        <AlertAction>
          <Button size="sm" variant="outline" onClick={onManageTunnels}>
            <T>Manage tunnels</T>
          </Button>
        </AlertAction>
      ) : null}
    </Alert>
  );
}
