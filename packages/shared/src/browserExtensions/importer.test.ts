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
});
