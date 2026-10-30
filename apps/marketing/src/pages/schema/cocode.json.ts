import type { APIRoute } from "astro";

import { buildCoCodeProjectFileJsonSchema } from "@cocode/shared/cocodeProjectFile";

export const GET: APIRoute = () =>
  new Response(`${JSON.stringify(buildCoCodeProjectFileJsonSchema(), null, 2)}\n`, {
    headers: { "Content-Type": "application/json" },
  });
