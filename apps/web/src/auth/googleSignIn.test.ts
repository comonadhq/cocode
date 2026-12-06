import { describe, expect, it, vi } from "vite-plus/test";

import {
  readWebAuthReturn,
  startGoogleSignIn,
  takeWebAuthReturn,
  type GoogleSignInStatus,
  type WebAuthReturn,
} from "./googleSignIn";

type GoogleSignInClient = Parameters<typeof startGoogleSignIn>[0];
type SignInCredentials = Parameters<GoogleSignInClient["auth"]["signInWithOAuth"]>[0];

const ORIGIN = "https://code.comonad.co.uk";
const AUTHORIZE_URL = "https://supabase.test/auth/v1/authorize?provider=google";
const SELECT_ACCOUNT = { prompt: "select_account" };

function stubWindow(
  href: string,
  desktopBridge?: { openExternal: (url: string) => Promise<boolean> },
) {
  const saved = new Map<string, string>();
  const addresses: string[] = [];
  const fake = {
    location: new URL(href),
    history: {
      state: null,
      replaceState: (_state: unknown, _unused: string, url: string) => {
        addresses.push(url);
      },
    },
    sessionStorage: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => {
        saved.set(key, value);
      },
      removeItem: (key: string) => {
        saved.delete(key);
      },
    },
    desktopBridge,
  };
  vi.stubGlobal("window", fake);
  return { fake, saved, addresses, [Symbol.dispose]: () => void vi.unstubAllGlobals() };
}

function fakeClient() {
  const signIns: SignInCredentials[] = [];
  const client: GoogleSignInClient = {
    auth: {
      signInWithOAuth: async (credentials) => {
        signIns.push(credentials);
        return { data: { provider: "google", url: AUTHORIZE_URL }, error: null };
      },
    },
  };
  return { client, signIns };
}

describe("readWebAuthReturn", () => {
  it.each([
    [
      "restores the CLI connect hash after a code",
      `${ORIGIN}/auth/callback?code=pkce-code`,
      "/connect#state=s1&challenge=c1&port=4567",
      {
        callback: { kind: "code", code: "pkce-code" },
        returnTo: "/connect#state=s1&challenge=c1&port=4567",
      },
    ],
    [
      "never reads a /device user code as a callback",
      `${ORIGIN}/device?code=ABCD-EFGH`,
      "/settings",
      null,
    ],
    [
      "returns home instead of to another origin",
      `${ORIGIN}/auth/callback?code=pkce-code`,
      "//evil.example/steal",
      { callback: { kind: "code", code: "pkce-code" }, returnTo: "/" },
    ],
    [
      "ignores a callback that no sign-in in this tab started",
      `${ORIGIN}/auth/callback?error=access_denied&error_description=Verify+at+evil.example`,
      null,
      null,
    ],
  ] satisfies ReadonlyArray<readonly [string, string, string | null, WebAuthReturn | null]>)(
    "%s",
    (_, href, storedReturnTo, expected) => {
      expect(readWebAuthReturn(href, storedReturnTo)).toEqual(expected);
    },
  );
});

describe("startGoogleSignIn", () => {
  it.each([
    [
      "redirects a web page and saves its path, query and hash",
      `${ORIGIN}/device?code=ABCD-EFGH#step=2`,
      undefined,
      {
        status: { kind: "redirecting" },
        signIns: [
          {
            provider: "google",
            options: { redirectTo: `${ORIGIN}/auth/callback`, queryParams: SELECT_ACCOUNT },
          },
        ],
        saved: ["/device?code=ABCD-EFGH#step=2"],
        opened: [],
      },
    ],
    [
      "opens the system browser from the desktop shell",
      "cocode-dev://app/settings",
      true,
      {
        status: { kind: "waiting-for-browser" },
        signIns: [
          {
            provider: "google",
            options: {
              redirectTo: "cocode-dev://auth/callback",
              skipBrowserRedirect: true,
              queryParams: SELECT_ACCOUNT,
            },
          },
        ],
        saved: [],
        opened: [AUTHORIZE_URL],
      },
    ],
    [
      "fails when the desktop shell cannot open the browser",
      "cocode://app/settings",
      false,
      {
        status: {
          kind: "failed",
          message: "Could not open your browser for Google sign-in. Try again.",
        },
        signIns: [
          {
            provider: "google",
            options: {
              redirectTo: "cocode://auth/callback",
              skipBrowserRedirect: true,
              queryParams: SELECT_ACCOUNT,
            },
          },
        ],
        saved: [],
        opened: [AUTHORIZE_URL],
      },
    ],
  ] satisfies ReadonlyArray<
    readonly [
      string,
      string,
      boolean | undefined,
      {
        readonly status: GoogleSignInStatus;
        readonly signIns: readonly SignInCredentials[];
        readonly saved: readonly string[];
        readonly opened: readonly string[];
      },
    ]
  >)("%s", async (_, href, browserOpens, expected) => {
    const opened: string[] = [];
    using browser = stubWindow(
      href,
      browserOpens === undefined
        ? undefined
        : {
            openExternal: async (url) => {
              opened.push(url);
              return browserOpens;
            },
          },
    );
    const { client, signIns } = fakeClient();

    const status = await startGoogleSignIn(client);

    expect({ status, signIns, saved: [...browser.saved.values()], opened }).toEqual(expected);
  });

  it("takes the code off the callback address and returns to the page that started sign-in", async () => {
    using browser = stubWindow(`${ORIGIN}/connect#state=s1&challenge=c1&port=4567`);
    await startGoogleSignIn(fakeClient().client);
    browser.fake.location = new URL(`${ORIGIN}/auth/callback?code=pkce-code`);

    expect({
      callback: takeWebAuthReturn(),
      addresses: browser.addresses,
      saved: [...browser.saved.values()],
    }).toEqual({
      callback: { kind: "code", code: "pkce-code" },
      addresses: ["/connect#state=s1&challenge=c1&port=4567"],
      saved: [],
    });
  });
});
