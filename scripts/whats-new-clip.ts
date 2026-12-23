#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import sharp from "sharp";

const FRAME_RATE = 30;
const GIF_FRAME_RATE = 15;
const GIF_WIDTH = 800;

class ClipToolMissingError extends Schema.TaggedError<
  ClipToolMissingError,
  { readonly brand: unique symbol }
>()("ClipToolMissingError", { tool: Schema.String }) {
  override get message(): string {
    return `${this.tool} was not found on PATH. Install ffmpeg, which includes ffprobe, and retry.`;
  }
}

class ClipCommandFailedError extends Schema.TaggedError<
  ClipCommandFailedError,
  { readonly brand: unique symbol }
>()("ClipCommandFailedError", {
  tool: Schema.String,
  exitCode: Schema.Int,
  outputTail: Schema.String,
}) {
  override get message(): string {
    return `${this.tool} exited with code ${this.exitCode}.\n${this.outputTail}`;
  }
}

class ClipOverBudgetError extends Schema.TaggedError<
  ClipOverBudgetError,
  { readonly brand: unique symbol }
>()("ClipOverBudgetError", {
  path: Schema.String,
  sizeBytes: Schema.Int,
  seconds: Schema.Number,
  maxBytes: Schema.Int,
  maxSeconds: Schema.Number,
}) {
  override get message(): string {
    return `${this.path} would be ${formatBytes(this.sizeBytes)} and ${this.seconds} s. The limit is ${formatBytes(this.maxBytes)} and ${this.maxSeconds} s. Record fewer steps, or raise --max-bytes / --max-seconds.`;
  }
}

class ClipInputMissingError extends Schema.TaggedError<
  ClipInputMissingError,
  { readonly brand: unique symbol }
>()("ClipInputMissingError", { path: Schema.String }) {
  override get message(): string {
    return `No recording at ${this.path}.`;
  }
}

class ClipOutputExistsError extends Schema.TaggedError<
  ClipOutputExistsError,
  { readonly brand: unique symbol }
>()("ClipOutputExistsError", { path: Schema.String }) {
  override get message(): string {
    return `File already exists at ${this.path}. Choose a different --output path.`;
  }
}

class ClipPosterError extends Schema.TaggedError<
  ClipPosterError,
  { readonly brand: unique symbol }
>()("ClipPosterError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "Could not convert the poster frame to WebP.";
  }
}

const formatBytes = (bytes: number) => `${bytes} bytes`;
const ANALYSIS_WIDTH = 640;
const ACTIVITY_SCORE = 0.0003;
const LEAD_FRAMES = Math.floor(0.35 * FRAME_RATE);
const decodeScores = Schema.decodeUnknownEffect(
  Schema.NonEmptyArray(Schema.NumberFromString.check(Schema.isBetween({ minimum: 0, maximum: 1 }))),
);

export const keptSegments = (scores: ReadonlyArray<number>, holdMs: number) => {
  const holdFrames = Math.floor((holdMs * FRAME_RATE) / 1000);
  const kept: Array<[startFrame: number, endFrame: number]> = [];
  for (const [frame, score] of scores.entries()) {
    if (score < ACTIVITY_SCORE) continue;
    const start = Math.max(0, frame - LEAD_FRAMES);
    const end = frame + holdFrames;
    const last = kept.at(-1);
    if (last && start <= last[1] + 1) last[1] = end;
    else kept.push([start, end]);
  }
  return kept;
};

const run = Effect.fn("whatsNewClip.run")(function* (
  tool: "ffmpeg" | "ffprobe",
  args: ReadonlyArray<string>,
) {
  const flags = tool === "ffmpeg" ? ["-nostdin", "-n", "-xerror"] : [];
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner
    .spawn(ChildProcess.make(tool, [...flags, "-v", "error", ...args], { stdin: "ignore" }))
    .pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => new ClipToolMissingError({ tool }),
      ),
    );
  const [stdout, stderr, exitCode] = yield* Effect.all(
    [
      Stream.mkString(Stream.decodeText(child.stdout)),
      Stream.mkString(Stream.decodeText(child.stderr)),
      child.exitCode,
    ],
    { concurrency: "unbounded" },
  );
  if (Number(exitCode) !== 0) {
    return yield* new ClipCommandFailedError({
      tool,
      exitCode: Number(exitCode),
      outputTail: stderr.trim().split("\n").slice(-12).join("\n").slice(-2000),
    });
  }
  return stdout;
}, Effect.scoped);

const DurationSeconds = Schema.NumberFromString.check(Schema.isFinite(), Schema.isGreaterThan(0));
const decodeRecordingDuration = Schema.decodeEffect(
  Schema.Union([Schema.Literal("N/A"), DurationSeconds]),
);
const decodeClipDuration = Schema.decodeEffect(DurationSeconds);

const probeDuration = Effect.fn("whatsNewClip.probeDuration")(function* (file: string) {
  const stdout = yield* run("ffprobe", [
    "-show_entries",
    "format=duration",
    "-of",
    "default=noprint_wrappers=1:nokey=1",
    file,
  ]);
  return stdout.trim();
});

export const makeClip = Effect.fn("whatsNewClip.makeClip")(function* (input: {
  readonly recording: string;
  readonly output: Option.Option<string>;
  readonly holdMs: number;
  readonly maxBytes: number;
  readonly maxSeconds: number;
  readonly maxWidth: number;
  readonly posterAt: Option.Option<number>;
  readonly gif: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const recording = path.resolve(input.recording);
  if (!(yield* fs.exists(recording))) {
    return yield* new ClipInputMissingError({ path: recording });
  }
  const output = Option.match(input.output, {
    onNone: () => {
      const parsed = path.parse(recording);
      return path.join(parsed.dir, `${parsed.name}.clip.mp4`);
    },
    onSome: (value) => path.resolve(value),
  });
  yield* fs.makeDirectory(path.dirname(output), { recursive: true });
  const base = output.replace(/\.mp4$/i, "");
  const poster = `${base}.webp`;
  const gif = `${base}.gif`;

  const stage = yield* fs.makeTempDirectoryScoped({
    directory: path.dirname(output),
    prefix: ".cocode-clip-",
  });
  const clip = path.join(stage, "clip.mp4");
  const still = path.join(stage, "frame.png");
  const stagedPoster = path.join(stage, "poster.webp");
  const stagedGif = path.join(stage, "clip.gif");
  const files = [
    [clip, output],
    [stagedPoster, poster],
    ...(input.gif ? [[stagedGif, gif] as const] : []),
  ] as const;
  for (const [, destination] of files) {
    const exists = yield* fs.lstat(destination).pipe(
      Effect.as(true),
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(false),
      ),
    );
    if (exists) return yield* new ClipOutputExistsError({ path: destination });
  }

  const duration = yield* decodeRecordingDuration(yield* probeDuration(recording));
  const videoInput = ["-i", recording, "-map", "0:v:0", "-an", "-vf"];
  const trim = duration === "N/A" ? "" : `,trim=duration=${duration}`;
  const timeline = `fps=${FRAME_RATE},setpts=PTS-STARTPTS${trim}`;
  const log = yield* run("ffmpeg", [
    ...videoInput,
    `${timeline},scale=${ANALYSIS_WIDTH}:-2,select='gte(scene,0)',metadata=print:key=lavfi.scene_score:file=-`,
    "-f",
    "null",
    "-",
  ]);
  const scores = yield* decodeScores(
    Array.from(log.matchAll(/^lavfi\.scene_score=(.*)$/gm), (match) => match[1]),
  );
  const select = keptSegments(scores, input.holdMs)
    .map(([start, end]) => `between(n,${start},${end})`)
    .join("+");
  yield* run("ffmpeg", [
    ...videoInput,
    [
      timeline,
      `select='${select || "1"}'`,
      `setpts=N/${FRAME_RATE}/TB`,
      `scale='trunc(min(${input.maxWidth},iw)/2)*2':-2:flags=lanczos`,
    ].join(","),
    "-r",
    String(FRAME_RATE),
    "-c:v",
    "libx264",
    "-preset",
    "slow",
    "-crf",
    "28",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    clip,
  ]);

  const clipSeconds = yield* decodeClipDuration(yield* probeDuration(clip));
  const clipBytes = Number((yield* fs.stat(clip)).size);
  if (clipBytes > input.maxBytes || clipSeconds > input.maxSeconds) {
    return yield* new ClipOverBudgetError({
      path: output,
      sizeBytes: clipBytes,
      seconds: clipSeconds,
      maxBytes: input.maxBytes,
      maxSeconds: input.maxSeconds,
    });
  }
  const posterAt = Option.getOrElse(input.posterAt, () => clipSeconds / 2);
  yield* run("ffmpeg", [
    "-ss",
    String(Math.min(Math.max(0, posterAt), Math.max(0, clipSeconds - 0.05))),
    "-i",
    clip,
    "-frames:v",
    "1",
    still,
  ]);
  yield* Effect.tryPromise({
    try: () => sharp(still).webp({ quality: 85 }).toFile(stagedPoster),
    catch: (cause) => new ClipPosterError({ cause }),
  });
  if (input.gif) {
    yield* run("ffmpeg", [
      "-i",
      clip,
      "-vf",
      `fps=${GIF_FRAME_RATE},scale='min(${GIF_WIDTH},iw)':-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
      stagedGif,
    ]);
  }

  for (const [source, destination] of files) {
    yield* Effect.acquireRelease(
      fs.link(source, destination).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => new ClipOutputExistsError({ path: destination }),
        ),
      ),
      (_, exit) => (Exit.isFailure(exit) ? fs.remove(destination).pipe(Effect.orDie) : Effect.void),
    );
  }

  const sourceSeconds = duration === "N/A" ? scores.length / FRAME_RATE : duration;
  yield* Console.log(
    `recording ${recording}  ${sourceSeconds.toFixed(2)} s  ${formatBytes(Number((yield* fs.stat(recording)).size))}`,
  );
  yield* Console.log(`clip      ${output}  ${clipSeconds.toFixed(2)} s  ${formatBytes(clipBytes)}`);
  yield* Console.log(
    `poster    ${poster}  ${formatBytes(Number((yield* fs.stat(stagedPoster)).size))}`,
  );
  if (input.gif) {
    yield* Console.log(
      `gif       ${gif}  ${formatBytes(Number((yield* fs.stat(stagedGif)).size))}`,
    );
  }
  return { output, poster, gif: input.gif ? gif : null, clipSeconds, clipBytes };
}, Effect.scoped);

const command = Command.make(
  "whats-new-clip",
  {
    recording: Argument.String("recording").pipe(
      Argument.withDescription("An MP4 or WebM from preview_recording_stop."),
    ),
    output: Flag.String("output").pipe(
      Flag.withSchema(Schema.String.check(Schema.isPattern(/\.mp4$/i))),
      Flag.withDescription(
        "New MP4 path. Defaults to <recording>.clip.mp4. Existing files are never replaced.",
      ),
      Flag.optional,
    ),
    holdMs: Flag.Int("hold-ms").pipe(
      Flag.withSchema(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
      Flag.withDescription("Milliseconds to keep after each visible change."),
      Flag.withDefault(400),
    ),
    maxBytes: Flag.Int("max-bytes").pipe(
      Flag.withSchema(Schema.Int.check(Schema.isGreaterThan(0))),
      Flag.withDescription("Maximum size of the MP4 in bytes."),
      Flag.withDefault(1_500_000),
    ),
    maxSeconds: Flag.Finite("max-seconds").pipe(
      Flag.withSchema(Schema.Number.check(Schema.isGreaterThan(0))),
      Flag.withDescription("Maximum duration of the MP4 in seconds."),
      Flag.withDefault(12),
    ),
    maxWidth: Flag.Int("max-width").pipe(
      Flag.withSchema(Schema.Int.check(Schema.isGreaterThanOrEqualTo(2))),
      Flag.withDescription("Downscale wider recordings to this width."),
      Flag.withDefault(1280),
    ),
    posterAt: Flag.Finite("poster-at").pipe(
      Flag.withDescription("Poster time in seconds. Defaults to the middle of the clip."),
      Flag.optional,
    ),
    gif: Flag.Boolean("gif").pipe(
      Flag.withDescription("Also write a GIF."),
      Flag.withDefault(false),
    ),
  },
  makeClip,
).pipe(
  Command.withDescription(
    "Cut dead air from a preview recording and write a 30 fps H.264 clip, a WebP poster, and optionally a GIF.",
  ),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
