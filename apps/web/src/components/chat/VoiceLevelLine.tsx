import { useEffect, useRef } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";

const BAR_WIDTH = 2;
const BAR_PITCH = 5;
const MIN_BAR_HEIGHT = 2;
const LEVEL_GAIN = 2.5;
const LEVEL_CURVE = 0.75;
const OLD_EDGE_FADE = 0.28;
const NEW_EDGE_FADE = 0.06;

export function VoiceLevelLine(props: {
  revision: number;
  history: Float32Array;
  fadeEdges?: boolean;
  className?: string;
}) {
  const { revision, history, fadeEdges = false } = props;
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- draws each microphone level on the canvas as it arrives
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    // A pop-out window has its own pixel ratio and styles.
    const view = canvas?.ownerDocument.defaultView;
    if (!canvas || !context || !view || revision < 0) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const scale = view.devicePixelRatio || 1;
    if (
      canvas.width !== Math.round(width * scale) ||
      canvas.height !== Math.round(height * scale)
    ) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
    }
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, width, height);
    context.fillStyle = view.getComputedStyle(canvas).color;
    const bars = Math.max(1, Math.floor((width + BAR_PITCH - BAR_WIDTH) / BAR_PITCH));
    const lift = (level: number) => Math.min(1, Math.max(0, level) * LEVEL_GAIN) ** LEVEL_CURVE;
    const current = lift(history[history.length - 1] ?? 0);
    for (let bar = 0; bar < bars; bar++) {
      const level = prefersReducedMotion ? 0.4 : lift(history[history.length - bars + bar] ?? 0);
      const barHeight = Math.max(MIN_BAR_HEIGHT, level * height);
      const position = bars > 1 ? bar / (bars - 1) : 1;
      const edge = fadeEdges
        ? Math.min(1, position / OLD_EDGE_FADE, (1 - position) / NEW_EDGE_FADE)
        : 1;
      const voice = prefersReducedMotion ? 0.3 + current * 0.6 : 0.4 + level * 0.6;
      context.globalAlpha = voice * edge;
      context.beginPath();
      context.roundRect(bar * BAR_PITCH, (height - barHeight) / 2, BAR_WIDTH, barHeight, 1);
      context.fill();
    }
  }, [prefersReducedMotion, history, revision, fadeEdges]);

  return <canvas ref={canvasRef} aria-hidden className={cn("block min-w-0", props.className)} />;
}
