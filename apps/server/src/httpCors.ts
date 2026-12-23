import { ORCHESTRATION_PROTOCOL_HEADER } from "@cocode/contracts/environment";
import * as FindMyWay from "effect/http/FindMyWay";

export const browserApiCorsAllowedMethods = ["GET", "POST", "OPTIONS"] as const;
export const browserApiCorsAllowedHeaders = [
  "authorization",
  "b3",
  "traceparent",
  "content-type",
  "content-encoding",
  "dpop",
  "if-none-match",
  "if-modified-since",
  // Disk-image previews probe with a suffix range (`bytes=-512`), which is not CORS-safelisted.
  "range",
  ORCHESTRATION_PROTOCOL_HEADER,
] as const;
export const browserApiCorsExposedHeaders = ["etag", "content-range", "content-encoding"] as const;

export const DESKTOP_RENDERER_ORIGINS = ["cocode://app", "cocode-dev://app"] as const;

/** MCP refuses every browser Origin with 403, so the browser CORS layer must not answer for it. */
export const MCP_HTTP_PATH = "/mcp";

const mcpRoute = FindMyWay.make<true>();
mcpRoute.on("POST", MCP_HTTP_PATH, true);

export const isMcpHttpPath = (url: string): boolean => mcpRoute.find("POST", url) !== undefined;
