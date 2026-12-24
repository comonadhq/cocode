(() => {
  const finish = () => {
    globalThis.__cocodePreviewComposition?.resolve();
    delete globalThis.__cocodePreviewComposition;
  };
  document.addEventListener(
    "compositionstart",
    () => {
      finish();
      globalThis.__cocodePreviewComposition = Promise.withResolvers();
    },
    true,
  );
  document.addEventListener("compositionend", finish, true);
  document.addEventListener("blur", finish, true);
})();
