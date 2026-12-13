type StorageModule = typeof import("../src/lib/storage");

export async function isolatedComposerDrafts(original: () => Promise<StorageModule>) {
  const storage = await original();
  return { ...storage, browserStorage: storage.createMemoryStorage };
}
