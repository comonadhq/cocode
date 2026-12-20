import { msg, T, useGT, useMessages } from "gt-react";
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
  expired: msg("This code expired or does not exist. Check the code, or run the command again."),
  not_accepted: msg("That code was not accepted."),
  unavailable: msg("Could not reach CoCode Connect. Try again."),
  sign_in: msg("Your session ended. Sign in again, then press Approve or Deny."),
} satisfies Record<CliApprovalFailure, string>;

function finishedCopy(
  state: DeviceAuthState,
): { readonly title: string; readonly description: string } | null {
  switch (state.status) {
    case "approved":
      return {
        title: msg("Terminal approved"),
        description: msg("You can close this tab and return to the terminal."),
      };
    case "denied":
      return {
        title: msg("Request denied"),
        description: msg("The terminal stops waiting."),
      };
    case "idle":
    case "submitting":
    case "rejected":
      return null;
  }
}

export function DeviceAuthSurface() {
  const gt = useGT();
  const m = useMessages();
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
        <StandalonePageHeader
          context={gt`Device login`}
          title={m(finished.title)}
          description={m(finished.description)}
        />
        <div className="mt-6">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setCode("");
              setState({ status: "idle" });
            }}
          >
            <T>Use another code</T>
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
        context={gt`Device login`}
        title={gt`Approve the terminal`}
        description={gt`Enter the code shown in your terminal.`}
      />
      <div className="mt-6 space-y-4">
        <Input
          value={code}
          disabled={submitting !== null}
          onChange={(event) => {
            setCode(event.target.value);
            setState({ status: "idle" });
          }}
          placeholder={gt`XXXX-XXXX`}
        />
        {state.status === "rejected" ? (
          <Alert variant="error">
            <AlertDescription>{m(rejectMessage[state.reason])}</AlertDescription>
            {state.reason === "sign_in" ? (
              <AlertAction>
                <Button type="button" size="sm" variant="outline" onClick={requestSignInDialog}>
                  <T>Sign in</T>
                </Button>
              </AlertAction>
            ) : null}
          </Alert>
        ) : null}
        {isLoaded && !isSignedIn ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm text-muted-foreground">
              <T>Sign in to approve this terminal.</T>
            </p>
            <Button type="button" size="sm" variant="outline" onClick={requestSignInDialog}>
              <T>Sign in</T>
            </Button>
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={blocked} onClick={() => void submit("approve")}>
            {submitting === "approve" ? gt`Approving...` : gt`Approve`}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={blocked}
            onClick={() => void submit("deny")}
          >
            {submitting === "deny" ? gt`Denying...` : gt`Deny`}
          </Button>
        </div>
      </div>
    </StandalonePage>
  );
}
