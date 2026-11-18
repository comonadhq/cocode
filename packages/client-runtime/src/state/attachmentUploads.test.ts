import { EnvironmentId } from "@cocode/contracts";
import { expect, it, vi } from "vite-plus/test";

import { createAttachmentUploadRegistry } from "./attachmentUploads.ts";

const local = { environmentId: EnvironmentId.make("local"), id: "file" };
const paired = { ...local, environmentId: EnvironmentId.make("paired") };

it("[control:int-attachment-upload-owners] continues a shared transfer after one consumer leaves and keeps environment results separate", async () => {
  const localBytes = Promise.withResolvers<string>();
  const pairedBytes = Promise.withResolvers<string>();
  const transfer = vi.fn((request: typeof local, _signal: AbortSignal) =>
    request.environmentId === local.environmentId ? localBytes.promise : pairedBytes.promise,
  );
  const releaseUnused = vi.fn();
  const registry = createAttachmentUploadRegistry({
    transfer,
    concurrencyPerEnvironment: 1,
    environmentId: (request) => request.environmentId,
    identity: (request) => request.id,
    releaseUnused,
  });
  const draft = registry.hold(local);
  const send = registry.hold(local);
  const remote = registry.hold(paired);
  await draft.release();
  expect(
    transfer.mock.calls.map(([request, signal]) => [request.environmentId, signal.aborted]),
  ).toEqual([
    [local.environmentId, false],
    [paired.environmentId, false],
  ]);

  localBytes.resolve("local-attachment");
  pairedBytes.resolve("remote-attachment");
  await expect(send.result).resolves.toBe("local-attachment");
  await expect(remote.result).resolves.toBe("remote-attachment");
  send.retain();
  await send.release();
  await remote.release();
  expect(releaseUnused).toHaveBeenCalledExactlyOnceWith(paired, "remote-attachment");
});

it("releases a detached result and waits for a retiring transfer before starting its replacement", async () => {
  const stale = Promise.withResolvers<string>();
  const current = Promise.withResolvers<string>();
  const transfer = vi
    .fn<(_request: typeof local, signal: AbortSignal) => Promise<string>>()
    .mockReturnValueOnce(stale.promise)
    .mockReturnValueOnce(current.promise);
  const releaseUnused = vi.fn();
  const registry = createAttachmentUploadRegistry({
    transfer,
    concurrencyPerEnvironment: 1,
    environmentId: (request) => request.environmentId,
    identity: (request) => request.id,
    releaseUnused,
  });
  const first = registry.hold(local);
  const released = first.release();
  const replacement = registry.hold(local);
  expect(transfer).toHaveBeenCalledOnce();
  expect(transfer.mock.calls[0]?.[1].aborted).toBe(true);

  stale.resolve("retired");
  await expect(first.result).rejects.toThrow("Upload cancelled");
  await released;
  expect(transfer).toHaveBeenCalledTimes(2);
  expect(releaseUnused).toHaveBeenCalledExactlyOnceWith(local, "retired");
  current.resolve("current");
  await expect(replacement.result).resolves.toBe("current");
  replacement.retain();
  await replacement.release();
  expect(releaseUnused).toHaveBeenCalledTimes(1);
});
