import { CoCodeWordmark } from "../components/CoCodeWordmark";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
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
  const form = (
    <form
      aria-label="Sign in"
      className="mx-auto w-full max-w-90 rounded-lg border border-border bg-surface-raised p-6"
      style={variant === "page" ? { marginTop: "38vh" } : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (!submitDisabled) onSubmit();
      }}
    >
      <CoCodeWordmark aria-hidden className="size-6 text-foreground" />
      <h1 className="mt-4 font-sans text-xl font-semibold text-foreground">
        {sent ? `Check ${email.trim()}` : "Sign in to CoCode"}
      </h1>
      <p className="mt-1 text-13 text-muted-foreground">
        {sent ? "Enter the 6-digit code from your email." : SIGN_IN_SUBTITLE}
      </p>

      {sent ? (
        <div className="mt-5">
          <label
            className="mb-1.5 block text-13 font-medium text-foreground"
            htmlFor="sign-in-code"
          >
            Code
          </label>
          <Input
            id="sign-in-code"
            size="field"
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
        <div className="mt-5">
          <label
            className="mb-1.5 block text-13 font-medium text-foreground"
            htmlFor="sign-in-email"
          >
            Email
          </label>
          <Input
            id="sign-in-email"
            size="field"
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

      <div className="mt-4">
        <Button type="submit" size="signin" disabled={submitDisabled}>
          {sent ? "Verify" : "Email me a code"}
        </Button>
      </div>

      {sent ? (
        <button
          type="button"
          className="mt-3 text-13 font-medium text-foreground underline-offset-2 hover:underline disabled:text-muted-foreground"
          disabled={pending || resendSeconds > 0}
          onClick={onResend}
        >
          {resendSeconds > 0 ? `Resend in ${resendSeconds}s` : "Resend"}
        </button>
      ) : null}

      <p aria-live="polite" className="mt-3 min-h-5 text-13 text-error-foreground">
        {error ?? ""}
      </p>
    </form>
  );

  if (variant === "card") return form;
  return <main className="min-h-dvh bg-background px-6">{form}</main>;
}
