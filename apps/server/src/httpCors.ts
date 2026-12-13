import { ORCHESTRATION_PROTOCOL_HEADER } from "@cocode/contracts";
import { BRAND_PROTOCOL, BRAND_PROTOCOL_DEV } from "@cocode/shared/brand";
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
  ORCHESTRATION_PROTOCOL_HEADER,
] as const;
export const browserApiCorsExposedHeaders = ["etag"];

export const DESKTOP_RENDERER_ORIGINS = [
  `${BRAND_PROTOCOL}://app`,
  `${BRAND_PROTOCOL_DEV}://app`,
] as const;

export const MCP_HTTP_PATH = "/mcp";

const mcpRoute = FindMyWay.make<true>();
mcpRoute.on("POST", MCP_HTTP_PATH, true);

export const isMcpHttpPath = (url: string): boolean => mcpRoute.find("POST", url) !== undefined;
