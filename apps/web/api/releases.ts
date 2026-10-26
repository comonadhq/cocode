// Public release feed for a private repository.
//
// vahaah/cocode is private, so github.com release downloads and the GitHub
// releases API return 404 without credentials. The desktop auto-updater
// (electron-updater "generic" provider), install.sh and `cocode update` read
// releases through this function instead. It holds a read-only GitHub token
// (COCODE_RELEASES_GITHUB_TOKEN, Contents: read on the repository) and answers
// with a short-lived redirect to the asset, so release bytes never pass
// through Vercel.
//
//   /releases/latest                    newest stable version, as plain text
//   /releases/index.json?page=N         stable releases, GitHub list shape
//   /releases/download/v<ver>/<file>    an asset of one release
//   /releases/desktop/<file>            an asset of the newest stable release
//                                       (the electron-updater feed root)

const GITHUB_API = "https://api.github.com";
const TAG_PATTERN = /^v\d+\.\d+\.\d+$/;
const FILE_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;

interface GitHubRelease {
  readonly tag_name: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly assets: ReadonlyArray<{ readonly id: number; readonly name: string }>;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function repository(): string {
  return process.env.COCODE_RELEASES_REPOSITORY?.trim() || "vahaah/cocode";
}

function githubHeaders(accept = "application/vnd.github+json"): Record<string, string> {
  const token = process.env.COCODE_RELEASES_GITHUB_TOKEN?.trim();
  if (!token) throw new HttpError(503, "Release feed is not configured.");
  return {
    Accept: accept,
    Authorization: `Bearer ${token}`,
    "User-Agent": "cocode-release-feed",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

async function github<T>(path: string): Promise<T> {
  const response = await fetch(`${GITHUB_API}/repos/${repository()}${path}`, {
    headers: githubHeaders(),
  });
  if (response.status === 404) throw new HttpError(404, "Not found.");
  if (!response.ok) throw new HttpError(502, `GitHub returned HTTP ${response.status}.`);
  return (await response.json()) as T;
}

async function assetRedirect(release: GitHubRelease, file: string): Promise<Response> {
  const asset = release.assets.find((candidate) => candidate.name === file);
  if (!asset) throw new HttpError(404, `${release.tag_name} has no asset named ${file}.`);
  const response = await fetch(`${GITHUB_API}/repos/${repository()}/releases/assets/${asset.id}`, {
    headers: githubHeaders("application/octet-stream"),
    redirect: "manual",
  });
  // GitHub may stream the asset itself (200) instead of redirecting.
  if (response.ok && response.body) {
    return new Response(response.body, {
      status: 200,
      headers: {
        "Content-Type": response.headers.get("content-type") ?? "application/octet-stream",
        ...(response.headers.get("content-length")
          ? { "Content-Length": response.headers.get("content-length")! }
          : {}),
        "Cache-Control": "no-store",
      },
    });
  }
  const location = response.headers.get("location");
  if (response.status < 300 || response.status >= 400 || !location) {
    throw new HttpError(502, `GitHub returned HTTP ${response.status} for ${file}.`);
  }
  // The signed URL expires within minutes, so never let a cache keep it.
  return new Response(null, {
    status: 302,
    headers: { Location: location, "Cache-Control": "no-store" },
  });
}

function text(status: number, body: string, cacheSeconds = 0): Response {
  return new Response(`${body}\n`, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": cacheSeconds > 0 ? `public, max-age=${cacheSeconds}` : "no-store",
    },
  });
}

export async function handleReleaseRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = (url.searchParams.get("path") ?? "").replace(/^\/+|\/+$/g, "");
  const segments = path.split("/");
  try {
    if (path === "latest") {
      const release = await github<GitHubRelease>("/releases/latest");
      return text(200, release.tag_name.replace(/^v/, ""), 60);
    }
    if (path === "index.json") {
      const page = Number.parseInt(url.searchParams.get("page") ?? "1", 10);
      if (!Number.isInteger(page) || page < 1 || page > 50) throw new HttpError(400, "Bad page.");
      const releases = await github<GitHubRelease[]>(`/releases?per_page=100&page=${page}`);
      const stable = releases
        .filter((release) => !release.draft && TAG_PATTERN.test(release.tag_name))
        .map(({ tag_name, prerelease }) => ({ tag_name, draft: false, prerelease }));
      return new Response(JSON.stringify(stable), {
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" },
      });
    }
    if (segments.length === 2 && segments[0] === "desktop" && FILE_PATTERN.test(segments[1]!)) {
      // Manifests always come from the newest release. Versioned files resolve
      // against their own release, so a download still works after a newer
      // release is published between the update check and the download.
      const file = segments[1]!;
      const version = /^CoCode-(\d+\.\d+\.\d+)-/.exec(file)?.[1];
      const release = await github<GitHubRelease>(
        version ? `/releases/tags/v${version}` : "/releases/latest",
      );
      if (release.draft) throw new HttpError(404, "Not found.");
      return await assetRedirect(release, file);
    }
    if (
      segments.length === 3 &&
      segments[0] === "download" &&
      TAG_PATTERN.test(segments[1]!) &&
      FILE_PATTERN.test(segments[2]!)
    ) {
      const release = await github<GitHubRelease>(`/releases/tags/${segments[1]}`);
      if (release.draft) throw new HttpError(404, "Not found.");
      return await assetRedirect(release, segments[2]!);
    }
    throw new HttpError(404, "Not found.");
  } catch (error) {
    if (error instanceof HttpError) return text(error.status, error.message);
    return text(502, "Release feed error.");
  }
}

export function GET(request: Request): Promise<Response> {
  return handleReleaseRequest(request);
}
