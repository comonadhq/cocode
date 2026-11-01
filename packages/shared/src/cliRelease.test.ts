import { describe, expect, it } from "vite-plus/test";

import {
  cliArchiveFileName,
  cliArchivePlatformKey,
  cliArchiveTarCommand,
  newestCliReleaseVersion,
  parseChecksums,
} from "./cliRelease.ts";

const archiveCases: ReadonlyArray<{
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly fileName: string | undefined;
}> = [
  { platform: "linux", arch: "arm64", fileName: "cocode-1.2.3-linux-arm64.tar.gz" },
  { platform: "darwin", arch: "x64", fileName: undefined },
];

describe("cliRelease", () => {
  it.each(archiveCases)(
    "picks the release archive for a $platform-$arch host",
    ({ platform, arch, fileName }) => {
      const key = cliArchivePlatformKey(platform, arch);
      expect(key === undefined ? undefined : cliArchiveFileName("1.2.3", key)).toBe(fileName);
    },
  );

  it("parses sha256sum output including binary-mode markers", () => {
    const checksums = parseChecksums(
      [
        `${"a".repeat(64)}  cocode-1.2.3-linux-x64.tar.gz`,
        `${"B".repeat(64)} *cocode-1.2.3-win32-x64.zip`,
        "not a checksum line",
        "",
      ].join("\n"),
    );
    expect(checksums.get("cocode-1.2.3-linux-x64.tar.gz")).toBe("a".repeat(64));
    expect(checksums.get("cocode-1.2.3-win32-x64.zip")).toBe("b".repeat(64));
    expect(checksums.size).toBe(2);
  });

  it("extracts with the System32 bsdtar on Windows and plain tar elsewhere", () => {
    expect(cliArchiveTarCommand("linux", {})).toBe("tar");
    expect(cliArchiveTarCommand("win32", { SystemRoot: "D:\\Win" })).toBe(
      "D:\\Win\\System32\\tar.exe",
    );
    expect(cliArchiveTarCommand("win32", {})).toBe("C:\\Windows\\System32\\tar.exe");
  });

  it("picks the newest non-draft release on the requested channel", () => {
    const releases = [
      { tag_name: "v1.2.4-preview.20260912.9", draft: true },
      { tag_name: "v1.2.4-preview.20260912.8" },
      { tag_name: "v1.2.4-nightly.20260912.7" },
      { tag_name: "desktop-preview" },
      { tag_name: "v1.2.3" },
      { tag_name: "v1.2.3-nightly.20260911.2" },
    ];
    expect(newestCliReleaseVersion(releases, "preview")).toBe("1.2.4-preview.20260912.8");
    expect(newestCliReleaseVersion(releases, "nightly")).toBe("1.2.4-nightly.20260912.7");
    expect(newestCliReleaseVersion(releases, "stable")).toBe("1.2.3");
    expect(newestCliReleaseVersion([{ tag_name: "v1.2.3" }], "preview")).toBeUndefined();
  });
});
