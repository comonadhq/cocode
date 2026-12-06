import * as OpenApi from "effect/http-api/OpenApi";
import { describe, expect, it } from "vite-plus/test";

import { RelayApi } from "./relay.ts";

describe("RelayApi OpenAPI document", () => {
  it("[control:relay-openapi-single-env-bearer] emits one environmentBearer scheme used by both environment groups", () => {
    const spec = OpenApi.fromApi(RelayApi);
    const schemes = spec.components?.securitySchemes ?? {};
    expect(schemes.environmentBearer).toEqual({
      type: "http",
      scheme: "bearer",
      description: "Relay-issued environment credential installed when the environment is linked.",
    });
    expect(
      Object.keys(schemes).filter((name) => name.toLowerCase().includes("environment")),
    ).toEqual(["environmentBearer"]);

    const serverWake = spec.paths["/v1/environments/{environmentId}/hooks/wake"]?.post;
    const sharedContextBinding = spec.paths["/v1/shared-context/environment/binding"]?.get;
    expect(serverWake?.security).toContainEqual({ environmentBearer: [] });
    expect(sharedContextBinding?.security).toContainEqual({ environmentBearer: [] });
  });
});
