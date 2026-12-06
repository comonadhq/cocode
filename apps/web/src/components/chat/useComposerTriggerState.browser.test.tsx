import { startTransition, Suspense, use, useState } from "react";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { detectComposerTrigger } from "../../composer-logic";
import { useComposerTriggerState } from "./useComposerTriggerState";

const prompt = "@src";
const pathTrigger = detectComposerTrigger(prompt, prompt.length);
const neverSettles = new Promise<never>(() => {});

function Composer(props: { readonly suspendSecondSession: boolean }) {
  const [sessionKey, setSessionKey] = useState("first");
  const composer = useComposerTriggerState(sessionKey, prompt, false);
  if (props.suspendSecondSession && sessionKey === "second") use(neverSettles);
  return (
    <>
      <output>{composer.trigger?.query ?? "closed"}</output>
      <button type="button" onClick={() => composer.dismissTrigger(pathTrigger)}>
        Escape
      </button>
      <button type="button" onClick={() => startTransition(() => setSessionKey("second"))}>
        Switch session
      </button>
      <button type="button" onClick={() => composer.setTrigger(pathTrigger)}>
        Edit inside the trigger
      </button>
    </>
  );
}

it.each([
  {
    name: "keeps the dismissal when React discards the session switch",
    suspend: true,
    after: "closed",
  },
  { name: "clears the dismissal when the session switch commits", suspend: false, after: "src" },
])("$name", async ({ suspend, after }) => {
  await using screen = await render(
    <Suspense fallback={null}>
      <Composer suspendSecondSession={suspend} />
    </Suspense>,
  );
  const menu = screen.getByRole("status");
  await expect.element(menu).toHaveTextContent("src");

  await userEvent.click(screen.getByRole("button", { name: "Escape" }));
  await expect.element(menu).toHaveTextContent("closed");

  await userEvent.click(screen.getByRole("button", { name: "Switch session" }));
  await userEvent.click(screen.getByRole("button", { name: "Edit inside the trigger" }));
  await expect.element(menu).toHaveTextContent(after);
});
