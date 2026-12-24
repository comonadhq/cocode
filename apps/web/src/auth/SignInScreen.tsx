import { pageText } from "@cocode/client-runtime/relay";
import { BRAND_HOST, BRAND_HOSTED_APP_URL } from "@cocode/shared/brand";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { type ReactElement, useState } from "react";

import { RetryButton } from "../components/settings/profile/ProfileRow";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button, InlineButton } from "../components/ui/button";
import { StandalonePage, StandalonePageHeader } from "../components/ui/standalone-page";
import type { GoogleSignInStatus } from "./googleSignIn";

export type SignInMethod =
  | {
      readonly kind: "google";
      readonly status: GoogleSignInStatus;
      readonly onContinue: () => void;
    }
  | { readonly kind: "elsewhere" };

export interface SignInScreenProps {
  readonly method: SignInMethod;
  readonly variant: "page" | "card";
}

interface GoogleSignInView {
  readonly description: string;
  readonly action: string;
  readonly pending: boolean;
}

const LINKED_ACCOUNT = msg("Use the Google account linked to your CoCode account.");
const CONTINUE = msg("Continue with Google");

function googleSignInView(status: GoogleSignInStatus): GoogleSignInView {
  switch (status.kind) {
    case "idle":
    case "failed":
      return { description: LINKED_ACCOUNT, action: CONTINUE, pending: false };
    case "redirecting":
      return { description: LINKED_ACCOUNT, action: msg("Opening Google…"), pending: true };
    case "waiting-for-browser":
      return {
        description: msg(
          "Finish signing in in your browser. If no browser window opened, continue with Google again. Google blocks sign-in inside CoCode, so if CoCode is your default browser, choose another default browser first.",
        ),
        action: CONTINUE,
        pending: false,
      };
    case "completing":
      return {
        description: msg("Finishing Google sign-in."),
        action: msg("Signing in…"),
        pending: true,
      };
  }
}

function GoogleSignIn({
  status,
  onContinue,
}: {
  readonly status: GoogleSignInStatus;
  readonly onContinue: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const view = googleSignInView(status);
  return (
    <>
      <StandalonePageHeader title={gt`Sign in to CoCode`} description={m(view.description)} />
      <div className="mt-6 space-y-4">
        {status.kind === "failed" ? (
          <Alert variant="error">
            <AlertDescription>{status.message}</AlertDescription>
          </Alert>
        ) : null}
        <Button disabled={view.pending} onClick={onContinue}>
          {m(view.action)}
        </Button>
      </div>
    </>
  );
}

function SignInElsewhere() {
  const gt = useGT();
  return (
    <StandalonePageHeader
      title={gt`Sign in to CoCode`}
      description={
        <T>
          Sign in at{" "}
          <InlineButton
            render={<a href={BRAND_HOSTED_APP_URL} target="_blank" rel="noreferrer noopener" />}
          >
            <Var>{BRAND_HOST}</Var>
          </InlineButton>{" "}
          or in the desktop app.
        </T>
      }
    />
  );
}

function signInContent(method: SignInMethod): ReactElement {
  switch (method.kind) {
    case "google":
      return <GoogleSignIn status={method.status} onContinue={method.onContinue} />;
    case "elsewhere":
      return <SignInElsewhere />;
  }
}

export function SignInScreen({ method, variant }: SignInScreenProps) {
  const content = signInContent(method);
  if (variant === "card") return <div className="p-6">{content}</div>;
  return <StandalonePage>{content}</StandalonePage>;
}

export function SignInCheckingPage() {
  const text = pageText({ kind: "checking" }, useMessages());
  return (
    <div className="h-full transition-opacity delay-1000 starting:opacity-0">
      <StandalonePage>
        <StandalonePageHeader title={text.title} description={text.detail} />
      </StandalonePage>
    </div>
  );
}

export function RecheckSignInButton({ recheck }: { readonly recheck: () => Promise<void> }) {
  const [rechecking, setRechecking] = useState(false);
  return (
    <RetryButton
      size="sm"
      busy={rechecking}
      onRetry={() => {
        setRechecking(true);
        void recheck().then(() => setRechecking(false));
      }}
    />
  );
}

export function SignInUnconfirmedPage({ recheck }: { readonly recheck: () => Promise<void> }) {
  const text = pageText({ kind: "unconfirmed" }, useMessages());
  return (
    <StandalonePage>
      <StandalonePageHeader title={text.title} description={text.detail} />
      <div className="mt-6">
        <RecheckSignInButton recheck={recheck} />
      </div>
    </StandalonePage>
  );
}
