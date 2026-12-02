import * as Schema from "effect/Schema";
// Release feed for the private repo, for signed-in allowed users only (Supabase
// Bearer token). Redirects to assets via COCODE_RELEASES_GITHUB_TOKEN. Routes:
// /releases/latest, /releases/index.json?page=N,
// /releases/download/v<ver>/<file>, /releases/desktop/<file>.

import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

const GITHUB_API = "https://api.github.com";
const DEFAULT_SUPABASE_URL = "https://rlzaoxidibcvuoizoimh.supabase.co";
let jwks: { readonly url: string; readonly getKey: JWTVerifyGetKey } | undefined;
const TAG_PATTERN = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const FILE_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;

interface GitHubRelease {
  readonly tag_name: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly assets: ReadonlyArray<{ readonly id: number; readonly name: string }>;
}

class HttpError extends Schema.TaggedError<HttpError>()("HttpError", {
  status: Schema.Number,
  message: Schema.String,
}) {}

const isHttpError = Schema.is(HttpError);

function repository(): string {
  return process.env.COCODE_RELEASES_REPOSITORY?.trim() || "comonadhq/cocode";
}

function githubHeaders(accept = "application/vnd.github+json"): Record<string, string> {
  const token = process.env.COCODE_RELEASES_GITHUB_TOKEN?.trim();
  if (!token) throw new HttpError({ status: 503, message: "Release feed is not configured." });
  return {
    Accept: accept,
    Authorization: `Bearer ${token}`,
    "User-Agent": "cocode-release-feed",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

// Release metadata is cached per instance so update polling does not spend
// the token's GitHub quota; signed asset redirects are never cached.
const METADATA_TTL_MS = 60_000;
const metadataCache = new Map<
  string,
  { readonly expires: number; readonly value: Promise<unknown> }
>();

export function clearReleaseMetadataCache(): void {
  metadataCache.clear();
}

function github<T>(path: string): Promise<T> {
  const now = Date.now();
  const cached = metadataCache.get(path);
  if (cached && cached.expires > now) return cached.value as Promise<T>;
  const value = fetchGitHub<T>(path);
  metadataCache.set(path, { expires: now + METADATA_TTL_MS, value });
  value.catch(() => metadataCache.delete(path));
  return value;
}

async function fetchGitHub<T>(path: string): Promise<T> {
  const response = await fetch(`${GITHUB_API}/repos/${repository()}${path}`, {
    headers: githubHeaders(),
  });
  if (response.status === 404) throw new HttpError({ status: 404, message: "Not found." });
  if (!response.ok)
    throw new HttpError({ status: 502, message: `GitHub returned HTTP ${response.status}.` });
  return (await response.json()) as T;
}

async function assetRedirect(release: GitHubRelease, file: string): Promise<Response> {
  const asset = release.assets.find((candidate) => candidate.name === file);
  if (!asset)
    throw new HttpError({
      status: 404,
      message: `${release.tag_name} has no asset named ${file}.`,
    });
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
    throw new HttpError({
      status: 502,
      message: `GitHub returned HTTP ${response.status} for ${file}.`,
    });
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

function supabaseUrl(): string {
  return (process.env.COCODE_SUPABASE_URL?.trim() || DEFAULT_SUPABASE_URL).replace(/\/+$/, "");
}

export function setReleaseFeedKeysForTesting(getKey: JWTVerifyGetKey | undefined): void {
  jwks = getKey ? { url: supabaseUrl(), getKey } : undefined;
}

function jwksKey(): JWTVerifyGetKey {
  const url = `${supabaseUrl()}/auth/v1/.well-known/jwks.json`;
  if (jwks?.url !== supabaseUrl()) {
    jwks = { url: supabaseUrl(), getKey: createRemoteJWKSet(new URL(url)) };
  }
  return jwks.getKey;
}

/** Throws 401 unless the request carries a valid access token of an allowed user. */
async function authorize(request: Request): Promise<void> {
  const unauthorized = new HttpError({ status: 401, message: "Sign in required." });
  const header = request.headers.get("authorization") ?? "";
  const token = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
  if (!token) throw unauthorized;
  const allowed = new Set(
    (process.env.COCODE_RELEASES_ALLOWED_USER_IDS ?? "")
      .split(/[\s,]+/)
      .map((id) => id.trim().toLowerCase())
      .filter(Boolean),
  );
  let subject: unknown;
  try {
    const { payload } = await jwtVerify(token, jwksKey(), {
      issuer: `${supabaseUrl()}/auth/v1`,
      audience: "authenticated",
    });
    subject = payload.sub;
  } catch {
    throw unauthorized;
  }
  if (typeof subject !== "string" || !allowed.has(subject.toLowerCase())) throw unauthorized;
}

export async function handleReleaseRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = (url.searchParams.get("path") ?? "").replace(/^\/+|\/+$/g, "");
  const segments = path.split("/");
  try {
    await authorize(request);
    if (path === "latest") {
      const release = await github<GitHubRelease>("/releases/latest");
      return text(200, release.tag_name.replace(/^v/, ""), 60);
    }
    if (path === "index.json") {
      const page = Number.parseInt(url.searchParams.get("page") ?? "1", 10);
      if (!Number.isInteger(page) || page < 1 || page > 50)
        throw new HttpError({ status: 400, message: "Bad page." });
      const releases = await github<GitHubRelease[]>(`/releases?per_page=100&page=${page}`);
      // Keep every entry so a full page stays 100 long; clients skip drafts and other channels.
      const index = releases.map(({ tag_name, draft, prerelease }) => ({
        tag_name,
        draft,
        prerelease,
      }));
      return new Response(JSON.stringify(index), {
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
      if (release.draft) throw new HttpError({ status: 404, message: "Not found." });
      return await assetRedirect(release, file);
    }
    if (
      segments.length === 3 &&
      segments[0] === "download" &&
      TAG_PATTERN.test(segments[1]!) &&
      FILE_PATTERN.test(segments[2]!)
    ) {
      const release = await github<GitHubRelease>(`/releases/tags/${segments[1]}`);
      if (release.draft) throw new HttpError({ status: 404, message: "Not found." });
      return await assetRedirect(release, segments[2]!);
    }
    throw new HttpError({ status: 404, message: "Not found." });
  } catch (error) {
    if (isHttpError(error)) return text(error.status, error.message);
    return text(502, "Release feed error.");
  }
}

export function GET(request: Request): Promise<Response> {
  return handleReleaseRequest(request);
}
