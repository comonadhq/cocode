// Sentry DSNs for the Comonad org (EU region). DSNs are public client keys, not secrets.
export const SENTRY_DSN = {
  ios: "https://571d2ea1f25ab163183b2ce8e943d5fe@o4512322505080832.ingest.de.sentry.io/4512322508423248",
  relay:
    "https://5063a7774f09d9864b469af8d0c8b18e@o4512322505080832.ingest.de.sentry.io/4512322511765584",
  web: "https://403c5bfa65f3bf434fa0559e1b229fc5@o4512322505080832.ingest.de.sentry.io/4512322512158800",
  desktop:
    "https://84105ccbc914ca5ac633df790a3422bf@o4512322505080832.ingest.de.sentry.io/4512322512486480",
} as const;

export const SENTRY_ORG = "comonad";
