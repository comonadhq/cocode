// Written the way an agent with only the skill would write it.
// oxlint-disable effecttsgo/global-json-in-effect -- Eval fixture written as an agent would author a workflow module.
const { workflow, agent, stop, webhook, WebhookRequest } = CoCode;

export default [
  workflow(
    "deploy-watch",
    {
      version: 1,
      payload: WebhookRequest,
      triggers: [webhook("deploys", { key: (request) => request.headers["x-delivery-id"] })],
    },
    Effect.fn(function* (request) {
      const event = JSON.parse(request.body);
      if (event.status !== "failed") return yield* stop("the deploy did not fail");
      yield* agent("investigate", {
        project: "proj-1",
        brief: `The deploy of ${event.service} failed. Find out why and report the cause.`,
      });
    }),
  ),
];
