// oxlint-disable effecttsgo/node-builtin-import -- CRX3 signature verification requires Node's SPKI crypto primitives.
import { BrowserExtensionError } from "@cocode/contracts/browserExtension";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "node:crypto";

const CRX3_MAGIC = Buffer.from("Cr24", "ascii");
const CRX3_VERSION = 3;
const CRX3_SIGNED_DATA_PREFIX = Buffer.from("CRX3 SignedData\0", "ascii");
const MAX_CRX3_HEADER_BYTES = 1 * 1024 * 1024;
const MAX_CRX3_PROOFS = 32;

const CHROMIUM_ECDSA_2017_PUBLISHER_HASH_BYTES = new Uint8Array([
  0x61, 0xf7, 0xf2, 0xa6, 0xbf, 0xcf, 0x74, 0xcd, 0x0b, 0xc1, 0xfe, 0x24, 0x97, 0xcc, 0x9b, 0x04,
  0x25, 0x4c, 0x65, 0x8f, 0x79, 0xf2, 0x14, 0x53, 0x92, 0x86, 0x7e, 0xa8, 0x36, 0x63, 0x67, 0xcf,
]);

const CHROME_ID_ALPHABET = "abcdefghijklmnop";

function extensionIdFromDigest16(bytes: Uint8Array): string {
  if (bytes.byteLength < 16) {
    throw new Error("Expected at least 16 bytes for Chrome extension ID derivation.");
  }
  let id = "";
  for (let i = 0; i < 16; i += 1) {
    const byte = bytes[i] ?? 0;
    id += CHROME_ID_ALPHABET.charAt((byte >>> 4) & 0x0f);
    id += CHROME_ID_ALPHABET.charAt(byte & 0x0f);
  }
  return id;
}

export function extensionIdFromPublicKeyDer(spkiDer: Uint8Array): string {
  const digest = NodeCrypto.createHash("sha256").update(spkiDer).digest();
  return extensionIdFromDigest16(digest);
}

interface ProofEntry {
  readonly algorithm: "rsa" | "ecdsa";
  readonly publicKey: Uint8Array;
  readonly signature: Uint8Array;
}

interface ParsedHeader {
  readonly proofs: ReadonlyArray<ProofEntry>;
  readonly signedHeaderData: Uint8Array;
}

class ProtoReader {
  private readonly data: Uint8Array;
  private offset = 0;

  constructor(data: Uint8Array) {
    this.data = data;
  }

  get done(): boolean {
    return this.offset >= this.data.byteLength;
  }

  readUint32Varint(): number {
    let result = 0;
    let shift = 0;
    for (let i = 0; i < 5; i += 1) {
      if (this.offset >= this.data.byteLength) {
        throw new Error("Truncated protobuf varint.");
      }
      const byte = this.data[this.offset] ?? 0;
      this.offset += 1;
      if (i === 4 && (byte & 0xf0) !== 0) {
        throw new Error("Protobuf varint exceeds 32-bit bound.");
      }
      result += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) {
        return result;
      }
      shift += 7;
    }
    throw new Error("Protobuf varint exceeds 32-bit bound.");
  }

  skipVarint64(): void {
    for (let i = 0; i < 10; i += 1) {
      if (this.offset >= this.data.byteLength) {
        throw new Error("Truncated protobuf varint.");
      }
      const byte = this.data[this.offset] ?? 0;
      this.offset += 1;
      if (i === 9 && (byte & 0xfe) !== 0) {
        throw new Error("Protobuf varint exceeds 64-bit bound.");
      }
      if ((byte & 0x80) === 0) return;
    }
    throw new Error("Protobuf varint exceeds 64-bit bound.");
  }

  readBytes(): Uint8Array {
    const length = this.readUint32Varint();
    if (length < 0 || this.offset + length > this.data.byteLength) {
      throw new Error("Truncated protobuf length-delimited field.");
    }
    const slice = this.data.subarray(this.offset, this.offset + length);
    this.offset += length;
    return slice;
  }

  skip(wireType: number): void {
    switch (wireType) {
      case 0:
        this.skipVarint64();
        return;
      case 1:
        if (this.offset + 8 > this.data.byteLength) throw new Error("Truncated fixed64 field.");
        this.offset += 8;
        return;
      case 2:
        this.readBytes();
        return;
      case 5:
        if (this.offset + 4 > this.data.byteLength) throw new Error("Truncated fixed32 field.");
        this.offset += 4;
        return;
      default:
        throw new Error(`Unsupported protobuf wire type ${wireType}.`);
    }
  }
}

function parseProof(data: Uint8Array, algorithm: "rsa" | "ecdsa"): ProofEntry {
  const reader = new ProtoReader(data);
  let publicKey: Uint8Array | undefined;
  let signature: Uint8Array | undefined;
  while (!reader.done) {
    const tag = reader.readUint32Varint();
    const fieldNumber = tag >>> 3;
    const wireType = tag & 0x07;
    if (fieldNumber === 1 && wireType === 2) {
      publicKey = reader.readBytes();
    } else if (fieldNumber === 2 && wireType === 2) {
      signature = reader.readBytes();
    } else {
      reader.skip(wireType);
    }
  }
  if (
    publicKey === undefined ||
    publicKey.byteLength === 0 ||
    signature === undefined ||
    signature.byteLength === 0
  ) {
    throw new Error("CRX3 proof is missing a public key or signature.");
  }
  return { algorithm, publicKey, signature };
}

function parseCrxFileHeader(headerBytes: Uint8Array): ParsedHeader {
  const reader = new ProtoReader(headerBytes);
  const proofs: ProofEntry[] = [];
  let signedHeaderData: Uint8Array | undefined;
  while (!reader.done) {
    const tag = reader.readUint32Varint();
    const fieldNumber = tag >>> 3;
    const wireType = tag & 0x07;
    if ((fieldNumber === 2 || fieldNumber === 3) && wireType === 2) {
      if (proofs.length >= MAX_CRX3_PROOFS) {
        throw new Error("CRX3 header contains too many signature proofs.");
      }
      proofs.push(parseProof(reader.readBytes(), fieldNumber === 2 ? "rsa" : "ecdsa"));
    } else if (fieldNumber === 10000 && wireType === 2) {
      signedHeaderData = reader.readBytes();
    } else {
      reader.skip(wireType);
    }
  }
  if (signedHeaderData === undefined) {
    throw new Error("CRX3 header is missing signed_header_data.");
  }
  return { proofs, signedHeaderData };
}

function parseSignedDataCrxId(signedHeaderData: Uint8Array): Uint8Array {
  const reader = new ProtoReader(signedHeaderData);
  let crxId: Uint8Array | undefined;
  while (!reader.done) {
    const tag = reader.readUint32Varint();
    const fieldNumber = tag >>> 3;
    const wireType = tag & 0x07;
    if (fieldNumber === 1 && wireType === 2) {
      crxId = reader.readBytes();
    } else {
      reader.skip(wireType);
    }
  }
  if (crxId === undefined || crxId.byteLength !== 16) {
    throw new Error("CRX3 signed_header_data does not contain a 16-byte crx_id.");
  }
  return crxId;
}

export interface VerifyCrx3Options {
  readonly expectedExtensionId?: string;
  readonly requirePublisherProof?: boolean;
  readonly publisherKeyHashes?: ReadonlySet<string>;
}

export interface VerifiedCrx3 {
  readonly extensionId: string;
  readonly zipBytes: Buffer;
  readonly hasPublisherProof: boolean;
  readonly signerPublicKeyDer: Uint8Array;
}

const DEFAULT_PUBLISHER_KEY_HASHES: ReadonlySet<string> = new Set([
  Buffer.from(CHROMIUM_ECDSA_2017_PUBLISHER_HASH_BYTES).toString("hex"),
]);

export const verifyCrx3 = Effect.fn("browserExtensions.verifyCrx3")(function* (
  bytes: Uint8Array,
  options: VerifyCrx3Options = {},
) {
  const invalid = (detail: string, cause?: unknown) =>
    new BrowserExtensionError({
      reason: "invalid-crx",
      detail,
      ...(cause === undefined ? {} : { cause }),
    });

  if (bytes.byteLength < 12) {
    return yield* invalid("CRX3 package is too small to contain a valid header.");
  }
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (!buffer.subarray(0, 4).equals(CRX3_MAGIC)) {
    return yield* invalid("Archive does not start with the Cr24 CRX3 magic header.");
  }
  const version = buffer.readUInt32LE(4);
  if (version !== CRX3_VERSION) {
    return yield* invalid(`Unsupported CRX version ${version}. Only CRX3 is supported.`);
  }
  const headerLength = buffer.readUInt32LE(8);
  if (
    headerLength === 0 ||
    headerLength > MAX_CRX3_HEADER_BYTES ||
    12 + headerLength >= buffer.byteLength
  ) {
    return yield* invalid("CRX3 header length is out of bounds.");
  }

  const headerBytes = buffer.subarray(12, 12 + headerLength);
  const zipBytes = buffer.subarray(12 + headerLength);

  const parsed = yield* Effect.try({
    try: () => {
      const header = parseCrxFileHeader(headerBytes);
      const crxId = parseSignedDataCrxId(header.signedHeaderData);
      return { ...header, crxId };
    },
    catch: (cause) => invalid("Could not decode CRX3 protobuf header.", cause),
  });

  if (parsed.proofs.length === 0) {
    return yield* invalid("CRX3 package contains no cryptographic signature proofs.");
  }

  const signedHeaderLenBuf = Buffer.alloc(4);
  signedHeaderLenBuf.writeUInt32LE(parsed.signedHeaderData.byteLength, 0);
  const signedPayload = Buffer.concat([
    CRX3_SIGNED_DATA_PREFIX,
    signedHeaderLenBuf,
    parsed.signedHeaderData,
    zipBytes,
  ]);

  const extensionId = extensionIdFromDigest16(parsed.crxId);
  if (options.expectedExtensionId !== undefined && extensionId !== options.expectedExtensionId) {
    return yield* invalid(
      `CRX3 extension ID ${extensionId} does not match expected ID ${options.expectedExtensionId}.`,
    );
  }

  const publisherKeyHashes = options.publisherKeyHashes ?? DEFAULT_PUBLISHER_KEY_HASHES;
  let signerPublicKeyDer: Uint8Array | undefined;
  let hasPublisherProof = false;

  for (const proof of parsed.proofs) {
    const verification = yield* Effect.try({
      try: () => {
        const keyObject = NodeCrypto.createPublicKey({
          key: Buffer.from(proof.publicKey),
          format: "der",
          type: "spki",
        });
        const expectedKeyType = proof.algorithm === "rsa" ? "rsa" : "ec";
        if (keyObject.asymmetricKeyType !== expectedKeyType) {
          throw new Error(
            `CRX3 ${proof.algorithm} proof key has unexpected type ${String(keyObject.asymmetricKeyType)}.`,
          );
        }
        const ok = NodeCrypto.verify("sha256", signedPayload, keyObject, proof.signature);
        if (!ok) {
          throw new Error("CRX3 signature verification failed.");
        }
        const keyHash = NodeCrypto.createHash("sha256").update(proof.publicKey).digest();
        return {
          keyHashHex: keyHash.toString("hex"),
          derivedId: extensionIdFromDigest16(keyHash),
        };
      },
      catch: (cause) => invalid("CRX3 cryptographic proof verification failed.", cause),
    });

    if (verification.derivedId === extensionId && signerPublicKeyDer === undefined) {
      signerPublicKeyDer = proof.publicKey;
    }
    if (publisherKeyHashes.has(verification.keyHashHex)) {
      hasPublisherProof = true;
    }
  }

  if (signerPublicKeyDer === undefined) {
    return yield* invalid(
      "CRX3 package has no verified signature matching its declared extension ID.",
    );
  }

  if (options.requirePublisherProof === true && !hasPublisherProof) {
    return yield* new BrowserExtensionError({
      reason: "publisher-proof-missing",
      detail: "Chrome Web Store extension is missing a verified Google publisher proof.",
    });
  }

  return { extensionId, zipBytes, hasPublisherProof, signerPublicKeyDer } satisfies VerifiedCrx3;
});
