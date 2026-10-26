import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { clearReleaseMetadataCache, handleReleaseRequest } from "./releases.ts";

const release = (tag: string, assets: ReadonlyArray<string>, draft = false) => ({
  tag_name: tag,
  draft,
  prerelease: false,
  assets: assets.map((name, id) => ({ id: id + 1, name })),
});

const call = (path: string, query = "") =>
  handleReleaseRequest(
    new Request(`https://code.comonad.co.uk/api/releases?path=${encodeURIComponent(path)}${query}`),
  );

describe("release feed", () => {
  const github = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

  beforeEach(() => {
    vi.stubEnv("COCODE_RELEASES_GITHUB_TOKEN", "feed-token");
    vi.stubGlobal("fetch", github);
  });
  afterEach(() => {
    clearReleaseMetadataCache();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    github.mockReset();
  });

  it("answers 503 without a token and never calls GitHub", async () => {
    vi.stubEnv("COCODE_RELEASES_GITHUB_TOKEN", "");
    expect((await call("latest")).status).toBe(503);
    expect(github).not.toHaveBeenCalled();
  });

  it("reports the newest stable version with the feed token only", async () => {
    github.mockResolvedValue(Response.json(release("v1.2.3", [])));
    const response = await call("latest");
    expect(await response.text()).toBe("1.2.3\n");
    const [url, init] = github.mock.calls[0]!;
    expect(url).toBe("https://api.github.com/repos/vahaah/cocode/releases/latest");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer feed-token");
  });

  it("keeps every entry of an index page so clients can keep paging", async () => {
    const page = Array.from({ length: 100 }, (_, i) => release(`v1.0.0-nightly.1.${i}`, []));
    github.mockResolvedValue(Response.json(page));
    const body = (await (await call("index.json", "&page=2")).json()) as unknown[];
    expect(body).toHaveLength(100);
    expect(github.mock.calls[0]![0]).toContain("per_page=100&page=2");
  });

  it("redirects versioned desktop files to their own release", async () => {
    github
      .mockResolvedValueOnce(Response.json(release("v1.0.0", ["CoCode-1.0.0-arm64.zip"])))
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: "https://signed.example/zip" } }),
      );
    const response = await call("desktop/CoCode-1.0.0-arm64.zip");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://signed.example/zip");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(github.mock.calls[0]![0]).toMatch(/\/releases\/tags\/v1\.0\.0$/);
  });

  it("serves desktop manifests from the newest release and passes streamed assets through", async () => {
    github
      .mockResolvedValueOnce(Response.json(release("v1.0.1", ["latest-mac.yml"])))
      .mockResolvedValueOnce(new Response("version: 1.0.1\n", { status: 200 }));
    const response = await call("desktop/latest-mac.yml");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("version: 1.0.1\n");
    expect(github.mock.calls[0]![0]).toMatch(/\/releases\/latest$/);
  });

  it("caches release metadata between update checks", async () => {
    github.mockImplementation(async () => Response.json(release("v1.2.3", [])));
    await call("latest");
    await call("latest");
    expect(github).toHaveBeenCalledTimes(1);
  });

  it("rejects drafts, missing assets and unsafe paths", async () => {
    github.mockResolvedValueOnce(Response.json(release("v2.0.0", ["SHA256SUMS"], true)));
    expect((await call("download/v2.0.0/SHA256SUMS")).status).toBe(404);
    github.mockResolvedValueOnce(Response.json(release("v2.0.1", [])));
    expect((await call("download/v2.0.1/SHA256SUMS")).status).toBe(404);
    expect((await call("download/v2.0.0/../x")).status).toBe(404);
    expect((await call("../etc/passwd")).status).toBe(404);
  });
});
