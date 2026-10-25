import { ORCHESTRATION_PROTOCOL_HEADER } from "@t3tools/contracts";
import { BRAND_PROTOCOL, BRAND_PROTOCOL_DEV } from "@t3tools/shared/brand";

export const browserApiCorsAllowedMethods = ["GET", "POST", "OPTIONS"] as const;
export const browserApiCorsAllowedHeaders = [
  "authorization",
  "b3",
  "traceparent",
  "content-type",
  "dpop",
  ORCHESTRATION_PROTOCOL_HEADER,
] as const;

export const DESKTOP_RENDERER_ORIGINS = [
  `${BRAND_PROTOCOL}://app`,
  `${BRAND_PROTOCOL_DEV}://app`,
] as const;
