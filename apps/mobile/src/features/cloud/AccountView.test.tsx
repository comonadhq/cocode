import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

const babel: {
  transformFileSync: (path: string, options: Record<string, unknown>) => { code: string };
} = NodeModule.createRequire(import.meta.url)("@babel/core");

function accountView(platform: "ios" | "android") {
  const { code } = babel.transformFileSync(NodePath.join(__dirname, "AccountView.tsx"), {
    cwd: NodePath.resolve(__dirname, "../../.."),
    caller: {
      name: "metro",
      bundler: "metro",
      platform,
      isDev: false,
      supportsStaticESM: true,
      supportsReactCompiler: true,
    },
  });
  return code.slice(code.indexOf("export function AccountView"));
}

it("[control:ios-profile] keeps the route toolbar out of the iOS account sheet", () => {
  const sheet = accountView("ios");
  expect(sheet).not.toContain("AppBar");
  expect(sheet).toContain("SheetHeader");
  expect(sheet).toMatch(/presentation:\s*"inline"/);
  expect(accountView("android")).toContain("AppBar");
});
