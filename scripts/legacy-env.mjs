export const LEGACY_ENV_PREFIX = "T3CODE_";
export const ENV_PREFIX = "COCODE_";

export function applyLegacyEnv(env = process.env) {
  const applied = [];
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith(LEGACY_ENV_PREFIX) || value === undefined) continue;
    const nextKey = ENV_PREFIX + key.slice(LEGACY_ENV_PREFIX.length);
    if (env[nextKey] === undefined || env[nextKey] === "") {
      env[nextKey] = value;
      applied.push(nextKey);
    }
  }
  return applied;
}
