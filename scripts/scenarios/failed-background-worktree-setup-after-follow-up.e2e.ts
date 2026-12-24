import * as NodeNet from "node:net";
import { ThreadId } from "@cocode/contracts/baseSchemas";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { COCODE_HOME } from "../e2e.config.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./cocode.ts";

const decodeThread = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ threadId: Schema.String })),
);

test(
  "A follow-up does not hide a later background setup failure",
  WEB,
  async ({ cocode, app, screen }) => {
    const gate = NodeNet.createServer({ pauseOnConnect: true });
    const connected = Promise.withResolvers<NodeNet.Socket>();
    gate.once("connection", connected.resolve);
    await new Promise<void>((resolve, reject) => {
      gate.once("error", reject);
      gate.listen(0, "127.0.0.1", resolve);
    });
    using _gate = { [Symbol.dispose]: () => gate.close() };
    const address = gate.address();
    if (!address || typeof address === "string") throw new Error("Missing setup gate port");
    const project = await cocode.project("failing-background-setup", {
      "setup.cjs": `require('node:net').connect(${address.port}, '127.0.0.1').on('end', () => {
      console.error('Could not prepare the demo');
      process.exitCode = 1;
    }).resume();`,
    });
    const { defaultProjectScripts } = await runPromise(
      Effect.gen(function* () {
        const client = yield* rpcClient(COCODE_HOME, app.baseUrl);
        return yield* client["server.getSettings"]({});
      }).pipe(Effect.scoped),
    );
    await using _settings = {
      [Symbol.asyncDispose]: () =>
        runPromise(
          Effect.gen(function* () {
            const client = yield* rpcClient(COCODE_HOME, app.baseUrl);
            yield* client["server.updateSettings"]({ patch: { defaultProjectScripts } });
          }).pipe(Effect.scoped),
        ),
    };
    await runPromise(
      Effect.gen(function* () {
        const client = yield* rpcClient(COCODE_HOME, app.baseUrl);
        yield* client["server.updateSettings"]({
          patch: {
            defaultProjectScripts: [
              {
                id: "prepare-demo",
                name: "Prepare demo",
                command: "node setup.cjs",
                icon: "play",
                runOnWorktreeCreate: true,
                async: true,
              },
            ],
          },
        });
        yield* client.subscribeServerConfig({}).pipe(
          Stream.filter((event) => {
            const providers =
              event.type === "snapshot"
                ? event.config.providers
                : event.type === "providerStatuses"
                  ? event.payload.providers
                  : [];
            return providers.some(
              (provider) =>
                provider.instanceId === "devReplay" &&
                provider.models.some((model) => model.slug === "showcase"),
            );
          }),
          Stream.runHead,
        );
      }).pipe(Effect.scoped, Effect.timeout("30 seconds")),
    );
    const { cli } = makeState(COCODE_HOME);
    const { stdout } = await runPromise(
      cli([
        "thread",
        "start",
        project,
        "Review the demo",
        "--worktree",
        "main",
        "--provider",
        "devReplay",
        "--model",
        "showcase",
        "--wait",
        "--json",
      ]),
    );
    const socket = await connected.promise;
    using _socket = { [Symbol.dispose]: () => socket.destroy() };
    const thread = decodeThread(stdout);
    await cocode.open(thread);
    await runPromise(cli(["thread", "send", thread.threadId, "Check the demo again", "--wait"]));
    await screen.getByText("Check the demo again", { exact: true }).last().waitFor();

    socket.end();
    await runPromise(
      Effect.gen(function* () {
        const client = yield* rpcClient(COCODE_HOME, app.baseUrl);
        yield* client.subscribeWorktreeSetup({ threadId: ThreadId.make(thread.threadId) }).pipe(
          Stream.filter(
            (snapshot) =>
              snapshot?.phase === "done" &&
              snapshot.stages.some(
                (stage) => stage.id === "setup-script" && stage.status === "failed",
              ),
          ),
          Stream.runHead,
        );
      }).pipe(Effect.scoped, Effect.timeout("15 seconds")),
    );
    await app.screenshot("setup-failed-after-follow-up");
    await expect(
      screen.getByText("Worktree ready, setup script failed", { exact: true }),
    ).toBeVisible();
  },
);
