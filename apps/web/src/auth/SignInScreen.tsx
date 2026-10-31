import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { StandalonePage, StandalonePageHeader } from "../components/ui/standalone-page";
import { isSignInEmailValid, SIGN_IN_SUBTITLE } from "./signInForm";

export interface SignInScreenProps {
  readonly email: string;
  readonly code: string;
  readonly sent: boolean;
  readonly error: string | null;
  readonly pending: boolean;
  readonly resendSeconds: number;
  readonly variant?: "page" | "card";
  readonly onEmailChange: (value: string) => void;
  readonly onCodeChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onResend: () => void;
}

export function SignInScreen({
  email,
  code,
  sent,
  error,
  pending,
  resendSeconds,
  variant = "page",
  onEmailChange,
  onCodeChange,
  onSubmit,
  onResend,
}: SignInScreenProps) {
  const emailValid = isSignInEmailValid(email);
  const submitDisabled = pending || (sent ? code.length !== 6 : !emailValid);
  const content = (
    <>
      <StandalonePageHeader
        title={sent ? `Check ${email.trim()}` : "Sign in to CoCode"}
        description={sent ? "Enter the 6-digit code from your email." : SIGN_IN_SUBTITLE}
      />

      <form
        aria-label="Sign in"
        className="mt-6 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!submitDisabled) onSubmit();
        }}
      >
        {sent ? (
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="sign-in-code">
              Code
            </label>
            <Input
              id="sign-in-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              maxLength={6}
              pattern="[0-9]*"
              placeholder="000000"
              value={code}
              aria-invalid={error ? true : undefined}
              onChange={(event) => onCodeChange(event.target.value)}
            />
          </div>
        ) : (
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="sign-in-email">
              Email
            </label>
            <Input
              id="sign-in-email"
              type="email"
              autoComplete="email"
              autoFocus
              placeholder="you@company.com"
              value={email}
              aria-invalid={error ? true : undefined}
              onChange={(event) => onEmailChange(event.target.value)}
            />
          </div>
        )}

        {error ? (
          <Alert variant="error">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={submitDisabled}>
            {sent ? "Verify" : "Email me a code"}
          </Button>
          {sent ? (
            <Button
              type="button"
              variant="outline"
              disabled={pending || resendSeconds > 0}
              onClick={onResend}
            >
              {resendSeconds > 0 ? `Resend in ${resendSeconds}s` : "Resend"}
            </Button>
          ) : null}
        </div>
      </form>
    </>
  );

  if (variant === "card") return <div className="p-6">{content}</div>;
  return <StandalonePage>{content}</StandalonePage>;
}
