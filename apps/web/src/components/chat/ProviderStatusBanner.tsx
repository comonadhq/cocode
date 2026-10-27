import { type ProviderInstanceId, type ServerProvider } from "@cocode/contracts";
import { memo } from "react";
import { InfoIcon, XIcon } from "lucide-react";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { formatProviderDriverKindLabel } from "../../providerModels";

function getIncompatibleVersion(status: ServerProvider) {
  const compatibility = status.compatibilityAdvisory;
  if (status.status === "error" && status.auth.status === "unauthenticated") return null;
  return compatibility?.status === "broken" ||
    (status.status === "ready" && compatibility?.status === "unsupported")
    ? compatibility
    : null;
}

export function getProviderStatusBannerKey(status: ServerProvider | null): string | null {
  if (!status || status.status === "disabled") return null;
  const incompatible = getIncompatibleVersion(status);
  if (incompatible) {
    return [
      status.instanceId,
      incompatible.status,
      status.version ?? "",
      incompatible.message ?? "",
    ].join("\u0000");
  }
  if (status.status === "ready") return null;
  // Antigravity validates credentials at session start; unknown restart auth is not failure.
  if (
    status.driver === "antigravity" &&
    status.installed &&
    status.status === "warning" &&
    status.auth.status === "unknown"
  ) {
    return null;
  }
  return [status.instanceId, status.status, status.auth.status, status.message ?? ""].join(
    "\u0000",
  );
}

export function shouldShowProviderStatusBanner(
  status: ServerProvider | null,
  dismissedBannerKey: string | null,
): boolean {
  const bannerKey = getProviderStatusBannerKey(status);
  return bannerKey !== null && bannerKey !== dismissedBannerKey;
}

/** A provider that cannot take a turn. Version warnings on a ready provider do not count. */
export function providerBlocksComposer(status: ServerProvider | null | undefined): boolean {
  if (!status || status.status === "disabled" || status.status === "ready") return false;
  return status.status === "error" || !status.installed || status.auth.status === "unauthenticated";
}

export function providerStatusPillLabel(status: ServerProvider): string {
  const providerName = status.displayName?.trim() || formatProviderDriverKindLabel(status.driver);
  if (!status.installed || status.status === "error") return `${providerName} offline`;
  if (status.auth.status === "unauthenticated") return `${providerName} signed out`;
  return `${providerName} limited`;
}

export function providerStatusBannerCopy(status: ServerProvider): {
  readonly title: string;
  readonly body: string;
  readonly details: string | null;
} {
  const providerName = status.displayName?.trim() || formatProviderDriverKindLabel(status.driver);
  const message = getProviderStatusMessage(status);
  const incompatible = getIncompatibleVersion(status);
  const unauthenticated = status.status === "error" && status.auth.status === "unauthenticated";

  let title: string;
  let body: string;
  if (status.driver === "codex" && status.status === "error" && !status.installed) {
    title = "Codex isn't running";
    body = "The Codex CLI isn't available on this machine.";
  } else if (unauthenticated) {
    title = `${providerName} isn't signed in`;
    body = "Sign in before you can send a message.";
  } else if (incompatible) {
    const broken = incompatible.status === "broken";
    title = broken ? `${providerName} needs an update` : `${providerName} version isn't supported`;
    body =
      incompatible.message?.split("\n")[0]?.trim() ||
      `${providerName} ${broken ? "is known to be broken" : "isn't supported"} on this machine.`;
  } else if (status.status === "warning") {
    title = `${providerName} is limited`;
    body = message.split("\n")[0] ?? message;
  } else {
    title = `${providerName} isn't available`;
    body = message.split("\n")[0] ?? message;
  }

  const detailSource = (incompatible?.message ?? message).trim();
  return {
    title,
    body,
    details: detailSource === body.trim() ? null : detailSource,
  };
}

export function hasProviderSetup(status: ServerProvider): boolean {
  return (
    status.driver === "antigravity" ||
    status.setup?.canAuthenticate === true ||
    status.setup?.canInstall === true
  );
}

export function getProviderStatusMessage(status: ServerProvider): string {
  if (
    status.auth.status !== "unauthenticated" &&
    status.compatibilityAdvisory?.status === "broken" &&
    status.compatibilityAdvisory.message
  ) {
    return status.compatibilityAdvisory.message;
  }
  if (status.message) return status.message;
  const providerName = status.displayName?.trim() || formatProviderDriverKindLabel(status.driver);
  if (!status.installed && hasProviderSetup(status)) {
    return `Open provider setup to install ${formatProviderDriverKindLabel(status.driver)} on this environment.`;
  }
  if (status.auth.status === "unauthenticated") {
    if (hasProviderSetup(status)) {
      return status.driver === "antigravity"
        ? "Open provider setup to sign in with Google."
        : "Open provider setup to sign in.";
    }
    return "Sign in via the CLI to authenticate again.";
  }
  return status.status === "ready"
    ? "No models are available for this provider."
    : status.status === "error"
      ? `${providerName} provider is unavailable.`
      : `${providerName} provider has limited availability.`;
}

export const ProviderStatusBanner = memo(function ProviderStatusBanner({
  onDismiss,
  onOpenProviderSetup,
  status,
}: {
  onDismiss: () => void;
  onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  status: ServerProvider | null;
}) {
  if (!status || getProviderStatusBannerKey(status) === null) {
    return null;
  }

  const providerName = status.displayName?.trim() || formatProviderDriverKindLabel(status.driver);
  const incompatible = getIncompatibleVersion(status);
  const copy = providerStatusBannerCopy(status);
  const isWarning =
    incompatible?.status !== "broken" && (status.status === "warning" || incompatible !== null);

  return (
    <div className="pointer-events-auto w-full px-3 pt-3 sm:px-12">
      <Alert
        variant={isWarning ? "warning" : "error"}
        role={incompatible && incompatible.status !== "broken" ? "status" : "alert"}
        controlAlignment="first-line"
      >
        <InfoIcon />
        <AlertTitle>{copy.title}</AlertTitle>
        <AlertDescription>
          <p className="whitespace-pre-wrap break-words text-sm">{copy.body}</p>
          <div className="flex flex-wrap items-center gap-2">
            {onOpenProviderSetup ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => onOpenProviderSetup(status.instanceId)}
              >
                Open settings
              </Button>
            ) : null}
            {copy.details ? (
              <Collapsible>
                <CollapsibleTrigger className="text-sm text-muted-foreground underline-offset-2 hover:underline">
                  Details
                </CollapsibleTrigger>
                <CollapsiblePanel>
                  <p className="pt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">
                    {copy.details}
                  </p>
                </CollapsiblePanel>
              </Collapsible>
            ) : null}
          </div>
        </AlertDescription>
        <AlertAction>
          <Button
            aria-label={`Dismiss ${providerName} provider ${status.status}`}
            onClick={onDismiss}
            size="icon-xs"
            variant="ghost-muted"
          >
            <XIcon />
          </Button>
        </AlertAction>
      </Alert>
    </div>
  );
});

export function ProviderDownEmptyState({
  onOpenProviderSettings,
  status,
}: {
  onOpenProviderSettings: () => void;
  status: ServerProvider;
}) {
  const copy = providerStatusBannerCopy(status);
  return (
    <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
      <p className="text-sm font-medium text-foreground">{copy.title}</p>
      <p className="text-sm text-muted-foreground">{copy.body}</p>
      <Button onClick={onOpenProviderSettings}>Open provider settings</Button>
    </div>
  );
}
