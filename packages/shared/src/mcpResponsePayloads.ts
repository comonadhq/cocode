// @effect-diagnostics globalJsonInEffect:off -- Serializes opaque MCP payloads at the protocol edge.
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const SSE_EVENT_SEPARATOR = /(?:\r\n|\r(?!\n)|\n){2}/u;

function sseDataLines(buffer: string, chunk: string): readonly [string, ReadonlyArray<string>] {
  let buffered = buffer + chunk;
  const messages: string[] = [];
  let separator = SSE_EVENT_SEPARATOR.exec(buffered);
  while (separator !== null) {
    const rawEvent = buffered.slice(0, separator.index);
    buffered = buffered.slice(separator.index + separator[0].length);
    const data = rawEvent
      .split(/\r\n|\r|\n/u)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).trimStart())
      .join("\n");
    if (data.length > 0) messages.push(data);
    separator = SSE_EVENT_SEPARATOR.exec(buffered);
  }
  return [buffered, messages];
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
      ? text.pipe(Stream.mapAccum(() => "", sseDataLines))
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
