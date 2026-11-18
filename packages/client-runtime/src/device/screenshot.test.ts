import { fixturePng } from "@cocode/shared/testing/pngFixture";
import { expect, it, vi } from "vite-plus/test";
import { captureDeviceScreenshot } from "./screenshot.ts";

it("extracts the PNG from a device panel capture on the selected remote host", async () => {
  const image = fixturePng();
  const warning = new TextEncoder().encode("Multiple displays were found\n");
  using getScreenshot = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(Uint8Array.from([...warning, ...image, 10])));
  const screenshot = await captureDeviceScreenshot(
    {
      platform: "android",
      deviceId: "fixture-pixel",
      access: {
        httpBase: "https://cocode.fixture.test/api/device-hub",
        wsBase: "wss://cocode.fixture.test/api/device-hub",
        query: { hostId: "build-device" },
        credentials: true,
      },
    },
    new AbortController().signal,
  );

  expect(getScreenshot).toHaveBeenCalledExactlyOnceWith(
    "https://cocode.fixture.test/api/device-hub/vendor/serve-emu/api/screenshot?device=fixture-pixel&hostId=build-device",
    expect.objectContaining({ method: "POST", credentials: "include" }),
  );
  expect(screenshot.type).toBe("image/png");
  expect(new Uint8Array(await screenshot.arrayBuffer())).toEqual(image);
});
