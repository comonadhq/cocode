import Constants from "expo-constants";

import {
  resolveCloudPublicConfigFromExtra,
  type CloudPublicConfig,
  type ExpoCloudExtra,
} from "./publicConfig.logic";

export type { CloudPublicConfig };

export function resolveCloudPublicConfig(extra: ExpoCloudExtra = Constants.expoConfig?.extra) {
  return resolveCloudPublicConfigFromExtra(extra);
}

export function hasCloudPublicConfig(): boolean {
  const config = resolveCloudPublicConfig();
  return Boolean(config.supabase.url && config.supabase.publishableKey && config.relay.url);
}
