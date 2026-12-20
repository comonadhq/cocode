import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { CredentialOwner } from "./legacyWire.ts";

const decodeCredentialOwner = Schema.decodeSync(CredentialOwner);
const encodeCredentialOwner = Schema.encodeSync(CredentialOwner);

describe("CredentialOwner", () => {
  it("decodes a persisted t3 owner as cocode", () => {
    expect(decodeCredentialOwner("t3")).toBe("cocode");
    expect(decodeCredentialOwner("provider")).toBe("provider");
    expect(encodeCredentialOwner("cocode")).toBe("cocode");
  });
});
