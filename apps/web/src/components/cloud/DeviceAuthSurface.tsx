import { useState } from "react";

import { requestSignInDialog, useAuth } from "../../auth/AuthProvider";
import {
  submitDeviceDecision,
  type CliApprovalFailure,
  type DeviceDecision,
} from "../../cloud/connectCliAuth";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";

type DeviceAuthState =
  | { readonly status: "idle" }
  | { readonly status: "submitting"; readonly decision: DeviceDecision }
  | { readonly status: "approved" }
  | { readonly status: "denied" }
  | { readonly status: "rejected"; readonly reason: CliApprovalFailure };

const rejectMessage = {
  expired: "This code expired or does not exist. Check the code, or run the command again.",
  not_accepted: "That code was not accepted.",
  unavailable: "Could not reach CoCode Connect. Try again.",
  sign_in: "Your session ended. Sign in again, then press Approve or Deny.",
} satisfies Record<CliApprovalFailure, string>;

function finishedCopy(
  state: DeviceAuthState,
): { readonly title: string; readonly description: string } | null {
  switch (state.status) {
    case "approved":
      return {
        title: "Terminal approved",
        description: "You can close this tab and return to the terminal.",
      };
    case "denied":
      return { title: "Request denied", description: "The terminal stops waiting." };
    case "idle":
    case "submitting":
    case "rejected":
      return null;
  }
}

export function DeviceAuthSurface() {
  const { getSession, isLoaded, isSignedIn } = useAuth();
  const [code, setCode] = useState(
    () => new URL(window.location.href).searchParams.get("code") ?? "",
  );
  const [state, setState] = useState<DeviceAuthState>({ status: "idle" });

  const submit = async (decision: DeviceDecision) => {
    setState({ status: "submitting", decision });
    const session = await getSession();
    if (!session) {
      setState({ status: "idle" });
      requestSignInDialog();
      return;
    }
    const result = await submitDeviceDecision(code, session, decision);
    setState(
      result.ok
        ? { status: decision === "approve" ? "approved" : "denied" }
        : { status: "rejected", reason: result.reason },
    );
  };

  const finished = finishedCopy(state);
  if (finished) {
    return (
      <StandalonePage>
        <StandalonePageHeader context="Device login" {...finished} />
        <div className="mt-6">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setCode("");
              setState({ status: "idle" });
            }}
          >
            Use another code
          </Button>
        </div>
      </StandalonePage>
    );
  }

  const submitting = state.status === "submitting" ? state.decision : null;
  const blocked = submitting !== null || code.trim().length === 0;

  return (
    <StandalonePage>
      <StandalonePageHeader
        context="Device login"
        title="Approve the terminal"
        description="Enter the code shown in your terminal."
      />
      <div className="mt-6 space-y-4">
        <Input
          value={code}
          disabled={submitting !== null}
          onChange={(event) => {
            setCode(event.target.value);
            setState({ status: "idle" });
          }}
          placeholder="XXXX-XXXX"
        />
        {state.status === "rejected" ? (
          <Alert variant="error">
            <AlertDescription>{rejectMessage[state.reason]}</AlertDescription>
            {state.reason === "sign_in" ? (
              <AlertAction>
                <Button type="button" size="sm" variant="outline" onClick={requestSignInDialog}>
                  Sign in
                </Button>
              </AlertAction>
            ) : null}
          </Alert>
        ) : null}
        {isLoaded && !isSignedIn ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm text-muted-foreground">Sign in to approve this terminal.</p>
            <Button type="button" size="sm" variant="outline" onClick={requestSignInDialog}>
              Sign in
            </Button>
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={blocked} onClick={() => void submit("approve")}>
            {submitting === "approve" ? "Approving..." : "Approve"}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={blocked}
            onClick={() => void submit("deny")}
          >
            {submitting === "deny" ? "Denying..." : "Deny"}
          </Button>
        </div>
      </div>
    </StandalonePage>
  );
}
