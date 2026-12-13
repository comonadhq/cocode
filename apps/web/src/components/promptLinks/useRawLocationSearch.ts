import { type ParsedLocation, useLocation, useRouter } from "@tanstack/react-router";

function useRawLocation(field: "search" | "href", fallback: (location: ParsedLocation) => string) {
  const router = useRouter();
  return useLocation({
    select: (location) => {
      const entry = router.history.location;
      return entry.state.__TSR_key === location.state.__TSR_key ? entry[field] : fallback(location);
    },
  });
}

export function useRawLocationSearch() {
  return useRawLocation("search", (location) => location.searchStr);
}

export function useRawLocationHref() {
  return useRawLocation("href", (location) => location.href);
}
