import { requirePresent } from "@cocode/shared/testing/requirePresent";
import * as NodeModule from "node:module";
import { describe, expect, it } from "vite-plus/test";

import { settingsLinkAction } from "../../settings/settings-navigation";
import { workspaceSelectionsIn, workspaceTabNavigationState } from "./workspace-tab-navigation";

const home = { key: "home", name: "Home" };
const thread = {
  key: "thread",
  name: "Thread",
  params: { environmentId: "env", threadId: "thread-a" },
};
const pullRequest = {
  key: "pr",
  name: "PullRequest",
  params: { environmentId: "env", projectId: "project", repository: "o/r", number: 7 },
};
const settings = { key: "settings", name: "Settings" };
const requireFromNative = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("@react-navigation/native/package.json"),
);
const { getStateFromPath } = requireFromNative("@react-navigation/core") as {
  readonly getStateFromPath: typeof import("@react-navigation/native").getStateFromPath;
};
const { StackRouter } = NodeModule.createRequire(
  requireFromNative.resolve("@react-navigation/core/package.json"),
)("@react-navigation/routers") as {
  readonly StackRouter: typeof import("@react-navigation/native").StackRouter;
};
const available = { thread: () => true, pullRequest: () => true, issue: () => true };
const names = (state: { routes: readonly { name: string }[] }) =>
  state.routes.map((route) => route.name);

describe("workspace tab selections", () => {
  it("remembers the chat, pull request and Settings page each tab showed", () => {
    const afterThread = workspaceSelectionsIn([home, thread], {});
    const afterPullRequest = workspaceSelectionsIn([home, pullRequest], afterThread);
    expect(afterPullRequest).toMatchObject({
      threads: thread.params,
      pullRequests: pullRequest.params,
    });
    const afterSettings = workspaceSelectionsIn(
      [home, settings, { key: "appearance", name: "SettingsAppearance" }],
      afterPullRequest,
    );
    expect(afterSettings.settings).toBe("SettingsAppearance");
    expect(workspaceSelectionsIn([home, thread], afterSettings)).toBe(afterSettings);
  });
});

describe("opening a workspace tab", () => {
  const columns = { columns: true, check: available };

  it("opens the remembered page beside the list with columns, and the list without", () => {
    const state = { routes: [home, thread] };
    const selections = { threads: thread.params, pullRequests: pullRequest.params };
    expect(names(workspaceTabNavigationState(state, "pullRequests", selections, columns))).toEqual([
      "Home",
      "PullRequest",
    ]);
    expect(
      names(
        workspaceTabNavigationState(state, "pullRequests", selections, {
          columns: false,
          check: available,
        }),
      ),
    ).toEqual(["Home"]);
    expect(names(workspaceTabNavigationState(state, "settings", {}, columns))).toEqual([
      "Home",
      "Settings",
      "SettingsEnvironments",
    ]);
    expect(
      names(
        workspaceTabNavigationState(state, "settings", { settings: "SettingsMicrophone" }, columns),
      ),
    ).toEqual(["Home", "Settings", "SettingsVoice"]);
  });

  it("reopens a tab's page under the key it had, so its kept screen is reused", () => {
    const columnsAvailable = { columns: true, check: available };
    let selections = workspaceSelectionsIn([home, thread], {});
    const away = workspaceTabNavigationState(
      { routes: [home, thread] },
      "pullRequests",
      selections,
      {
        columns: false,
        check: available,
      },
    );
    selections = workspaceSelectionsIn(away.routes, selections);
    const back = workspaceTabNavigationState(away, "threads", selections, columnsAvailable);
    expect(back.routes.at(-1)).toMatchObject({ key: "thread", params: thread.params });
  });

  it("[control:sync-fix-50863] returns Chats to the chat this launch showed when a phone opens it from another tab", () => {
    const phone = { columns: false, fromAnotherTab: true, check: available };
    const list = { routes: [home] };
    const shown = workspaceSelectionsIn([home, thread], {});
    const back = workspaceTabNavigationState(list, "threads", shown, phone);
    expect(back.routes.at(-1)).toMatchObject({ key: "thread", params: thread.params });
    const reselected = { ...phone, fromAnotherTab: false };
    expect(names(workspaceTabNavigationState(list, "threads", shown, reselected))).toEqual([
      "Home",
    ]);
    const gone = { ...phone, check: { ...available, thread: () => false } };
    expect(names(workspaceTabNavigationState(list, "threads", shown, gone))).toEqual(["Home"]);
    expect(
      names(workspaceTabNavigationState(list, "threads", { threads: thread.params }, phone)),
    ).toEqual(["Home"]);
    const draft = { key: "draft", name: "Thread", params: { draft: { requestId: "r" } } };
    const afterDraft = workspaceSelectionsIn([home, draft], shown);
    expect(names(workspaceTabNavigationState(list, "threads", afterDraft, phone))).toEqual([
      "Home",
    ]);
  });

  it("reopens a draft the tab showed after its last chat, until another chat opens", () => {
    const columns = { columns: true, check: available };
    const draft = { key: "draft", name: "Thread", params: { draft: { requestId: "r" } } };
    const withDraft = workspaceSelectionsIn(
      [home, draft],
      workspaceSelectionsIn([home, thread], {}),
    );
    const back = workspaceTabNavigationState(
      { routes: [home, settings] },
      "threads",
      withDraft,
      columns,
    );
    expect(back.routes.at(-1)).toEqual(draft);
    const afterChat = workspaceSelectionsIn([home, thread], withDraft);
    const again = workspaceTabNavigationState(
      { routes: [home, settings] },
      "threads",
      afterChat,
      columns,
    );
    expect(again.routes.at(-1)).toMatchObject({ key: "thread", params: thread.params });
  });

  it("falls back to the list for a chat that no longer exists, or an unknown Settings page", () => {
    const missing = { thread: () => false, pullRequest: () => true, issue: () => true };
    expect(
      names(
        workspaceTabNavigationState(
          { routes: [home] },
          "threads",
          { threads: thread.params },
          {
            columns: true,
            check: missing,
          },
        ),
      ),
    ).toEqual(["Home"]);
    expect(
      names(
        workspaceTabNavigationState(
          { routes: [home] },
          "settings",
          { settings: "SettingsGone" },
          columns,
        ),
      ),
    ).toEqual(["Home", "Settings", "SettingsEnvironments"]);
  });
});

describe("Settings links", () => {
  it("keeps a linked page's params when the Settings tab is opened again", () => {
    const screens = { Home: "", Settings: "settings", SettingsUsage: "settings/usage" };
    const router = StackRouter({});
    const options = { routeNames: Object.keys(screens), routeParamList: {}, routeGetIdList: {} };
    const open = router.getRehydratedState({ routes: [{ name: "Home" }] }, options);
    const link = requirePresent(
      getStateFromPath("settings/usage?tab=usage", {
        initialRouteName: "Home",
        screens,
      }),
    );
    const action = requirePresent(settingsLinkAction(link, open));
    const linked = requirePresent(router.getStateForAction(open, action, options));
    const usage = requirePresent(linked.routes.at(-1));
    expect(usage).toMatchObject({ name: "SettingsUsage", params: { tab: "usage" } });

    const again = workspaceTabNavigationState(
      linked,
      "settings",
      workspaceSelectionsIn(linked.routes, {}),
      { columns: true, check: available },
    );
    expect(again.routes.at(-1)).toEqual(usage);
  });
});
