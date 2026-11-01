import { readConnectAuthorizeRequest } from "@cocode/shared/connectAuth";
import { useEffect, useEffectEvent, useRef, useState, type ReactElement } from "react";

import { requestSignInDialog, useAuth } from "../../auth/AuthProvider";
import {
  completeConnectCliAuthorization,
  type CliApprovalFailure,
} from "../../cloud/connectCliAuth";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";
import { Button } from "../ui/button";

const invalidLinkMessage = {
  context: "Authorization request",
  title: "This connect link is incomplete",
  description:
    "The link is missing its authorization request. Re-run `cocode connect` in your terminal and open the freshly printed URL.",
} as const;

const failureMessage = {
  expired: "This request expired or does not exist. Run `cocode connect` again.",
  not_accepted: "CoCode Connect did not accept this request. Run `cocode connect` again.",
  unavailable: "Could not reach CoCode Connect. Try again.",
  sign_in: "Your session ended. Sign in again, then retry.",
} satisfies Record<CliApprovalFailure, string>;

function FailureActions({
  reason,
  onRetry,
}: {
  readonly reason: CliApprovalFailure;
  readonly onRetry: () => void;
}): ReactElement | null {
  switch (reason) {
    case "unavailable":
      return (
        <div className="mt-6">
          <Button type="button" onClick={onRetry}>
            Retry
          </Button>
        </div>
      );
    case "sign_in":
      return (
        <div className="mt-6 flex flex-wrap gap-2">
          <Button type="button" onClick={requestSignInDialog}>
            Sign in
          </Button>
          <Button type="button" variant="outline" onClick={onRetry}>
            Retry
          </Button>
        </div>
      );
    case "expired":
    case "not_accepted":
      return null;
  }
}

export function ConnectCliAuthorizeSurface() {
  const [request] = useState(() => readConnectAuthorizeRequest(new URL(window.location.href)));
  const { isLoaded, isSignedIn, getSession } = useAuth();
  const authorizing = useRef(false);
  const [failure, setFailure] = useState<CliApprovalFailure | null>(null);

  const authorize = async () => {
    if (!request || authorizing.current) return;
    authorizing.current = true;
    const session = await getSession();
    if (!session) {
      authorizing.current = false;
      requestSignInDialog();
      return;
    }
    setFailure(null);
    const result = await completeConnectCliAuthorization(request, session);
    if (!result.ok) {
      authorizing.current = false;
      setFailure(result.reason);
      return;
    }
    window.location.assign(result.callbackUrl);
  };
  const authorizeOnLoad = useEffectEvent(authorize);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Authorizes the CLI request once Supabase has loaded a signed-in session.
  useEffect(() => {
    if (!request || !isLoaded || !isSignedIn) return;
    // oxlint-disable-next-line react/set-state-in-effect -- The relay response is what marks the page failed; a success navigates away.
    void authorizeOnLoad();
  }, [isLoaded, isSignedIn, request]);

  if (!request) {
    return (
      <StandalonePage>
        <StandalonePageHeader {...invalidLinkMessage} />
      </StandalonePage>
    );
  }

  return (
    <StandalonePage>
      <StandalonePageHeader
        context="Browser authorization"
        title="Connecting your terminal"
        description={
          failure
            ? failureMessage[failure]
            : isSignedIn
              ? "Sending approval back to your terminal…"
              : "Sign in to continue authorizing CoCode Connect for your CLI."
        }
      />
      {failure ? (
        <FailureActions reason={failure} onRetry={() => void authorize()} />
      ) : isLoaded && !isSignedIn ? (
        <div className="mt-6">
          <Button type="button" onClick={requestSignInDialog}>
            Sign in
          </Button>
        </div>
      ) : null}
    </StandalonePage>
  );
}
