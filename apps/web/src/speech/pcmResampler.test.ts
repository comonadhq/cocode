import { expect, it } from "vite-plus/test";

import { PcmResampler } from "./pcmResampler";

it("[control:sync-fix-52677] interpolates headset audio across blocks and clips samples outside the accepted range", () => {
  const headset = new PcmResampler(8_000);
  expect([...headset.push(Float32Array.of(0, 1))]).toEqual([0, 0.5, 1]);
  expect([...headset.push(Float32Array.of(-1, 1.25))]).toEqual([0, -1, 0.125, 1]);
  expect([...headset.flush()]).toEqual([]);
  const rate = new PcmResampler(11_025);
  const tone = Float32Array.from({ length: 441 }, (_, i) =>
    Math.sin((2 * Math.PI * 440 * i) / 11_025),
  );
  const split = [...rate.push(tone.subarray(0, 139)), ...rate.push(tone.subarray(139))];
  expect(split).toHaveLength(639);
  expect(split).toEqual([...new PcmResampler(11_025).push(tone)]);
  expect([...new PcmResampler(16_000).push(Float32Array.of(-1.2, 0.5, 1.2))]).toEqual([-1, 0.5, 1]);
  for (const invalid of [0, -1, NaN, Infinity]) expect(() => new PcmResampler(invalid)).toThrow();
});
