import * as NodeDns from "node:dns";
import * as NodeReadline from "node:readline";
import * as Schema from "effect/Schema";

const Request = Schema.Struct({
  id: Schema.Int,
  host: Schema.String,
  options: Schema.Struct({
    family: Schema.optional(Schema.Union([Schema.Number, Schema.Literals(["IPv4", "IPv6"])])),
    hints: Schema.optional(Schema.Number),
    all: Schema.Literal(true),
    order: Schema.optional(Schema.Literals(["verbatim", "ipv4first", "ipv6first"])),
    verbatim: Schema.optional(Schema.Boolean),
  }),
});
const Reply = Schema.Union([
  Schema.Struct({
    id: Schema.Int,
    addresses: Schema.Array(Schema.Struct({ address: Schema.String, family: Schema.Number })),
  }),
  Schema.Struct({ id: Schema.Int, code: Schema.optional(Schema.String), message: Schema.String }),
]);

export type PeerNameLookupRequest = typeof Request.Type;
const decodeRequest = Schema.decodeUnknownSync(Schema.fromJsonString(Request));
export const decodeReply = Schema.decodeUnknownOption(Schema.fromJsonString(Reply));

export function runPeerNameLookupWorker(): void {
  NodeReadline.createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, host, options } = decodeRequest(line);
    NodeDns.lookup(host, options, (error, addresses) => {
      const reply: typeof Reply.Type =
        error === null ? { id, addresses } : { id, code: error.code, message: error.message };
      process.stdout.write(`${JSON.stringify(reply)}\n`);
    });
  });
}
