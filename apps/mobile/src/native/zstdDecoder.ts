import { SocketZstdDecoder } from "@cocode/client-runtime/rpc";
import type { CoCodeZstdDecoder } from "@cocode/mobile-zstd-native";
import type { OpenSocketFrameDecoder } from "@cocode/shared/socketFrameCodec";
import * as Layer from "effect/Layer";
import { NitroModules } from "react-native-nitro-modules";

// Missing from binaries built before modules/cocode-zstd shipped; those keep permessage-deflate.
const open: OpenSocketFrameDecoder | undefined = NitroModules.hasHybridObject("CoCodeZstdDecoder")
  ? () => {
      const decoder = NitroModules.createHybridObject<CoCodeZstdDecoder>("CoCodeZstdDecoder");
      return {
        decode: (frame) =>
          decoder.decode(
            frame.byteLength === frame.buffer.byteLength
              ? (frame.buffer as ArrayBuffer)
              : (frame.slice().buffer as ArrayBuffer),
          ),
        close: () => decoder.dispose(),
      };
    }
  : undefined;

export const layer = Layer.succeed(SocketZstdDecoder, open);
