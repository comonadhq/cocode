import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { CredentialOwner } from "./legacyWire.ts";

describe("CredentialOwner", () => {
  it("decodes a persisted t3 owner as cocode", () => {
    expect(Schema.decodeSync(CredentialOwner)("t3")).toBe("cocode");
    expect(Schema.decodeSync(CredentialOwner)("provider")).toBe("provider");
    expect(Schema.encodeSync(CredentialOwner)("cocode")).toBe("cocode");
  });
});
