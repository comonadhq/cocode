import { describe, expect, it } from "vite-plus/test";

import { buildEnvelope, parseDsn } from "./sentry.ts";

describe("relay Sentry envelope", () => {
  it("parses a DSN into the envelope endpoint", () => {
    expect(parseDsn("https://abc@o1.ingest.de.sentry.io/42")).toEqual({
      url: "https://o1.ingest.de.sentry.io/api/42/envelope/",
      publicKey: "abc",
      dsn: "https://abc@o1.ingest.de.sentry.io/42",
    });
    expect(parseDsn("not a dsn")).toBeNull();
  });

  it("builds a three-line envelope with the exception", () => {
    const dsn = parseDsn("https://abc@o1.ingest.de.sentry.io/42")!;
    const lines = buildEnvelope(
      dsn,
      { type: "Error", message: "boom" },
      "2026-10-26T12:00:00.000Z",
    ).split("\n");
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[1]!)).toEqual({ type: "event" });
    expect(JSON.parse(lines[2]!).exception.values[0]).toMatchObject({
      type: "Error",
      value: "boom",
    });
  });
});
