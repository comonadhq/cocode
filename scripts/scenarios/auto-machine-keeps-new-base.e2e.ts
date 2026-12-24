import { requirePresent } from "@cocode/shared/testing/requirePresent";
import { expect } from "e2e";
import type { ServerSettings } from "@cocode/contracts/settings";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import { COCODE_HOME } from "../e2e.config.ts";
import { SECOND_HOME, startSecondServer } from "./second-server.ts";
import { run } from "./shell.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./cocode.ts";
import { reportIdleMachines } from "./idle-machines.ts";

test(
  "Automatic routing keeps a base branch just created on the destination machine",
  WEB,
  async ({ cocode, app, screen, browser }) => {
    const repository = {
      ".git/config": '[remote "origin"]\n\turl = https://github.com/scenario/demo.git\n',
      "cocode.json": JSON.stringify({ defaultThreadEnvMode: "worktree" }),
    };
    await cocode.project("demo", repository);
    const configure = (
      home: string,
      origin: string,
      patch: Pick<ServerSettings, "newWorktreesStartFromOrigin" | "automaticGitFetchInterval">,
    ) =>
      runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const client = yield* rpcClient(home, origin);
            const { newWorktreesStartFromOrigin, automaticGitFetchInterval } = yield* client[
              "server.getSettings"
            ]({});
            yield* client["server.updateSettings"]({ patch });
            return { newWorktreesStartFromOrigin, automaticGitFetchInterval };
          }),
        ),
      );
    const localBranchesOnly = {
      newWorktreesStartFromOrigin: false,
      automaticGitFetchInterval: Duration.zero,
    };
    const previous = await configure(COCODE_HOME, app.baseUrl ?? "", localBranchesOnly);
    const second = makeState(SECOND_HOME);
    const server = startSecondServer(app.baseUrl ?? "");
    try {
      const { host, token } = await server.ready;
      await configure(SECOND_HOME, host, localBranchesOnly);
      const destination = await second.state.project("demo", repository);
      const git = (...args: string[]) => runPromise(run("git", args, { cwd: destination }));
      await git("branch", "-m", "destination-base");
      await git(
        "-c",
        "user.name=Scenario",
        "-c",
        "user.email=scenario@example.invalid",
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "Destination diverged",
      );
      await runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const client = yield* rpcClient(SECOND_HOME, host);
            const refs = yield* client["vcs.listRefs"]({ cwd: destination });
            if (!refs.refs.some((ref) => ref.name === "destination-base")) {
              throw new Error("The destination checkout was missing from the initial snapshot.");
            }
          }),
        ),
      );

      await reportIdleMachines(browser);
      await cocode.open();
      await screen
        .getByRole("combobox", /^Branch: (From )?main/)
        .first()
        .waitFor();
      const draftPath = new URL(await browser.url()).pathname;
      await app.open("/settings/connections");
      await screen.getByRole("button", "Add environment").tap();
      const dialog = screen.getByRole("dialog");
      await dialog.getByPlaceholder("backend.example.com").fill(host);
      await dialog.getByPlaceholder("PAIRCODE").fill(token);
      await dialog.getByRole("button", "Add environment").tap();

      await screen.getByRole("switch", "Automatically balance load").tap();
      await screen.getByRole("button", /^Load balancing/).tap();
      const preferences = screen.getByRole("combobox", "Scenario load preference");
      const setPreference = async (side: "first" | "last", value: string) => {
        await preferences[side]().tap();
        await screen.getByRole("option", value, { exact: true }).tap();
      };
      await setPreference("last", "Manual only");

      await app.open(draftPath);
      await screen
        .getByRole("combobox", "Run on")
        .getByText("Auto balance", { exact: true })
        .waitFor();
      await screen
        .getByRole("combobox", /^Branch: (From )?main/)
        .first()
        .waitFor();

      await app.open("/settings/connections");
      await screen.getByRole("button", /^Load balancing/).tap();
      await setPreference("last", "Normal");
      await setPreference("first", "Manual only");
      await git("branch", "main", "HEAD^");

      await app.open(draftPath);
      await screen
        .getByRole("combobox", /^Branch: (From )?main/)
        .first()
        .waitFor();
      await screen.getByRole("combobox", "Workspace").getByText("New worktree").waitFor();
      await screen.getByRole("textbox").fill("Plan the next change");
      await screen.getByRole("button", "Submit message").tap();
      await screen.getByRole("button", /^Changes vs /).waitFor();
      await app.screenshot("worktree-after-automatic-routing");
      const worktrees = async () => {
        const { stdout } = await git("worktree", "list", "--porcelain", "-z");
        return stdout
          .split("\0")
          .filter((line) => line.startsWith("worktree "))
          .map((line) => line.slice("worktree ".length))
          .filter((path) => path !== destination);
      };
      await expect.poll(async () => (await worktrees()).length).toBe(1);
      const [worktree] = await worktrees();
      const head = await git("-C", requirePresent(worktree), "log", "-1", "--format=%s");
      expect(head.stdout.trim()).toBe("Initial commit");
    } finally {
      await server.stop();
      await configure(COCODE_HOME, app.baseUrl ?? "", previous);
    }
  },
);
