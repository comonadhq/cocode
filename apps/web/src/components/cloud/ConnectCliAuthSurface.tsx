import { readConnectAuthorizeRequest } from "@cocode/shared/connectAuth";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { requestSignInDialog, useAuth } from "../../auth/AuthProvider";
import { completeConnectCliAuthorization } from "../../cloud/connectCliAuth";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";
import { Button } from "../ui/button";

const invalidLinkMessage = {
  context: "Authorization request",
  title: "This connect link is incomplete",
  description:
    "The link is missing its authorization request. Re-run `cocode connect` in your terminal and open the freshly printed URL.",
} as const;

export function ConnectCliAuthorizeSurface() {
  const [request] = useState(() => readConnectAuthorizeRequest(new URL(window.location.href)));
  const { isLoaded, isSignedIn, getSession } = useAuth();
  const redirecting = useRef(false);
  const [failed, setFailed] = useState(false);

  const authorize = async () => {
    if (!request || redirecting.current) return;
    const session = await getSession();
    if (!session) {
      requestSignInDialog();
      return;
    }
    redirecting.current = true;
    const callback = await completeConnectCliAuthorization(request, session);
    if (!callback) {
      redirecting.current = false;
      setFailed(true);
      return;
    }
    window.location.assign(callback);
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
          failed
            ? "The relay refused this authorization. Sign in again and retry."
            : isSignedIn
              ? "Sending approval back to your terminal…"
              : "Sign in to continue authorizing CoCode Connect for your CLI."
        }
      />
      {isLoaded && !isSignedIn ? (
        <div className="mt-6">
          <Button type="button" onClick={requestSignInDialog}>
            Sign in
          </Button>
        </div>
      ) : null}
    </StandalonePage>
  );
}
