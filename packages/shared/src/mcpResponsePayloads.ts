// oxlint-disable effecttsgo/global-json-in-effect -- parses opaque MCP response payloads that each caller decodes with its own schema
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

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

export const discardResponseBody = (response: Response): Effect.Effect<void> =>
  Effect.promise(() => response.body?.cancel().catch(() => undefined) ?? Promise.resolve());

export function responsePayloads<E>(
  response: Response,
  onError: (cause: unknown) => E,
): Stream.Stream<unknown, E> {
  if (response.status === 202 || response.status === 204) {
    return Stream.unwrap(discardResponseBody(response).pipe(Effect.as(Stream.empty)));
  }
  const body = response.body;
  if (body === null) return Stream.empty;
  const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  const text = Stream.fromReadableStream({ evaluate: () => body, onError }).pipe(Stream.decodeText);
  const records =
    mediaType === "text/event-stream"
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
