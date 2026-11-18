const prepareServerCompileCache = require("./prepare-server-compile-cache.cjs");

module.exports = async (context) => {
  const { validateLinuxPackage } = await import("./linux-glibc.ts");
  const { minimum, elfCount } = await validateLinuxPackage(context);
  console.log("[linux-glibc] " + elfCount + " ELF files require glibc " + minimum + " or later");
  await prepareServerCompileCache(context);
};
