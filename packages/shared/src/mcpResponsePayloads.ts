// oxlint-disable effecttsgo/global-json-in-effect -- parses opaque MCP response payloads that each caller decodes with its own schema
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

// Non-2xx error bodies are best-effort diagnostics; bound reads so a stalled body cannot hang callers.
const ERROR_RESPONSE_BODY_TIMEOUT = "5 seconds";

const SSE_EVENT_SEPARATOR = /(?:\r\n|\r(?!\n)|\n){2}/gu;
// A four-character CRLF pair can start in the previous chunk's last three characters.
const SSE_SEPARATOR_OVERLAP = 3;

interface SseEventBuffer {
  readonly parts: string[];
  readonly overlap: string;
}

function sseDataLines(
  buffer: SseEventBuffer,
  chunk: string,
): readonly [SseEventBuffer, ReadonlyArray<string>] {
  const text = buffer.overlap + chunk;
  const parts = buffer.parts;
  const messages: string[] = [];
  let cursor = 0;
  for (const separator of text.matchAll(SSE_EVENT_SEPARATOR)) {
    parts.push(text.slice(cursor, separator.index));
    const lines = parts.join("").split(/\r\n|\r|\n/u);
    const eventType = lines.findLast((line) => line === "event" || line.startsWith("event:"));
    if (eventType === undefined || /^event(?:: ?(?:message)?)?$/u.test(eventType)) {
      const data = lines
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length).trimStart())
        .join("\n");
      if (data.length > 0) messages.push(data);
    }
    parts.length = 0;
    cursor = separator.index + separator[0].length;
  }
  const overlapStart = Math.max(cursor, text.length - SSE_SEPARATOR_OVERLAP);
  if (cursor < overlapStart) parts.push(text.slice(cursor, overlapStart));
  return [{ parts, overlap: text.slice(overlapStart) }, messages];
}

export const responseMediaType = (response: Response): string =>
  (response.headers.get("content-type")?.split(";", 1)[0] ?? "").trim().toLowerCase();

export const discardResponseBody = (response: Response): Effect.Effect<void> =>
  Effect.promise(() => response.body?.cancel().catch(() => undefined) ?? Promise.resolve());

interface JsonRpcErrorEnvelope {
  readonly jsonrpc: "2.0";
  readonly id?: unknown;
  readonly error: { readonly code: number; readonly message: string; readonly data?: unknown };
}

function isJsonRpcErrorEnvelope(value: unknown): value is JsonRpcErrorEnvelope {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (!("jsonrpc" in value) || !("error" in value)) return false;
  if (value.jsonrpc !== "2.0" || "result" in value) return false;
  const { error } = value;
  if (typeof error !== "object" || error === null || Array.isArray(error)) return false;
  if (!("code" in error) || !("message" in error)) return false;
  return (
    typeof error.code === "number" &&
    Number.isFinite(error.code) &&
    typeof error.message === "string"
  );
}

export function readJsonRpcErrorResponse(
  response: Response,
): Effect.Effect<JsonRpcErrorEnvelope | null> {
  if (response.body === null || responseMediaType(response) !== "application/json") {
    return discardResponseBody(response).pipe(Effect.as(null));
  }
  return Stream.runHead(responsePayloads(response, () => null)).pipe(
    Effect.timeoutOption(ERROR_RESPONSE_BODY_TIMEOUT),
    Effect.map((result) =>
      Option.isSome(result) &&
      Option.isSome(result.value) &&
      isJsonRpcErrorEnvelope(result.value.value)
        ? result.value.value
        : null,
    ),
    Effect.orElseSucceed(() => null),
  );
}

export function responsePayloads<E>(
  response: Response,
  onError: (cause: unknown) => E,
): Stream.Stream<unknown, E> {
  if (response.status === 202 || response.status === 204) {
    return Stream.unwrap(discardResponseBody(response).pipe(Effect.as(Stream.empty)));
  }
  const body = response.body;
  if (body === null) return Stream.empty;
  const text = Stream.fromReadableStream({ evaluate: () => body, onError }).pipe(Stream.decodeText);
  const records =
    responseMediaType(response) === "text/event-stream"
      ? text.pipe(Stream.mapAccum((): SseEventBuffer => ({ parts: [], overlap: "" }), sseDataLines))
      : Stream.fromEffect(
          text.pipe(
            Stream.runFold(
              () => "",
              (buffer, chunk) => buffer + chunk,
            ),
          ),
        ).pipe(Stream.filter((value) => value.trim().length > 0));
  return records.pipe(
    Stream.mapEffect((record) =>
      Effect.try({ try: (): unknown => JSON.parse(record), catch: onError }),
    ),
  );
}
