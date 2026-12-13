import { expect, it } from "vite-plus/test";
import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { decodeImagePreview } from "./decodeImagePreview";
import workerUrl from "./imageDecode.worker.ts?worker&url";
import photoUrl from "../../../test/fixtures/images/photo.heic?url";

it("decodes HEIC under the desktop content security policy", async () => {
  const bytes = await (await fetch(photoUrl)).arrayBuffer();
  const frame = document.createElement("iframe");
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self' blob:"><script>
    onmessage = async ({ data }) => {
      const url = URL.createObjectURL(new Blob(['import ' + JSON.stringify(data.workerUrl)], { type: 'text/javascript' }));
      const worker = new Worker(url, { type: 'module' });
      worker.onmessage = ({ data }) => {
        parent.postMessage(data, '*');
        worker.terminate();
        URL.revokeObjectURL(url);
      };
      worker.onerror = (event) => parent.postMessage({ error: event.message }, '*');
      worker.postMessage({ bytes: data.bytes, heif: true }, [data.bytes]);
    };
  </script>`;
  const controller = new AbortController();
  try {
    const loaded = new Promise<void>((resolve) =>
      frame.addEventListener("load", () => resolve(), { once: true }),
    );
    document.body.append(frame);
    await loaded;
    const decoded = new Promise<{ blob?: Blob; error?: string }>((resolve) => {
      window.addEventListener(
        "message",
        (event) => {
          if (event.source === frame.contentWindow) resolve(event.data);
        },
        { signal: controller.signal },
      );
    });
    requirePresent(frame.contentWindow).postMessage(
      { bytes, workerUrl: new URL(workerUrl, location.href).href },
      "*",
      [bytes],
    );
    const result = await decoded;
    expect(result.error).toBeUndefined();
    expect(result.blob?.type).toBe("image/png");
    const bitmap = await createImageBitmap(requirePresent(result.blob));
    expect([bitmap.width, bitmap.height]).toEqual([128, 128]);
    bitmap.close();
  } finally {
    controller.abort();
    frame.remove();
  }
});

type TiffTag = [number, number, number, number];

function writeTiff(view: DataView, tags: TiffTag[]) {
  view.setUint16(0, 0x4949);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, tags.length, true);
  tags.forEach(([tag, type, count, value], index) => {
    const entry = 10 + index * 12;
    view.setUint16(entry, tag, true);
    view.setUint16(entry + 2, type, true);
    view.setUint32(entry + 4, count, true);
    if (type === 3) view.setUint16(entry + 8, value, true);
    else view.setUint32(entry + 8, value, true);
  });
}

async function expectTiff(bytes: ArrayBuffer, rows: number, expected: string | null) {
  const src = URL.createObjectURL(new Blob([bytes]));
  try {
    const decoded = decodeImagePreview(src, false, new AbortController().signal);
    if (expected) await expect(decoded).rejects.toThrow(expected);
    else {
      const bitmap = await createImageBitmap(await decoded);
      expect([bitmap.width, bitmap.height]).toEqual([1, rows]);
      bitmap.close();
    }
  } finally {
    URL.revokeObjectURL(src);
  }
}

it("[control:sync-fix-52074] decodes a TIFF with one strip per row and rejects strips beyond its rows", async () => {
  const rows = 2049;
  const pixels = 122 + rows * 8;
  const bytes = new ArrayBuffer(pixels + rows);
  const view = new DataView(bytes);
  const tags: TiffTag[] = [
    [256, 3, 1, 1],
    [257, 3, 1, rows],
    [258, 3, 1, 8],
    [259, 3, 1, 1],
    [262, 3, 1, 1],
    [273, 4, rows, 122],
    [277, 3, 1, 1],
    [278, 3, 1, 1],
    [279, 4, rows, 122 + rows * 4],
  ];
  writeTiff(view, tags);
  for (let row = 0; row < rows; row++) {
    view.setUint32(122 + row * 4, pixels + row, true);
    view.setUint32(122 + (rows + row) * 4, 1, true);
  }
  const cases: Array<[number, string | null]> = [
    [1, null],
    [2, "Unsupported TIFF strip layout."],
  ];
  for (const [rowsPerStrip, expected] of cases) {
    view.setUint16(10 + 7 * 12 + 8, rowsPerStrip, true);
    await expectTiff(bytes, rows, expected);
  }
});

it("[control:sync-fix-52879] decodes a large TIFF profile and limits repeated metadata", async () => {
  const profile = 550 * 1024;
  const cases: Array<[number, number, string | null]> = [
    [7, 1, null],
    [7, 15, "This TIFF has too much or truncated metadata."],
    [2, 1, "This TIFF has too much or truncated metadata."],
  ];
  for (const [type, copies, expected] of cases) {
    const data = 14 + (9 + copies) * 12;
    const bytes = new ArrayBuffer(data + 1 + profile);
    const tags: TiffTag[] = [
      [256, 3, 1, 1],
      [257, 3, 1, 1],
      [258, 3, 1, 8],
      [259, 3, 1, 1],
      [262, 3, 1, 1],
      [273, 4, 1, data],
      [277, 3, 1, 1],
      [278, 3, 1, 1],
      [279, 4, 1, 1],
    ];
    for (let copy = 0; copy < copies; copy++) tags.push([34675 + copy, type, profile, data + 1]);
    writeTiff(new DataView(bytes), tags);
    await expectTiff(bytes, 1, expected);
  }
});
