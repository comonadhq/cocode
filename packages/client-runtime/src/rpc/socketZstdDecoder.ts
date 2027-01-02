import type { OpenSocketFrameDecoder } from "@cocode/shared/socketFrameCodec";
import * as Context from "effect/Context";

/**
 * The platform's zstd stream decoder. A client without one does not offer zstd and keeps
 * permessage-deflate. Each app brings its own: no browser has zstd in `DecompressionStream`.
 */
export const SocketZstdDecoder = Context.Reference<OpenSocketFrameDecoder | undefined>(
  "@cocode/client-runtime/rpc/SocketZstdDecoder",
  { defaultValue: () => undefined },
);
