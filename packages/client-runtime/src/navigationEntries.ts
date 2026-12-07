export const OPTIONAL_NAVIGATION_ENTRIES = ["pullRequests", "issues", "usage"] as const;
export type OptionalNavigationEntry = (typeof OPTIONAL_NAVIGATION_ENTRIES)[number];
