import { AuthOrchestrationOperateScope } from "@cocode/contracts/auth";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { canMaintainEnvironment, findEnvironmentUpdate } from "./environment-maintenance";

afterEach(() => vi.unstubAllGlobals());

describe("environment maintenance access", () => {
  it("requires a connected authenticated session with operate permission", () => {
    const session = {
      authenticated: true,
      auth: {
        policy: "remote-reachable" as const,
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "session",
      },
      scopes: [AuthOrchestrationOperateScope],
    };
    expect(canMaintainEnvironment(session, true)).toBe(true);
    expect(canMaintainEnvironment(session, false)).toBe(false);
    expect(canMaintainEnvironment({ ...session, authenticated: false }, true)).toBe(false);
    expect(canMaintainEnvironment({ ...session, scopes: [] }, true)).toBe(false);
    const { scopes: _, ...legacy } = session;
    expect(canMaintainEnvironment(legacy, true)).toBe(false);
    expect(canMaintainEnvironment(null, true)).toBe(false);
  });

  it.each([
    { permissions: ["environment:maintain"], expected: true },
    { permissions: ["providers:manage"], expected: false },
    { permissions: [], expected: false },
  ] as const)(
    "honors exact permissions over legacy scopes: $permissions",
    ({ permissions, expected }) => {
      expect(
        canMaintainEnvironment(
          {
            authenticated: true,
            auth: {
              policy: "remote-reachable",
              bootstrapMethods: [],
              sessionMethods: [],
              sessionCookieName: "session",
              serverUpdateScope: "environment:maintain",
            },
            scopes: ["orchestration:operate"],
            permissions,
          },
          true,
        ),
      ).toBe(expected);
    },
  );
});

describe("environment release checks", () => {
  const signal = new AbortController().signal;
  const token = async () => "tok";

  it("requires a sign-in token and sends it to the feed", async () => {
    const fetchMock = vi.fn(async () => Response.json([{ tag_name: "v1.0.1" }]));
    vi.stubGlobal("fetch", fetchMock);
    await expect(findEnvironmentUpdate("1.0.0", signal, async () => null)).rejects.toThrow(
      "Sign in",
    );
    expect(await findEnvironmentUpdate("1.0.0", signal, token)).toBe("1.0.1");
    expect(fetchMock.mock.calls[0]).toEqual([
      "https://code.comonad.co.uk/releases/index.json?page=1",
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer tok" }),
      }),
    ]);
  });
  it("reads the hosted stable feed across pages", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "https://code.comonad.co.uk/releases/index.json?page=1") {
          return Response.json(
            Array.from({ length: 100 }, (_, i) => ({ tag_name: `v1.0.0-nightly.20260930.${i}` })),
          );
        }
        if (url === "https://code.comonad.co.uk/releases/index.json?page=2") {
          return Response.json([{ tag_name: "v1.1.0", draft: true }, { tag_name: "v1.0.1" }]);
        }
        throw new Error(`Unexpected release request: ${url}`);
      }),
    );
    expect(await findEnvironmentUpdate("1.0.0", signal, token)).toBe("1.0.1");
    expect(await findEnvironmentUpdate("1.0.0-nightly.20260923.1", signal, token)).toBe("1.0.1");
    expect(await findEnvironmentUpdate("1.0.1", signal, token)).toBeNull();
  });

  it("reports failed checks instead of claiming the server is current", async () => {
    for (const status of [403, 429]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status })));
      await expect(findEnvironmentUpdate("1.0.0", signal, token)).rejects.toThrow(String(status));
    }
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json([{ tag_name: "v1.0.0-nightly.20260923.1" }])),
    );
    await expect(findEnvironmentUpdate("1.0.0", signal, token)).rejects.toThrow(
      "No stable release",
    );
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "invalid" })));
    await expect(findEnvironmentUpdate("1.0.0", signal, token)).rejects.toThrow();
  });
});
