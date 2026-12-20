import { SENTRY_DSN } from "@cocode/shared/sentry";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

// Minimal Sentry envelope client. The relay's Worker entry is an Alchemy/Effect layer, so the
// @sentry/cloudflare handler wrapper does not fit; this posts error events straight to ingest.

interface ParsedDsn {
  readonly url: string;
  readonly publicKey: string;
  readonly dsn: string;
}

export function parseDsn(dsn: string): ParsedDsn | null {
  try {
    const url = new URL(dsn);
    const projectId = url.pathname.replace(/^\/+/, "");
    if (!url.username || !projectId) return null;
    return {
      url: `${url.protocol}//${url.host}/api/${projectId}/envelope/`,
      publicKey: url.username,
      dsn,
    };
  } catch {
    return null;
  }
}

export interface RelayErrorEvent {
  readonly message: string;
  readonly type: string;
  readonly stack?: string;
  readonly tags?: Readonly<Record<string, string>>;
}

export function buildEnvelope(dsn: ParsedDsn, event: RelayErrorEvent, sentAt: string): string {
  // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- Pure helper, called outside any Effect service context.
  const eventId = crypto.randomUUID().replaceAll("-", "");
  const payload = {
    event_id: eventId,
    timestamp: sentAt,
    platform: "javascript",
    level: "error",
    server_name: "cocode-relay",
    environment: "production",
    tags: event.tags,
    exception: {
      values: [{ type: event.type, value: event.message, stacktrace: undefined }],
    },
    extra: event.stack ? { stack: event.stack } : undefined,
  };
  return [
    JSON.stringify({ event_id: eventId, dsn: dsn.dsn, sent_at: sentAt }),
    JSON.stringify({ type: "event" }),
    JSON.stringify(payload),
  ].join("\n");
}

const dsn = parseDsn(SENTRY_DSN.relay);
const REPORT_TIMEOUT_MS = 2_000;

export const reportRelayEvent = (event: RelayErrorEvent): Effect.Effect<void> =>
  dsn === null
    ? Effect.void
    : Effect.flatMap(DateTime.now, (now) =>
        Effect.promise(() =>
          // oxlint-disable-next-line effecttsgo/global-fetch-in-effect -- Best-effort reporting must not add HttpClient to every request's requirements.
          fetch(dsn.url, {
            method: "POST",
            signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
            headers: {
              "content-type": "application/x-sentry-envelope",
              "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${dsn.publicKey}, sentry_client=cocode-relay/1.0`,
            },
            body: buildEnvelope(dsn, event, DateTime.formatIso(now)),
          }).then(
            () => undefined,
            () => undefined,
          ),
        ),
      );

export const reportRelayCause = (
  cause: Cause.Cause<unknown>,
  tags?: Readonly<Record<string, string>>,
): Effect.Effect<void> => {
  if (Cause.hasInterrupts(cause)) return Effect.void;
  const error = Cause.squash(cause);
  return reportRelayEvent({
    type: error instanceof Error ? error.name : "RelayDefect",
    message: error instanceof Error ? error.message : String(error),
    ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
    ...(tags ? { tags } : {}),
  });
};
