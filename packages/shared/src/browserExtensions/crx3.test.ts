// oxlint-disable effecttsgo/node-builtin-import -- Builds signed RSA/ECDSA CRX3 test fixtures.
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "node:crypto";
import { describe, expect } from "vite-plus/test";

import { extensionIdFromPublicKeyDer, verifyCrx3 } from "./crx3.ts";

function encodeVarint(value: number): Buffer {
  const out: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return Buffer.from(out);
}

function encodeLengthDelimited(fieldNumber: number, payload: Uint8Array): Buffer {
  const tag = encodeVarint((fieldNumber << 3) | 2);
  const len = encodeVarint(payload.byteLength);
  return Buffer.concat([tag, len, payload]);
}

function buildCrx3(input: {
  readonly zipBytes: Buffer;
  readonly developerKey: {
    readonly algorithm: "rsa" | "ecdsa";
    readonly publicKeyDer: Buffer;
    readonly privateKey: NodeCrypto.KeyObject;
  };
  readonly publisherKey?: {
    readonly algorithm: "rsa" | "ecdsa";
    readonly publicKeyDer: Buffer;
    readonly privateKey: NodeCrypto.KeyObject;
  };
  readonly overrideFieldForDeveloper?: 2 | 3;
}): {
  readonly crxBytes: Buffer;
  readonly extensionId: string;
  readonly publisherHashHex?: string;
} {
  const devHash = NodeCrypto.createHash("sha256").update(input.developerKey.publicKeyDer).digest();
  const crxId = devHash.subarray(0, 16);
  const signedHeaderData = encodeLengthDelimited(1, crxId);
  const signedHeaderLen = Buffer.alloc(4);
  signedHeaderLen.writeUInt32LE(signedHeaderData.byteLength, 0);
  const signedPayload = Buffer.concat([
    Buffer.from("CRX3 SignedData\0", "ascii"),
    signedHeaderLen,
    signedHeaderData,
    input.zipBytes,
  ]);

  const signProof = (
    spec: {
      readonly algorithm: "rsa" | "ecdsa";
      readonly publicKeyDer: Buffer;
      readonly privateKey: NodeCrypto.KeyObject;
    },
    overrideField?: 2 | 3,
  ) => {
    const signature = NodeCrypto.sign("sha256", signedPayload, spec.privateKey);
    const proofMsg = Buffer.concat([
      encodeLengthDelimited(1, spec.publicKeyDer),
      encodeLengthDelimited(2, signature),
    ]);
    const field = overrideField ?? (spec.algorithm === "rsa" ? 2 : 3);
    return encodeLengthDelimited(field, proofMsg);
  };

  const parts: Buffer[] = [signProof(input.developerKey, input.overrideFieldForDeveloper)];
  let publisherHashHex: string | undefined;
  if (input.publisherKey) {
    parts.push(signProof(input.publisherKey));
    publisherHashHex = NodeCrypto.createHash("sha256")
      .update(input.publisherKey.publicKeyDer)
      .digest("hex");
  }
  parts.push(encodeLengthDelimited(10000, signedHeaderData));

  const header = Buffer.concat(parts);
  const preamble = Buffer.alloc(12);
  preamble.write("Cr24", 0, "ascii");
  preamble.writeUInt32LE(3, 4);
  preamble.writeUInt32LE(header.byteLength, 8);

  return {
    crxBytes: Buffer.concat([preamble, header, input.zipBytes]),
    extensionId: extensionIdFromPublicKeyDer(input.developerKey.publicKeyDer),
    ...(publisherHashHex === undefined ? {} : { publisherHashHex }),
  };
}

function generateRsaKey() {
  const pair = NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    algorithm: "rsa" as const,
    publicKeyDer: pair.publicKey.export({ format: "der", type: "spki" }),
    privateKey: pair.privateKey,
  };
}

function generateEcKey() {
  const pair = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    algorithm: "ecdsa" as const,
    publicKeyDer: pair.publicKey.export({ format: "der", type: "spki" }),
    privateKey: pair.privateKey,
  };
}

describe("verifyCrx3", () => {
  const sampleZip = Buffer.from("PK\x05\x06" + "\0".repeat(18), "binary");

  it.effect("verifies RSA CRX3 signature and derives the expected extension ID", () =>
    Effect.gen(function* () {
      const dev = generateRsaKey();
      const { crxBytes, extensionId } = buildCrx3({ zipBytes: sampleZip, developerKey: dev });
      const verified = yield* verifyCrx3(crxBytes, { expectedExtensionId: extensionId });
      expect(verified.extensionId).toBe(extensionId);
      expect(verified.zipBytes.equals(sampleZip)).toBe(true);
      expect(verified.hasPublisherProof).toBe(false);
    }),
  );

  it.effect(
    "[control:b04-crx3] verifies ECDSA CRX3 with Google publisher proof and rejects missing publisher proof",
    () =>
      Effect.gen(function* () {
        const dev = generateEcKey();
        const pub = generateEcKey();
        const withPub = buildCrx3({
          zipBytes: sampleZip,
          developerKey: dev,
          publisherKey: pub,
        });
        const verified = yield* verifyCrx3(withPub.crxBytes, {
          expectedExtensionId: withPub.extensionId,
          requirePublisherProof: true,
          publisherKeyHashes: new Set([withPub.publisherHashHex!]),
        });
        expect(verified.hasPublisherProof).toBe(true);

        const withoutPub = buildCrx3({ zipBytes: sampleZip, developerKey: dev });
        const missingErr = yield* verifyCrx3(withoutPub.crxBytes, {
          requirePublisherProof: true,
          publisherKeyHashes: new Set([withPub.publisherHashHex!]),
        }).pipe(Effect.flip);
        expect(missingErr.reason).toBe("publisher-proof-missing");
      }),
  );

  it.effect(
    "rejects tampered payloads, mismatched IDs, wrong key algorithms, and CRX2 headers",
    () =>
      Effect.gen(function* () {
        const dev = generateEcKey();
        const built = buildCrx3({ zipBytes: sampleZip, developerKey: dev });

        const tampered = Buffer.from(built.crxBytes);
        tampered[tampered.byteLength - 1] = tampered[tampered.byteLength - 1]! ^ 0xff;
        const tamperErr = yield* verifyCrx3(tampered).pipe(Effect.flip);
        expect(tamperErr.reason).toBe("invalid-crx");

        const wrongIdErr = yield* verifyCrx3(built.crxBytes, {
          expectedExtensionId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        }).pipe(Effect.flip);
        expect(wrongIdErr.reason).toBe("invalid-crx");

        const badAlg = buildCrx3({
          zipBytes: sampleZip,
          developerKey: dev,
          overrideFieldForDeveloper: 2,
        });
        const badAlgErr = yield* verifyCrx3(badAlg.crxBytes).pipe(Effect.flip);
        expect(badAlgErr.reason).toBe("invalid-crx");

        const crx2 = Buffer.from(built.crxBytes);
        crx2.writeUInt32LE(2, 4);
        const crx2Err = yield* verifyCrx3(crx2).pipe(Effect.flip);
        expect(crx2Err.reason).toBe("invalid-crx");

        const aliasedTagHeader = Buffer.from([0x92, 0x80, 0x80, 0x80, 0x10, 0x00]);
        const aliasedCrx = Buffer.alloc(12 + aliasedTagHeader.byteLength + sampleZip.byteLength);
        Buffer.from("Cr24", "ascii").copy(aliasedCrx, 0);
        aliasedCrx.writeUInt32LE(3, 4);
        aliasedCrx.writeUInt32LE(aliasedTagHeader.byteLength, 8);
        aliasedTagHeader.copy(aliasedCrx, 12);
        sampleZip.copy(aliasedCrx, 12 + aliasedTagHeader.byteLength);
        const aliasedErr = yield* verifyCrx3(aliasedCrx).pipe(Effect.flip);
        expect(aliasedErr.reason).toBe("invalid-crx");
        expect(aliasedErr.detail).not.toContain("TypeError");

        const headerLen = built.crxBytes.readUInt32LE(8);
        const unknown64BitVarint = Buffer.from([
          0x48, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01,
        ]);
        const extendedHeader = Buffer.concat([
          built.crxBytes.subarray(12, 12 + headerLen),
          unknown64BitVarint,
        ]);
        const extendedCrx = Buffer.alloc(12 + extendedHeader.byteLength + sampleZip.byteLength);
        Buffer.from("Cr24", "ascii").copy(extendedCrx, 0);
        extendedCrx.writeUInt32LE(3, 4);
        extendedCrx.writeUInt32LE(extendedHeader.byteLength, 8);
        extendedHeader.copy(extendedCrx, 12);
        sampleZip.copy(extendedCrx, 12 + extendedHeader.byteLength);
        const verifiedExtended = yield* verifyCrx3(extendedCrx);
        expect(verifiedExtended.extensionId).toBe(built.extensionId);
      }),
  );
});
