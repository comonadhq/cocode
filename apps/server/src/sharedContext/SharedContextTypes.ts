import * as Schema from "effect/Schema";

export class SharedContextStoreError extends Schema.TaggedError<SharedContextStoreError>()(
  "SharedContextStoreError",
  { operation: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Shared-context local state failed during '${this.operation}'.`;
  }
}

export const DeliveryId = Schema.String.pipe(Schema.brand("SharedContextDeliveryId"));
export type DeliveryId = typeof DeliveryId.Type;
