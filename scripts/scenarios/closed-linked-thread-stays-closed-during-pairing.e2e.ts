/// <reference lib="dom" />
import { expect } from "e2e";

import { SECOND_HOME, startSecondServer } from "./second-server.ts";
import { environmentId, makeState, runPromise, test, WEB } from "./cocode.ts";

test(
  "A closed linked-thread tab does not take over the conversation when pairing finishes",
  WEB,
  async ({ cocode, app, browser, screen }) => {
    const project = await cocode.project("primary");
    const parent = await cocode.thread({
      project,
      title: "Current work",
      messages: ["Keep this conversation open"],
    });
    const origin = app.baseUrl ?? "";
    const server = startSecondServer(origin);
    try {
      const { host } = await server.ready;
      const second = makeState(SECOND_HOME);
      await server.link({ access: "full-access" });

      const linkedProject = await second.state.project("linked");
      const linkedTitle = "Remote design notes";
      const linkedPrompt = "Read the remote design notes";
      const remoteThread = await second.state.thread({
        project: linkedProject,
        title: linkedTitle,
        messages: [linkedPrompt],
      });
      const via = await runPromise(environmentId(origin));
      const linked = await runPromise(environmentId(host));
      await browser.setViewport({ width: 1440, height: 900 });

      // Restore the same saved tab that opening the delegated thread in the panel would leave.
      await browser.addInitScript(
        ({ via, linked, parentId, childId, title }) => {
          if (location.pathname !== `/${via}/${parentId}`) return;
          const id = `linked-thread:${encodeURIComponent(via)}:${encodeURIComponent(linked)}:${encodeURIComponent(childId)}`;
          localStorage.setItem(
            "cocode:right-panel-state:v2",
            JSON.stringify({
              version: 16,
              state: {
                byThreadKey: {
                  [`${via}:${parentId}`]: {
                    isOpen: true,
                    activeSurfaceId: id,
                    surfaces: [
                      {
                        kind: "linked-thread",
                        id,
                        viaEnvironmentId: via,
                        environmentId: linked,
                        threadId: childId,
                        label: "Scenario",
                        title,
                      },
                    ],
                  },
                },
                threadPanelVisibilityByThreadKey: {},
              },
            }),
          );
        },
        {
          via,
          linked,
          parentId: parent.threadId,
          childId: remoteThread.threadId,
          title: linkedTitle,
        },
      );

      const tokenUrl = `${host}/oauth/token`;
      const requested = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      await browser.route(tokenUrl, async (route) => {
        if (route.request.method !== "POST") return route.fallback();
        requested.resolve();
        await release.promise;
        await route.continue();
      });
      try {
        await cocode.open(parent);
        await screen.getByText(linkedPrompt, { exact: true }).waitFor();
        const originalUrl = await browser.url();
        await screen.getByRole("button", "Connect to interact", { exact: true }).tap();
        await requested.promise;
        await screen.getByRole("button", `Close ${linkedTitle}`, { exact: true }).tap();

        release.resolve();
        await screen
          .getByText("This device is paired with it and can use its threads.", { exact: true })
          .waitFor();

        await app.screenshot("after-pairing-finishes");
        await expect(browser).toHaveURL(originalUrl);
      } finally {
        release.resolve();
        await browser.unroute(tokenUrl);
      }
    } finally {
      await server.stop();
    }
  },
);
