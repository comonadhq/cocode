import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import "~/index.css";
import EpubViewer from "./EpubViewer";

it("[control:sync-epub-reader-52763] selects a chapter with an anchor and reads its title in the chapter language", async () => {
  const title = "الفصل الأول من الكتاب";
  await using screen = await render(
    <EpubViewer
      name="Guide"
      book={{
        type: "epub",
        rtl: false,
        first: 0,
        chapters: [
          { linear: true, title },
          { linear: true, title: "Next" },
        ],
        contents: [
          { index: 0, anchor: "first", title },
          { index: 0, anchor: "second", title: "Another section" },
        ],
      }}
      response={null}
      sizeBytes={undefined}
      loadPage={vi.fn()}
    />,
  );
  const picker = screen.getByRole("combobox", { name: "Chapter" });
  await expect.element(picker).toHaveTextContent(title);
  const value = screen.getByText(title, { exact: true });
  expect.soft(getComputedStyle(value.element()).direction).toBe("rtl");
  await picker.click();
  await expect
    .element(page.getByRole("option", { name: title }))
    .toHaveAttribute("aria-selected", "true");
  await page.getByRole("option", { name: "Another section" }).click();
  await expect.element(picker).toHaveTextContent("Another section");
});

it("[control:sync-epub-reader-46897] uses a readable playback label in the EPUB toolbar and dialog", async () => {
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  vi.stubGlobal("ReactNativeWebView", {});
  vi.stubGlobal("webkit", {});
  const src = URL.createObjectURL(new Blob([], { type: "audio/wav" }));
  using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
  await using screen = await render(
    <EpubViewer
      name="Guide"
      sizeBytes={undefined}
      loadPage={vi.fn()}
      book={{
        type: "epub",
        rtl: false,
        first: 0,
        chapters: [{ linear: true, title: "First" }],
        contents: [],
      }}
      response={{
        type: "epub-page",
        index: 0,
        result: {
          html: `<audio src="${src}" title="  " aria-label=" Reading "></audio><audio src="${src}" title=" " aria-label=" "></audio>`,
        },
      }}
    />,
  );
  await expect.element(screen.getByRole("button", { name: "Audio preview" })).toBeVisible();
  await screen.getByRole("button", { name: "Reading" }).click();
  await expect.element(page.getByRole("dialog", { name: "Reading" })).toBeVisible();
});
