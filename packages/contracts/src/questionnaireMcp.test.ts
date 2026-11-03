import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { AskQuestionsInput } from "./questionnaireMcp.ts";
import { OrchestrationV2RuntimeRequestJson } from "./orchestrationV2.ts";

const decodeAskQuestions = Schema.decodeUnknownSync(AskQuestionsInput);

describe("questionnaire input", () => {
  it("retains questionnaire origin when a request closes", () => {
    const decode = Schema.decodeUnknownSync(OrchestrationV2RuntimeRequestJson);
    const request = {
      id: "request-1",
      nodeId: "node-1",
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      origin: "mcp_tool_call",
      status: "pending",
      responseCapability: { type: "live", providerSessionId: "session-1" },
      createdAt: "2026-11-03T00:00:00.000Z",
      resolvedAt: null,
    };
    const pending = decode(request);
    const closed = decode({
      ...request,
      status: "cancelled",
      responseCapability: { type: "not_resumable", reason: "The agent stopped." },
      resolvedAt: request.createdAt,
    });
    const encode = Schema.encodeSync(OrchestrationV2RuntimeRequestJson);
    expect(encode(pending)).toMatchObject({ origin: "mcp_tool_call", status: "pending" });
    expect(encode(closed)).toMatchObject({ origin: "mcp_tool_call", status: "cancelled" });
  });

  it("rejects competing recommendations and repeated option labels", () => {
    const decode = Schema.decodeUnknownExit(AskQuestionsInput);
    const question = (options: ReadonlyArray<unknown>) => ({
      questions: [{ question: "Which scope?", options }],
    });
    expect(
      decode(
        question([
          { label: "All", recommended: true },
          { label: "One", recommended: true },
        ]),
      )._tag,
    ).toBe("Failure");
    expect(decode(question([{ label: "All" }, { label: " All " }]))._tag).toBe("Failure");
    expect(
      decodeAskQuestions(question([{ label: " All ", recommended: true }, { label: "One" }])),
    ).toEqual({
      questions: [
        {
          question: "Which scope?",
          options: [{ label: "All", recommended: true }, { label: "One" }],
        },
      ],
    });
  });
});
