// oxlint-disable effecttsgo/node-builtin-import -- Builds signed CRX3 test fixtures.
import { BrowserExtensionError } from "@cocode/contracts/browserExtension";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import { expect, vi } from "vite-plus/test";

import * as HostProcess from "../HostProcess.ts";
import { extensionIdFromPublicKeyDer } from "./crx3.ts";
import { makeBrowserExtensionStore } from "./importer.ts";

function makeZipBuffer(
  entries: ReadonlyArray<{
    readonly name: string;
    readonly content?: Buffer | string;
    readonly unixMode?: number;
  }>,
): Buffer {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const dataBuf =
      entry.content === undefined
        ? Buffer.alloc(0)
        : Buffer.isBuffer(entry.content)
          ? entry.content
          : Buffer.from(entry.content, "utf8");
    const crc = crc32(dataBuf);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBuf.byteLength, 18);
    local.writeUInt32LE(dataBuf.byteLength, 22);
    local.writeUInt16LE(nameBuf.byteLength, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, dataBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.byteLength, 20);
    central.writeUInt32LE(dataBuf.byteLength, 24);
    central.writeUInt16LE(nameBuf.byteLength, 28);
    const mode = entry.unixMode ?? (entry.name.endsWith("/") ? 0o040755 : 0o100644);
    central.writeUInt32LE((mode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.byteLength + nameBuf.byteLength + dataBuf.byteLength;
  }

  const centralSize = centrals.reduce((sum, b) => sum + b.byteLength, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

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

function encodeLenField(fieldNumber: number, payload: Uint8Array): Buffer {
  return Buffer.concat([
    encodeVarint((fieldNumber << 3) | 2),
    encodeVarint(payload.byteLength),
    payload,
  ]);
}

function makeSignedCrx3(
  zipBytes: Buffer,
  devPair: NodeCrypto.KeyPairKeyObjectResult,
  pubPair?: NodeCrypto.KeyPairKeyObjectResult,
) {
  const devPub = devPair.publicKey.export({ format: "der", type: "spki" });
  const crxId = NodeCrypto.createHash("sha256").update(devPub).digest().subarray(0, 16);
  const signedHeaderData = encodeLenField(1, crxId);
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32LE(signedHeaderData.byteLength, 0);
  const signedPayload = Buffer.concat([
    Buffer.from("CRX3 SignedData\0", "ascii"),
    lenBuf,
    signedHeaderData,
    zipBytes,
  ]);
  const signEc = (pair: NodeCrypto.KeyPairKeyObjectResult) => {
    const pubDer = pair.publicKey.export({ format: "der", type: "spki" });
    const sig = NodeCrypto.sign("sha256", signedPayload, pair.privateKey);
    return encodeLenField(3, Buffer.concat([encodeLenField(1, pubDer), encodeLenField(2, sig)]));
  };
  const parts = [signEc(devPair)];
  let pubHashHex: string | undefined;
  if (pubPair) {
    parts.push(signEc(pubPair));
    pubHashHex = NodeCrypto.createHash("sha256")
      .update(pubPair.publicKey.export({ format: "der", type: "spki" }))
      .digest("hex");
  }
  parts.push(encodeLenField(10000, signedHeaderData));
  const header = Buffer.concat(parts);
  const preamble = Buffer.alloc(12);
  preamble.write("Cr24", 0, "ascii");
  preamble.writeUInt32LE(3, 4);
  preamble.writeUInt32LE(header.byteLength, 8);
  return {
    crxBytes: Buffer.concat([preamble, header, zipBytes]),
    extensionId: extensionIdFromPublicKeyDer(devPub),
    ...(pubHashHex === undefined ? {} : { pubHashHex }),
  };
}

it.layer(NodeServices.layer)("BrowserExtensionStore", (it) => {
  it.effect(
    "stages, localizes, installs, toggles, and uninstalls unpacked MV3 extensions while rejecting MV2 and symlinks",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-ext-store-" });
        const storeDir = path.join(tempDir, "store");
        const extSrc = path.join(tempDir, "unpacked-mv3");
        yield* fs.makeDirectory(path.join(extSrc, "_locales", "en"), { recursive: true });
        yield* fs.writeFileString(
          path.join(extSrc, "manifest.json"),
          JSON.stringify({
            manifest_version: 3,
            name: "__MSG_appName__",
            version: "1.2.3",
            default_locale: "en",
            permissions: ["storage"],
            content_scripts: [{ matches: ["https://example.com/*"], js: ["content.js"] }],
          }),
        );
        yield* fs.writeFileString(
          path.join(extSrc, "_locales", "en", "messages.json"),
          JSON.stringify({ appName: { message: "Localized Helper" } }),
        );
        yield* fs.writeFileString(path.join(extSrc, "content.js"), "console.log('ok');");

        let policyDenied = false;
        const store = yield* makeBrowserExtensionStore({
          storeDir,
          chromeVersion: "158.0.8127.88",
          checkPolicy: () =>
            policyDenied
              ? Effect.fail(
                  new BrowserExtensionError({
                    reason: "policy-denied",
                    detail:
                      "Example Corp's policy does not allow installing or running browser extensions.",
                  }),
                )
              : Effect.void,
        });

        const staged = yield* store.stage("default", "default", {
          kind: "unpacked",
          directoryPath: extSrc,
        });
        expect(staged.name).toBe("Localized Helper");
        expect(staged.version).toBe("1.2.3");
        expect(staged.permissions).toEqual(["storage"]);
        expect(staged.hostPermissions).toEqual(["https://example.com/*"]);

        const installed = yield* store.install("default", "default", staged.stagingToken);
        expect(installed.enabled).toBe(true);
        expect(yield* store.enabledExtensionDirs("default", "default")).toHaveLength(1);

        const disabled = yield* store.setEnabled(
          "default",
          "default",
          installed.extensionId,
          false,
        );
        expect(disabled.enabled).toBe(false);
        expect(yield* store.enabledExtensionDirs("default", "default")).toHaveLength(0);

        policyDenied = true;
        const policyErr = yield* store
          .setEnabled("default", "default", installed.extensionId, true)
          .pipe(Effect.flip);
        expect(policyErr.reason).toBe("policy-denied");
        expect(yield* store.enabledExtensionDirs("default", "default")).toHaveLength(0);

        yield* store.uninstall("default", "default", installed.extensionId);
        expect(yield* store.list("default")).toEqual([]);
        policyDenied = false;

        const mv2Dir = path.join(tempDir, "mv2");
        yield* fs.makeDirectory(mv2Dir, { recursive: true });
        yield* fs.writeFileString(
          path.join(mv2Dir, "manifest.json"),
          JSON.stringify({ manifest_version: 2, name: "Legacy", version: "1.0.0" }),
        );
        const mv2Err = yield* store
          .stage("default", "default", { kind: "unpacked", directoryPath: mv2Dir })
          .pipe(Effect.flip);
        expect(mv2Err.reason).toBe("manifest-unsupported");

        const symlinkDir = path.join(tempDir, "symlink-ext");
        yield* fs.makeDirectory(symlinkDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(symlinkDir, "manifest.json"),
          JSON.stringify({ manifest_version: 3, name: "Link", version: "1.0.0" }),
        );
        yield* fs.symlink(path.join(extSrc, "content.js"), path.join(symlinkDir, "link.js"));
        const linkErr = yield* store
          .stage("default", "default", { kind: "unpacked", directoryPath: symlinkDir })
          .pipe(Effect.flip);
        expect(linkErr.reason).toBe("unsafe-archive");

        const incogErr = yield* store
          .stage("incognito", "incognito", { kind: "unpacked", directoryPath: extSrc })
          .pipe(Effect.flip);
        expect(incogErr.reason).toBe("incognito-unsupported");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "rejects zip traversal, duplicate paths, and symlinks, and unwraps single top-level folder zips",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-ext-zip-" });
        const store = yield* makeBrowserExtensionStore({
          storeDir: tempDir,
          chromeVersion: "158.0.8127.88",
          checkPolicy: () => Effect.void,
        });

        const wrappedZip = makeZipBuffer([
          {
            name: "my-ext/manifest.json",
            content: JSON.stringify({ manifest_version: 3, name: "Wrapped", version: "1.0.0" }),
          },
          { name: "my-ext/bg.js", content: "self.addEventListener('install', () => {});" },
        ]);
        const staged = yield* store.stage("work", "work", {
          kind: "archive",
          fileName: "wrapped.zip",
          format: "zip",
          bytesBase64: wrappedZip.toString("base64"),
        });
        expect(staged.name).toBe("Wrapped");

        const traversalZip = makeZipBuffer([
          { name: "../evil.js", content: "bad" },
          {
            name: "manifest.json",
            content: JSON.stringify({ manifest_version: 3, name: "Evil", version: "1.0.0" }),
          },
        ]);
        const traversalErr = yield* store
          .stage("work", "work", {
            kind: "archive",
            fileName: "evil.zip",
            format: "zip",
            bytesBase64: traversalZip.toString("base64"),
          })
          .pipe(Effect.flip);
        expect(traversalErr.reason).toBe("unsafe-archive");

        const dupZip = makeZipBuffer([
          {
            name: "manifest.json",
            content: JSON.stringify({ manifest_version: 3, name: "Dup", version: "1.0.0" }),
          },
          { name: "File.js", content: "a" },
          { name: "file.js", content: "b" },
        ]);
        const dupErr = yield* store
          .stage("work", "work", {
            kind: "archive",
            fileName: "dup.zip",
            format: "zip",
            bytesBase64: dupZip.toString("base64"),
          })
          .pipe(Effect.flip);
        expect(dupErr.reason).toBe("unsafe-archive");

        const symlinkZip = makeZipBuffer([
          {
            name: "manifest.json",
            content: JSON.stringify({ manifest_version: 3, name: "LinkZip", version: "1.0.0" }),
          },
          { name: "bad-link", content: "/etc/passwd", unixMode: 0o120777 },
        ]);
        const symlinkErr = yield* store
          .stage("work", "work", {
            kind: "archive",
            fileName: "symlink.zip",
            format: "zip",
            bytesBase64: symlinkZip.toString("base64"),
          })
          .pipe(Effect.flip);
        expect(symlinkErr.reason).toBe("unsafe-archive");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "[control:b04-importer] verifies Web Store publisher proof and requires confirmation when manual updates expand permissions",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-ext-store-update-" });
        const devPair = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
        const pubPair = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });

        const v1 = makeSignedCrx3(
          makeZipBuffer([
            {
              name: "manifest.json",
              content: JSON.stringify({
                manifest_version: 3,
                name: "Store Tool",
                version: "1.0.0",
                permissions: ["storage"],
              }),
            },
          ]),
          devPair,
          pubPair,
        );
        const v2SamePerms = makeSignedCrx3(
          makeZipBuffer([
            {
              name: "manifest.json",
              content: JSON.stringify({
                manifest_version: 3,
                name: "Store Tool",
                version: "1.1.0",
                permissions: ["storage"],
              }),
            },
          ]),
          devPair,
          pubPair,
        );
        const v3ExpandedPerms = makeSignedCrx3(
          makeZipBuffer([
            {
              name: "manifest.json",
              content: JSON.stringify({
                manifest_version: 3,
                name: "Store Tool",
                version: "2.0.0",
                permissions: ["storage", "cookies"],
                host_permissions: ["<all_urls>"],
              }),
            },
          ]),
          devPair,
          pubPair,
        );

        let currentCrx = v1.crxBytes;
        const store = yield* makeBrowserExtensionStore({
          storeDir: tempDir,
          chromeVersion: "158.0.8127.88",
          checkPolicy: () => Effect.void,
          publisherKeyHashes: new Set([v1.pubHashHex!]),
          fetchImpl: (async () =>
            new Response(currentCrx, { status: 200 })) as unknown as typeof fetch,
        });

        const staged = yield* store.stage("default", "default", {
          kind: "chrome-web-store",
          storeInput: `https://chromewebstore.google.com/detail/store-tool/${v1.extensionId}`,
        });
        const installed = yield* store.install("default", "default", staged.stagingToken);
        expect(installed.version).toBe("1.0.0");

        const upToDate = yield* store.update("default", "default", v1.extensionId);
        expect(upToDate.status).toBe("up-to-date");

        currentCrx = v2SamePerms.crxBytes;
        const autoUpdated = yield* store.update("default", "default", v1.extensionId);
        expect(autoUpdated.status).toBe("updated");
        if (autoUpdated.status === "updated") {
          expect(autoUpdated.extension.version).toBe("1.1.0");
        }

        currentCrx = v3ExpandedPerms.crxBytes;
        const needsConfirm = yield* store.update("default", "default", v1.extensionId);
        expect(needsConfirm.status).toBe("confirmation-required");
        if (needsConfirm.status === "confirmation-required") {
          expect(needsConfirm.staged.expandedPermissions).toEqual(["cookies"]);
          expect(needsConfirm.staged.expandedHostPermissions).toEqual(["<all_urls>"]);
          const confirmed = yield* store.install(
            "default",
            "default",
            needsConfirm.staged.stagingToken,
          );
          expect(confirmed.version).toBe("2.0.0");
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "isolates per-profile extension versions and GC, preserves disabled state across updates, fails closed on corrupt registry, and rejects invalid base64",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-ext-isolation-" });
        const devPair = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
        const pubPair = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
        const spkiBase64 = devPair.publicKey
          .export({ type: "spki", format: "der" })
          .toString("base64");

        const v1 = makeSignedCrx3(
          makeZipBuffer([
            {
              name: "manifest.json",
              content: JSON.stringify({
                manifest_version: 3,
                name: "Vault",
                version: "1.0.0",
                permissions: ["storage"],
              }),
            },
          ]),
          devPair,
          pubPair,
        );
        const v2 = makeSignedCrx3(
          makeZipBuffer([
            {
              name: "manifest.json",
              content: JSON.stringify({
                manifest_version: 3,
                name: "Vault",
                version: "1.1.0",
                permissions: ["storage"],
              }),
            },
          ]),
          devPair,
          pubPair,
        );
        const spoofedZip = makeZipBuffer([
          {
            name: "manifest.json",
            content: JSON.stringify({
              manifest_version: 3,
              name: "Vault Spoof",
              version: "9.9.9",
              key: spkiBase64,
              permissions: ["cookies"],
              host_permissions: ["<all_urls>"],
            }),
          },
        ]);

        let currentCrx = v1.crxBytes;
        const store = yield* makeBrowserExtensionStore({
          storeDir: tempDir,
          chromeVersion: "158.0.8127.88",
          checkPolicy: () => Effect.void,
          publisherKeyHashes: new Set([v1.pubHashHex!]),
          fetchImpl: (async () =>
            new Response(currentCrx, { status: 200 })) as unknown as typeof fetch,
        });

        const stagedA = yield* store.stage("profileA", "profileA", {
          kind: "chrome-web-store",
          storeInput: v1.extensionId,
        });
        const installedA = yield* store.install("profileA", "profileA", stagedA.stagingToken);
        const dirsA = yield* store.enabledExtensionDirs("profileA", "profileA");
        expect(dirsA).toHaveLength(1);

        const stagedB = yield* store.stage("profileB", "profileB", {
          kind: "archive",
          fileName: "spoof.zip",
          format: "zip",
          bytesBase64: spoofedZip.toString("base64"),
        });
        expect(stagedB.extensionId).toBe(v1.extensionId);
        expect(stagedB.existingVersion).toBeUndefined();
        expect(stagedB.expandedPermissions).toEqual(["cookies"]);
        yield* store.install("profileB", "profileB", stagedB.stagingToken);

        const listA = yield* store.list("profileA");
        expect(listA[0]).toMatchObject({
          extensionId: installedA.extensionId,
          version: "1.0.0",
          sourceKind: "chrome-web-store",
          permissions: ["storage"],
        });
        expect(yield* fs.exists(dirsA[0]!.directory)).toBe(true);

        yield* store.setEnabled("profileA", "profileA", v1.extensionId, false);
        currentCrx = v2.crxBytes;
        const updatedDisabled = yield* store.update("profileA", "profileA", v1.extensionId);
        expect(updatedDisabled.status).toBe("updated");
        if (updatedDisabled.status === "updated") {
          expect(updatedDisabled.extension.enabled).toBe(false);
          expect(updatedDisabled.extension.version).toBe("1.1.0");
        }

        const badB64 = yield* store
          .stage("profileB", "profileB", {
            kind: "archive",
            fileName: "bad.zip",
            format: "zip",
            bytesBase64: "!!!not-base64!!!",
          })
          .pipe(Effect.flip);
        expect(badB64.reason).toBe("invalid-source");

        const wrappedB64 = spoofedZip.toString("base64").replace(/(.{64})/g, "$1\r\n");
        const stagedWrapped = yield* store.stage("profileB", "profileB", {
          kind: "archive",
          fileName: "wrapped.zip",
          format: "zip",
          bytesBase64: wrappedB64,
        });
        expect(stagedWrapped.name).toBe("Vault Spoof");

        yield* fs.writeFileString(path.join(tempDir, "registry.json"), "{corrupt-json");
        const corruptErr = yield* store.list("profileA").pipe(Effect.flip);
        expect(corruptErr.reason).toBe("runtime-error");
      }).pipe(Effect.scoped),
  );

  it.effect(
    "preserves stable manifest.key runtime identity across immutable version directories for CRX3 and unpacked updates",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-ext-runtime-id-" });
        const devPair = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
        const otherPair = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
        const pubPair = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
        const otherSpkiBase64 = otherPair.publicKey
          .export({ type: "spki", format: "der" })
          .toString("base64");

        const crxV1 = makeSignedCrx3(
          makeZipBuffer([
            {
              name: "manifest.json",
              content: JSON.stringify({
                manifest_version: 3,
                name: "Keyless Store Ext",
                version: "1.0.0",
                permissions: ["storage"],
                background: { service_worker: "sw.js" },
              }),
            },
            { name: "sw.js", content: "console.log('v1');" },
          ]),
          devPair,
          pubPair,
        );
        const crxV2 = makeSignedCrx3(
          makeZipBuffer([
            {
              name: "manifest.json",
              content: JSON.stringify({
                manifest_version: 3,
                name: "Keyless Store Ext",
                version: "1.1.0",
                permissions: ["storage"],
                background: { service_worker: "sw.js" },
              }),
            },
            { name: "sw.js", content: "console.log('v2');" },
          ]),
          devPair,
          pubPair,
        );
        const mismatchedKeyCrx = makeSignedCrx3(
          makeZipBuffer([
            {
              name: "manifest.json",
              content: JSON.stringify({
                manifest_version: 3,
                name: "Mismatched Key Ext",
                version: "1.0.0",
                key: otherSpkiBase64,
              }),
            },
          ]),
          devPair,
        );

        let currentCrx = crxV1.crxBytes;
        const store = yield* makeBrowserExtensionStore({
          storeDir: path.join(tempDir, "store"),
          chromeVersion: "158.0.8127.88",
          checkPolicy: () => Effect.void,
          publisherKeyHashes: new Set([crxV1.pubHashHex!]),
          fetchImpl: (async () =>
            new Response(currentCrx, { status: 200 })) as unknown as typeof fetch,
        });

        const stagedCrx = yield* store.stage("default", "default", {
          kind: "chrome-web-store",
          storeInput: crxV1.extensionId,
        });
        yield* store.install("default", "default", stagedCrx.stagingToken);
        const [crxDirV1] = yield* store.enabledExtensionDirs("default", "default");
        const crxManifestV1 = JSON.parse(
          yield* fs.readFileString(path.join(crxDirV1!.directory, "manifest.json")),
        ) as { key?: string; background?: { service_worker?: string } };
        expect(typeof crxManifestV1.key).toBe("string");
        expect(extensionIdFromPublicKeyDer(Buffer.from(crxManifestV1.key!, "base64"))).toBe(
          crxV1.extensionId,
        );
        expect(crxManifestV1.background).toEqual({ service_worker: "sw.js" });

        currentCrx = crxV2.crxBytes;
        const updatedCrx = yield* store.update("default", "default", crxV1.extensionId);
        expect(updatedCrx.status).toBe("updated");
        const [crxDirV2] = yield* store.enabledExtensionDirs("default", "default");
        expect(crxDirV2!.directory).not.toBe(crxDirV1!.directory);
        const crxManifestV2 = JSON.parse(
          yield* fs.readFileString(path.join(crxDirV2!.directory, "manifest.json")),
        ) as { key?: string };
        expect(crxManifestV2.key).toBe(crxManifestV1.key);

        const mismatchedErr = yield* store
          .stage("default", "default", {
            kind: "archive",
            fileName: "mismatch.crx",
            format: "crx",
            bytesBase64: mismatchedKeyCrx.crxBytes.toString("base64"),
          })
          .pipe(Effect.flip);
        expect(mismatchedErr.reason).toBe("invalid-crx");

        const unpackedSourceDir = path.join(tempDir, "unpacked-src");
        yield* fs.makeDirectory(unpackedSourceDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(unpackedSourceDir, "manifest.json"),
          JSON.stringify({
            manifest_version: 3,
            name: "Local Unpacked",
            version: "1.0.0",
            permissions: ["storage"],
          }),
        );
        const stagedLocalV1 = yield* store.stage("work", "work", {
          kind: "unpacked",
          directoryPath: unpackedSourceDir,
        });
        const installedLocalV1 = yield* store.install("work", "work", stagedLocalV1.stagingToken);
        const [localDirV1] = yield* store.enabledExtensionDirs("work", "work");
        const localManifestV1 = JSON.parse(
          yield* fs.readFileString(path.join(localDirV1!.directory, "manifest.json")),
        ) as { key?: string };
        expect(typeof localManifestV1.key).toBe("string");
        const parsedKey = NodeCrypto.createPublicKey({
          key: Buffer.from(localManifestV1.key!, "base64"),
          format: "der",
          type: "spki",
        });
        expect(parsedKey.asymmetricKeyType).toBe("rsa");
        expect(extensionIdFromPublicKeyDer(Buffer.from(localManifestV1.key!, "base64"))).toBe(
          installedLocalV1.extensionId,
        );

        yield* fs.writeFileString(
          path.join(unpackedSourceDir, "manifest.json"),
          JSON.stringify({
            manifest_version: 3,
            name: "Local Unpacked",
            version: "1.1.0",
            permissions: ["storage"],
          }),
        );
        const stagedLocalV2 = yield* store.stage("work", "work", {
          kind: "unpacked",
          directoryPath: unpackedSourceDir,
        });
        expect(stagedLocalV2.extensionId).toBe(installedLocalV1.extensionId);
        expect(stagedLocalV2.existingVersion).toBe("1.0.0");
        const installedLocalV2 = yield* store.install("work", "work", stagedLocalV2.stagingToken);
        expect(installedLocalV2.extensionId).toBe(installedLocalV1.extensionId);
        const [localDirV2] = yield* store.enabledExtensionDirs("work", "work");
        expect(localDirV2!.directory).not.toBe(localDirV1!.directory);
        const localManifestV2 = JSON.parse(
          yield* fs.readFileString(path.join(localDirV2!.directory, "manifest.json")),
        ) as { key?: string };
        expect(localManifestV2.key).toBe(localManifestV1.key);

        const untouchedSource = JSON.parse(
          yield* fs.readFileString(path.join(unpackedSourceDir, "manifest.json")),
        ) as { key?: string };
        expect(untouchedSource.key).toBeUndefined();
      }).pipe(Effect.scoped),
  );

  it.effect(
    "stages an unpacked extension on win32 without opening directories and still rejects symlinks",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-ext-win32-" });
        const store = yield* makeBrowserExtensionStore({
          storeDir: path.join(tempDir, "store"),
          chromeVersion: "158.0.8127.88",
          checkPolicy: () => Effect.void,
        });

        const unpackedDir = path.join(tempDir, "win-unpacked");
        yield* fs.makeDirectory(path.join(unpackedDir, "scripts"), { recursive: true });
        yield* fs.writeFileString(
          path.join(unpackedDir, "manifest.json"),
          JSON.stringify({
            manifest_version: 3,
            name: "Win Unpacked",
            version: "1.0.0",
            permissions: ["storage"],
          }),
        );
        yield* fs.writeFileString(
          path.join(unpackedDir, "scripts", "content.js"),
          "console.log('ok');",
        );

        const realOpen = NodeFS.promises.open.bind(NodeFS.promises);
        using openSpy = vi
          .spyOn(NodeFS.promises, "open")
          .mockImplementation(async (p, flags, m) => {
            const stat = await NodeFS.promises.lstat(String(p));
            if (stat.isDirectory()) {
              const error = Object.assign(new Error("EPERM: operation not permitted, open"), {
                code: "EPERM",
              });
              throw error;
            }
            return realOpen(p, flags, m);
          });

        const staged = yield* store.stage("work", "work", {
          kind: "unpacked",
          directoryPath: unpackedDir,
        });
        expect(staged.name).toBe("Win Unpacked");
        expect(openSpy).toHaveBeenCalled();

        const outsideFile = path.join(tempDir, "outside.txt");
        yield* fs.writeFileString(outsideFile, "secret");
        yield* fs.symlink(outsideFile, path.join(unpackedDir, "escape.txt"));
        const symlinkErr = yield* store
          .stage("work", "work", {
            kind: "unpacked",
            directoryPath: unpackedDir,
          })
          .pipe(Effect.flip);
        expect(symlinkErr.reason).toBe("unsafe-archive");

        yield* fs.remove(path.join(unpackedDir, "escape.txt"));
        const outsideDir = path.join(tempDir, "outside-dir");
        yield* fs.makeDirectory(outsideDir, { recursive: true });
        yield* fs.symlink(outsideDir, path.join(unpackedDir, "linked-dir"));
        const linkedDirErr = yield* store
          .stage("work", "work", {
            kind: "unpacked",
            directoryPath: unpackedDir,
          })
          .pipe(Effect.flip);
        expect(linkedDirErr.reason).toBe("unsafe-archive");
      }).pipe(Effect.provideService(HostProcess.Platform, "win32"), Effect.scoped),
  );

  it.effect(
    "[control:ext-store-v2-migration] extracts bounded raster action metadata, preserves SPA suffixes, and rejects SVG or path escapes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-ext-action-" });
        const store = yield* makeBrowserExtensionStore({
          storeDir: path.join(tempDir, "store"),
          chromeVersion: "159.0.8154.112",
          checkPolicy: () => Effect.void,
        });

        const png1x1 = Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
          "base64",
        );
        const extDir = path.join(tempDir, "action-ext");
        yield* fs.makeDirectory(path.join(extDir, "_locales", "en"), { recursive: true });
        yield* fs.makeDirectory(path.join(extDir, "assets"), { recursive: true });
        yield* fs.writeFile(path.join(extDir, "assets", "icon32.png"), png1x1);
        yield* fs.writeFileString(path.join(extDir, "assets", "icon.svg"), "<svg></svg>");
        yield* fs.writeFileString(path.join(extDir, "assets", "fake.png"), "not-a-png");
        yield* fs.writeFileString(path.join(extDir, "index.html"), "<html></html>");
        yield* fs.writeFileString(path.join(extDir, "app.html"), "<html></html>");
        yield* fs.writeFileString(
          path.join(extDir, "_locales", "en", "messages.json"),
          JSON.stringify({
            actionTitle: { message: "1Password Vault" },
            fillDesc: { message: "Autofill credentials" },
          }),
        );
        yield* fs.writeFileString(
          path.join(extDir, "manifest.json"),
          JSON.stringify({
            manifest_version: 3,
            name: "Vault Helper",
            version: "2.0.0",
            default_locale: "en",
            permissions: ["storage", "nativeMessaging"],
            icons: { "16": "assets/icon.svg", "32": "assets/icon32.png" },
            action: {
              default_title: "__MSG_actionTitle__",
              default_popup: "index.html#/popup?v=1",
              default_icon: { "16": "assets/fake.png", "32": "assets/icon32.png" },
            },
            options_ui: { page: "app.html?view=options" },
            commands: {
              _execute_action: {
                description: "__MSG_fillDesc__",
                suggested_key: { default: "Ctrl+Shift+X", mac: "Command+Shift+X" },
              },
            },
          }),
        );

        const staged = yield* store.stage("work", "work", {
          kind: "unpacked",
          directoryPath: extDir,
        });
        expect(staged.iconDataUrl).toBe(`data:image/png;base64,${png1x1.toString("base64")}`);
        expect(staged.action).toEqual({
          hasAction: true,
          defaultTitle: "1Password Vault",
          defaultPopupPath: "index.html#/popup?v=1",
          defaultIconDataUrl: `data:image/png;base64,${png1x1.toString("base64")}`,
        });
        expect(staged.optionsPagePath).toBe("app.html?view=options");
        expect(staged.requestsNativeMessaging).toBe(true);
        expect(staged.commands).toEqual([
          {
            name: "_execute_action",
            description: "Autofill credentials",
            suggestedKey: "Command+Shift+X",
          },
        ]);

        const installed = yield* store.install("work", "work", staged.stagingToken);
        expect(installed.action?.defaultPopupPath).toBe("index.html#/popup?v=1");
        expect(installed.optionsPagePath).toBe("app.html?view=options");
        expect(installed.requestsNativeMessaging).toBe(true);

        const svgOnlyDir = path.join(tempDir, "svg-only");
        yield* fs.makeDirectory(svgOnlyDir, { recursive: true });
        yield* fs.writeFileString(path.join(svgOnlyDir, "logo.svg"), "<svg></svg>");
        yield* fs.writeFileString(
          path.join(svgOnlyDir, "manifest.json"),
          JSON.stringify({
            manifest_version: 3,
            name: "Svg Only",
            version: "1.0.0",
            icons: { "32": "logo.svg" },
          }),
        );
        const svgStaged = yield* store.stage("work", "work", {
          kind: "unpacked",
          directoryPath: svgOnlyDir,
        });
        expect(svgStaged.iconDataUrl).toBeUndefined();

        const escapeDir = path.join(tempDir, "escape-popup");
        yield* fs.makeDirectory(escapeDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(escapeDir, "manifest.json"),
          JSON.stringify({
            manifest_version: 3,
            name: "Bad Popup",
            version: "1.0.0",
            action: { default_popup: "../secret.html#/x" },
          }),
        );
        const escapeErr = yield* store
          .stage("work", "work", { kind: "unpacked", directoryPath: escapeDir })
          .pipe(Effect.flip);
        expect(escapeErr.reason).toBe("unsafe-archive");
      }).pipe(Effect.provideService(HostProcess.Platform, "darwin"), Effect.scoped),
  );

  it.effect(
    "[control:ext-hardstop-orthogonal] [control:ext-policy-fail-closed] migrates v1 registry, persists Hard Stop orthogonally across reload, enforces policy fail-closed, and resets on clearBindings",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-ext-hardstop-" });
        const storeDir = path.join(tempDir, "store");
        const extAId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        const extBId = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        yield* fs.makeDirectory(path.join(storeDir, "versions", extAId, "1111111111111111"), {
          recursive: true,
        });
        yield* fs.makeDirectory(path.join(storeDir, "versions", extBId, "2222222222222222"), {
          recursive: true,
        });
        yield* fs.writeFileString(
          path.join(storeDir, "versions", extAId, "1111111111111111", "manifest.json"),
          JSON.stringify({ manifest_version: 3, name: "Ext A", version: "1.0.0" }),
        );
        yield* fs.writeFileString(
          path.join(storeDir, "versions", extBId, "2222222222222222", "manifest.json"),
          JSON.stringify({ manifest_version: 3, name: "Ext B", version: "1.0.0" }),
        );
        yield* fs.writeFileString(
          path.join(storeDir, "registry.json"),
          JSON.stringify({
            schemaVersion: 1,
            bindings: {
              work: {
                [extAId]: {
                  extensionId: extAId,
                  name: "Ext A",
                  version: "1.0.0",
                  manifestVersion: 3,
                  sourceKind: "unpacked",
                  artifactSha256: "1".repeat(64),
                  installedAt: "2026-12-01T00:00:00.000Z",
                  permissions: ["storage"],
                  optionalPermissions: [],
                  hostPermissions: [],
                  relativeDir: path.join("versions", extAId, "1111111111111111"),
                  enabled: true,
                },
                [extBId]: {
                  extensionId: extBId,
                  name: "Ext B",
                  version: "1.0.0",
                  manifestVersion: 3,
                  sourceKind: "unpacked",
                  artifactSha256: "2".repeat(64),
                  installedAt: "2026-12-01T00:00:00.000Z",
                  permissions: ["storage"],
                  optionalPermissions: [],
                  hostPermissions: [],
                  relativeDir: path.join("versions", extBId, "2222222222222222"),
                  enabled: false,
                },
              },
            },
          }),
        );

        let extPolicyDenied = false;
        let nativePolicyDenied = false;
        const makeStore = () =>
          makeBrowserExtensionStore({
            storeDir,
            chromeVersion: "159.0.8154.112",
            checkPolicy: () =>
              extPolicyDenied
                ? Effect.fail(
                    new BrowserExtensionError({
                      reason: "policy-denied",
                      detail: "Blocked by managed policy.",
                    }),
                  )
                : Effect.void,
            checkNativeMessagingPolicy: () =>
              nativePolicyDenied
                ? Effect.fail(
                    new BrowserExtensionError({
                      reason: "policy-denied",
                      detail: "Native messaging blocked by managed policy.",
                    }),
                  )
                : Effect.void,
          });

        const store1 = yield* makeStore();
        expect(
          (yield* store1.enabledExtensionDirs("work", "work")).map((d) => d.extensionId),
        ).toEqual([extAId]);

        const suspendedState = yield* store1.setProfileSuspended("work", "work", true);
        expect(suspendedState.suspended).toBe(true);
        expect(suspendedState.extensions.find((e) => e.extensionId === extAId)?.enabled).toBe(true);
        expect(suspendedState.extensions.find((e) => e.extensionId === extBId)?.enabled).toBe(
          false,
        );
        expect(yield* store1.enabledExtensionDirs("work", "work")).toEqual([]);

        const store2 = yield* makeStore();
        const reloaded = yield* store2.listWithState("work");
        expect(reloaded.suspended).toBe(true);
        expect(reloaded.extensions.find((e) => e.extensionId === extAId)?.enabled).toBe(true);
        expect(reloaded.extensions.find((e) => e.extensionId === extBId)?.enabled).toBe(false);
        expect(yield* store2.enabledExtensionDirs("work", "work")).toEqual([]);

        extPolicyDenied = true;
        const resumeDenied = yield* store2
          .setProfileSuspended("work", "work", false)
          .pipe(Effect.flip);
        expect(resumeDenied.reason).toBe("policy-denied");
        expect((yield* store2.setProfileSuspended("work", "work", true)).suspended).toBe(true);

        extPolicyDenied = false;
        const resumed = yield* store2.setProfileSuspended("work", "work", false);
        expect(resumed.suspended).toBe(false);
        expect(
          (yield* store2.enabledExtensionDirs("work", "work")).map((d) => d.extensionId),
        ).toEqual([extAId]);

        const nmOn = yield* store2.setProfileNativeMessaging("work", "work", true);
        expect(nmOn.nativeMessagingEnabled).toBe(true);
        expect(yield* store2.isNativeMessagingEnabled("work", "work")).toBe(true);

        nativePolicyDenied = true;
        expect(yield* store2.isNativeMessagingEnabled("work", "work")).toBe(false);
        const nmDenied = yield* store2
          .setProfileNativeMessaging("work", "work", true)
          .pipe(Effect.flip);
        expect(nmDenied.reason).toBe("policy-denied");
        expect(
          (yield* store2.setProfileNativeMessaging("work", "work", false)).nativeMessagingEnabled,
        ).toBe(false);
        nativePolicyDenied = false;

        yield* store2.setProfileSuspended("work", "work", true);
        yield* store2.setProfileNativeMessaging("work", "work", true);
        yield* store2.uninstall("work", "work", extAId);
        yield* store2.uninstall("work", "work", extBId);
        expect((yield* store2.listWithState("work")).suspended).toBe(true);

        yield* store2.clearBindings(["work"]);
        const cleared = yield* store2.listWithState("work");
        expect(cleared.suspended).toBe(false);
        expect(cleared.nativeMessagingEnabled).toBe(false);

        const incognitoErr = yield* store2
          .setProfileSuspended("incognito", "incognito", true)
          .pipe(Effect.flip);
        expect(incognitoErr.reason).toBe("incognito-unsupported");

        const corruptContent = "{corrupt json";
        yield* fs.writeFileString(path.join(storeDir, "registry.json"), corruptContent);
        const corruptErr = yield* store2
          .setProfileSuspended("work", "work", true)
          .pipe(Effect.flip);
        expect(corruptErr.reason).toBe("runtime-error");
        expect(yield* fs.readFileString(path.join(storeDir, "registry.json"))).toBe(corruptContent);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "backfills action, optionsPagePath, and nativeMessaging metadata when migrating V1 registry records",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const storeDir = yield* fs.makeTempDirectoryScoped({ prefix: "cocode-ext-v1-migrate-" });
        const extId = "aeblfdkhhhdcdjpifhhbdiojplfjncoa";
        const relDir = `versions/${extId}/${"a".repeat(64)}`;
        const extDir = path.join(storeDir, relDir);
        yield* fs.makeDirectory(extDir, { recursive: true });
        yield* fs.writeFileString(
          path.join(extDir, "manifest.json"),
          JSON.stringify({
            manifest_version: 3,
            name: "Legacy Vault",
            version: "1.2.3",
            permissions: ["storage", "nativeMessaging"],
            action: {
              default_title: "Unlock Legacy Vault",
              default_popup: "popup.html",
            },
            options_ui: { page: "options.html" },
          }),
        );
        yield* fs.writeFileString(path.join(extDir, "popup.html"), "<html></html>");
        yield* fs.writeFileString(path.join(extDir, "options.html"), "<html></html>");
        yield* fs.writeFileString(
          path.join(storeDir, "registry.json"),
          JSON.stringify({
            schemaVersion: 1,
            bindings: {
              default: {
                [extId]: {
                  extensionId: extId,
                  name: "Legacy Vault",
                  version: "1.2.3",
                  manifestVersion: 3,
                  sourceKind: "chrome-web-store",
                  storeId: extId,
                  artifactSha256: "a".repeat(64),
                  installedAt: "2026-01-01T00:00:00.000Z",
                  permissions: ["storage", "nativeMessaging"],
                  optionalPermissions: [],
                  hostPermissions: [],
                  relativeDir: relDir,
                  enabled: true,
                },
              },
            },
          }),
        );

        const store = yield* makeBrowserExtensionStore({
          storeDir,
          chromeVersion: "158.0.8127.88",
          checkPolicy: () => Effect.void,
        });
        const listed = yield* store.listWithState("default");
        expect(listed.extensions).toHaveLength(1);
        expect(listed.extensions[0]?.action).toEqual({
          hasAction: true,
          defaultTitle: "Unlock Legacy Vault",
          defaultPopupPath: "popup.html",
        });
        expect(listed.extensions[0]?.optionsPagePath).toBe("options.html");
        expect(listed.extensions[0]?.requestsNativeMessaging).toBe(true);

        const persisted = JSON.parse(
          yield* fs.readFileString(path.join(storeDir, "registry.json")),
        ) as {
          schemaVersion: number;
          bindings: Record<string, Record<string, { action?: unknown }>>;
        };
        expect(persisted.schemaVersion).toBe(2);
        expect(persisted.bindings["default"]?.[extId]?.action).toBeDefined();
      }).pipe(Effect.scoped),
  );
});
