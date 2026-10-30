import { readConnectAuthorizeRequest } from "@cocode/shared/connectAuth";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { requestSignInDialog, useAuth } from "../../auth/AuthProvider";
import { completeConnectCliAuthorization } from "../../cloud/connectCliAuth";
import { AuthSurfaceShell } from "../auth/AuthSurfaceShell";
import { Button } from "../ui/button";

function ConnectCliAuthMessage({
  eyebrow,
  title,
  description,
}: {
  readonly eyebrow?: string;
  readonly title: string;
  readonly description: string;
}) {
  return (
    <>
      {eyebrow ? (
        <p className="text-3xs font-semibold tracking-widest text-primary uppercase">{eyebrow}</p>
      ) : null}
      <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{description}</p>
    </>
  );
}

const invalidLinkMessage = {
  eyebrow: "Authorization request",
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
      <AuthSurfaceShell>
        <ConnectCliAuthMessage {...invalidLinkMessage} />
      </AuthSurfaceShell>
    );
  }

  return (
    <AuthSurfaceShell>
      <ConnectCliAuthMessage
        eyebrow="Browser authorization"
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
    </AuthSurfaceShell>
  );
}
