import type { ConnectedEnvironmentSummary } from "../../state/remote-runtime-types";

export type ConnectionCheckStatus = "ok" | "failed" | "skipped";

export interface ConnectionCheckResult {
  readonly id: string;
  readonly label: string;
  readonly status: ConnectionCheckStatus;
  readonly detail: string;
}

export interface ConnectionCheckInput {
  readonly supabaseUrl: string | null;
  readonly supabasePublishableKey: string | null;
  readonly relayUrl: string | null;
  readonly environments: ReadonlyArray<ConnectedEnvironmentSummary>;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 8_000;

// The timeout covers reading the body too, so a stalled response still fails.
async function timedGet<T>(
  doFetch: typeof fetch,
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      const error = new Error("Timed out");
      error.name = "AbortError";
      reject(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      doFetch(url, { method: "GET", headers, signal: controller.signal }).then(read),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function describeFailure(error: unknown, timeoutMs: number): string {
  if (error instanceof Error && error.name === "AbortError") {
    return `No response within ${Math.round(timeoutMs / 1000)} seconds.`;
  }
  return "Could not reach it. Check your internet connection.";
}

export async function checkSignIn(
  input: Pick<
    ConnectionCheckInput,
    "supabaseUrl" | "supabasePublishableKey" | "fetch" | "timeoutMs"
  >,
): Promise<ConnectionCheckResult> {
  const base = { id: "sign-in", label: "Sign-in service" } as const;
  if (!input.supabaseUrl || !input.supabasePublishableKey) {
    return { ...base, status: "skipped", detail: "This build has no sign-in service configured." };
  }
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  try {
    const status = await timedGet(
      input.fetch ?? fetch,
      new URL("auth/v1/health", input.supabaseUrl.replace(/\/*$/, "/")).toString(),
      { apikey: input.supabasePublishableKey },
      timeoutMs,
      async (response) => response.status,
    );
    return status >= 200 && status < 300
      ? { ...base, status: "ok", detail: "Reachable." }
      : { ...base, status: "failed", detail: `Responded with HTTP ${status}.` };
  } catch (error) {
    return { ...base, status: "failed", detail: describeFailure(error, timeoutMs) };
  }
}

export async function checkRelay(
  input: Pick<ConnectionCheckInput, "relayUrl" | "fetch" | "timeoutMs">,
): Promise<ConnectionCheckResult> {
  const base = { id: "relay", label: "CoCode Connect relay" } as const;
  if (!input.relayUrl) {
    return { ...base, status: "skipped", detail: "This build has no relay configured." };
  }
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  try {
    const response = await timedGet(
      input.fetch ?? fetch,
      new URL("health", input.relayUrl.replace(/\/*$/, "/")).toString(),
      { accept: "application/json" },
      timeoutMs,
      async (response) => ({
        ok: response.ok,
        status: response.status,
        body: response.ok ? ((await response.json().catch(() => null)) as unknown) : null,
      }),
    );
    if (!response.ok) {
      return {
        ...base,
        status: "failed",
        detail:
          response.status >= 500
            ? `Relay is up but unhealthy (HTTP ${response.status}).`
            : `Responded with HTTP ${response.status}.`,
      };
    }
    const body = response.body;
    const healthy =
      typeof body === "object" && body !== null && (body as { ok?: unknown }).ok === true;
    return healthy
      ? { ...base, status: "ok", detail: "Healthy." }
      : { ...base, status: "failed", detail: "Responded, but not with a healthy status." };
  } catch (error) {
    return { ...base, status: "failed", detail: describeFailure(error, timeoutMs) };
  }
}

export function checkEnvironment(environment: ConnectedEnvironmentSummary): ConnectionCheckResult {
  const base = {
    id: `environment:${environment.environmentId}`,
    label: environment.environmentLabel,
  };
  if (!environment.isEnabled) {
    return { ...base, status: "skipped", detail: "Turned off." };
  }
  switch (environment.connectionState) {
    case "connected":
      return { ...base, status: "ok", detail: "Connected." };
    case "connecting":
    case "reconnecting":
      return { ...base, status: "failed", detail: "Still connecting. Reconnect requested." };
    case "unsupported":
      return {
        ...base,
        status: "failed",
        detail: "This server version isn't supported. Update it.",
      };
    default:
      return {
        ...base,
        status: "failed",
        detail: environment.connectionError ?? "Not connected. Reconnect requested.",
      };
  }
}

export function checkEnvironments(
  environments: ReadonlyArray<ConnectedEnvironmentSummary>,
): ReadonlyArray<ConnectionCheckResult> {
  if (environments.length === 0) {
    return [
      {
        id: "environment:none",
        label: "Your servers",
        status: "failed",
        detail: "No server is paired yet. Add one with the + button.",
      },
    ];
  }
  return environments.map(checkEnvironment);
}

export async function runConnectionCheck(
  input: ConnectionCheckInput,
): Promise<ReadonlyArray<ConnectionCheckResult>> {
  const [signIn, relay] = await Promise.all([checkSignIn(input), checkRelay(input)]);
  return [signIn, relay, ...checkEnvironments(input.environments)];
}
