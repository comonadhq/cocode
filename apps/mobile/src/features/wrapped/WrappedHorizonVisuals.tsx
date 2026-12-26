import {
  COCODE_WORDMARK_PATH,
  COCODE_WORDMARK_VIEWBOX,
} from "@cocode/client-runtime/cocode-wordmark-path";
import { WRAPPED_START as START } from "@cocode/client-runtime/state/wrapped";
import { View } from "react-native";
import Svg, { Defs, G, LinearGradient, Mask, Path, Rect, Stop } from "react-native-svg";

/** The CoCode on its own reflection. */
export function CoCodeReflection({ width }: { readonly width: number }) {
  const mark = Math.min(200, Math.round(width * 0.5));
  const height = mark;
  const depth = Math.round(height * 0.86);
  return (
    <View>
      <View style={{ paddingHorizontal: 24 }}>
        <Svg width={mark} height={height} viewBox={COCODE_WORDMARK_VIEWBOX}>
          <Path d={COCODE_WORDMARK_PATH} fill={START.accent} />
        </Svg>
      </View>
      <View
        style={{
          borderTopWidth: 3,
          borderTopColor: START.accent,
          experimental_backgroundImage: `linear-gradient(${START.water}, ${START.bg} 85%)`,
          paddingHorizontal: 24,
          height: depth,
          overflow: "hidden",
        }}
      >
        <Svg width={mark} height={height} viewBox={COCODE_WORDMARK_VIEWBOX}>
          <Defs>
            <LinearGradient id="depth" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#fff" stopOpacity="0.42" />
              <Stop offset="0.72" stopColor="#fff" stopOpacity="0" />
            </LinearGradient>
            <Mask id="fade">
              <Rect x="0" y="0" width="32" height="32" fill="url(#depth)" />
            </Mask>
          </Defs>
          <G mask="url(#fade)">
            <Path
              d={COCODE_WORDMARK_PATH}
              fill={START.accent}
              transform="translate(0, 32) scale(1, -1)"
            />
          </G>
        </Svg>
      </View>
    </View>
  );
}
