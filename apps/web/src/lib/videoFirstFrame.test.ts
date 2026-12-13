import { expect, it } from "vite-plus/test";
import { prepareVideoFirstFrame } from "./videoFirstFrame";

it("[control:sync-fix-53191] requests frame zero only until a paused video has current data", () => {
  const seeks: number[] = [];
  const preview = (readyState: number, src = "movie.mp4") =>
    prepareVideoFirstFrame({
      autoplay: false,
      paused: true,
      seeking: false,
      duration: 0.1,
      played: { length: 0, start: () => 0, end: () => 0 },
      src,
      readyState,
      get currentTime() {
        return 0;
      },
      set currentTime(time: number) {
        seeks.push(time);
      },
    });
  preview(1);
  preview(2);
  preview(4);
  preview(1, "movie.mp4#t=3");
  expect(seeks).toEqual([0]);
});
