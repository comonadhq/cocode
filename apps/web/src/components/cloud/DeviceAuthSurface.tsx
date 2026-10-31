import { useState } from "react";

import { requestSignInDialog, useAuth } from "../../auth/AuthProvider";
import { approveDeviceLogin } from "../../cloud/connectCliAuth";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";

export function DeviceAuthSurface() {
  const { isLoaded, isSignedIn, getSession } = useAuth();
  const [code, setCode] = useState(
    () => new URL(window.location.href).searchParams.get("code") ?? "",
  );
  const [message, setMessage] = useState<string | null>(null);

  const submit = async (deny: boolean) => {
    const session = await getSession();
    if (!session) {
      requestSignInDialog();
      return;
    }
    const ok = await approveDeviceLogin(code, session, deny);
    setMessage(
      ok
        ? deny
          ? "Denied."
          : "Approved. You can return to the terminal."
        : "That code was not accepted.",
    );
  };

  return (
    <StandalonePage>
      <StandalonePageHeader
        context="Device login"
        title="Approve the terminal"
        description="Enter the code shown by `cocode connect`."
      />
      <div className="mt-6 space-y-4">
        <Input
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder="XXXX-XXXX"
        />
        <div className="flex flex-wrap gap-2">
          {isLoaded && !isSignedIn ? (
            <Button type="button" onClick={requestSignInDialog}>
              Sign in
            </Button>
          ) : (
            <>
              <Button
                type="button"
                disabled={code.trim().length === 0}
                onClick={() => void submit(false)}
              >
                Approve
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={code.trim().length === 0}
                onClick={() => void submit(true)}
              >
                Deny
              </Button>
            </>
          )}
        </div>
        {message ? <p className="text-sm text-muted-foreground">{message}</p> : null}
      </div>
    </StandalonePage>
  );
}
