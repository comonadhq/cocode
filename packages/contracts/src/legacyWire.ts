import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

export const LEGACY_CREDENTIAL_OWNER = "t3";

const WireCredentialOwner = Schema.Literals(["provider", "cocode", LEGACY_CREDENTIAL_OWNER]);
const CredentialOwnerLiteral = Schema.Literals(["provider", "cocode"]);

/** Persisted provider auth state used "t3" as the app owner. Decode it as "cocode". */
export const CredentialOwner = WireCredentialOwner.pipe(
  Schema.decodeTo(
    CredentialOwnerLiteral,
    SchemaTransformation.transformEffect({
      decode: (owner) => Effect.succeed(owner === LEGACY_CREDENTIAL_OWNER ? "cocode" : owner),
      encode: (owner) => Effect.succeed(owner),
    }),
  ),
);
export type CredentialOwner = typeof CredentialOwner.Type;
