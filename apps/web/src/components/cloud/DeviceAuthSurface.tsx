import { useState } from "react";

import { requestSignInDialog, useAuth } from "../../auth/AuthProvider";
import { approveDeviceLogin } from "../../cloud/connectCliAuth";
import { AuthSurfaceShell } from "../auth/AuthSurfaceShell";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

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
    <AuthSurfaceShell>
      <p className="text-3xs font-semibold tracking-widest text-primary uppercase">Device login</p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
        Approve the terminal
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
        Enter the code shown by `cocode connect`.
      </p>
      <div className="mt-6 flex flex-col gap-3">
        <Input
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder="XXXX-XXXX"
        />
        {isLoaded && !isSignedIn ? (
          <Button type="button" onClick={requestSignInDialog}>
            Sign in
          </Button>
        ) : (
          <div className="flex gap-2">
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
          </div>
        )}
        {message ? <p className="text-sm text-muted-foreground">{message}</p> : null}
      </div>
    </AuthSurfaceShell>
  );
}
