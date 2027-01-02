import { BRAND_HOST, BRAND_LATEST_ORIGIN } from "@cocode/shared/brand";
import { matchers, routes, type VercelConfig } from "@vercel/config/v1";

const ROUTER_HOST = BRAND_HOST;
const LATEST_ORIGIN = BRAND_LATEST_ORIGIN;

export const config: VercelConfig = {
  buildCommand:
    'cp ../../scripts/install.sh public/install.sh && vp run --filter @cocode/web build && node ../../scripts/apply-web-brand-assets.ts --channel "${VITE_HOSTED_APP_CHANNEL:-latest}"',
  git: {
    deploymentEnabled: false,
  },
  installCommand:
    "npm install -g vite-plus && vp install --ignore-scripts --filter '@cocode/scripts...' --filter '@cocode/web...'",
  routes: [
    // The release feed (desktop updates, install.sh, `cocode update`) is
    // served by api/releases.ts on every host, before host routing.
    { src: "/releases/(.*)", dest: "/api/releases?path=$1" },
    // One release stream: the bare host serves the latest deployment.
    {
      src: "/(.*)",
      has: [matchers.host(ROUTER_HOST)],
      dest: `${LATEST_ORIGIN}/$1`,
    },
    // Build files have a hash or version in their path. "hit" skips missing files, which get index.html.
    { handle: "hit" },
    {
      src: "/assets/(.*)",
      headers: { "Cache-Control": "public, max-age=31536000, immutable" },
      continue: true,
    },
  ],
  rewrites: [
    // Apple fetches it without an extension; the .json file is served as application/json.
    routes.rewrite(
      "/.well-known/apple-app-site-association",
      "/.well-known/apple-app-site-association.json",
    ),
    routes.rewrite("/(.*)", "/index.html"),
  ],
};
