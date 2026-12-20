const SUPPORTED_TIME_ZONE_LIST: readonly string[] = [
  "UTC",
  ...Intl.supportedValuesOf("timeZone").filter((zone) => zone !== "UTC"),
];

const SUPPORTED_TIME_ZONE_SET: ReadonlySet<string> = new Set(SUPPORTED_TIME_ZONE_LIST);

const MODERN_IANA_ALIAS_MAP: Readonly<Record<string, string>> = {
  "Etc/UTC": "UTC",
  "Europe/Kyiv": "Europe/Kiev",
  "Asia/Kolkata": "Asia/Calcutta",
};

const MAPPED_CANONICAL_TIME_ZONES: ReadonlySet<string> = new Set(
  Object.values(MODERN_IANA_ALIAS_MAP),
);

export interface TimeZoneRegionGroup {
  region: string;
  zones: string[];
}

/**
 * Validates a canonical IANA time zone using exact case-sensitive membership
 * against an explicit "UTC" entry plus Intl.supportedValuesOf("timeZone").
 */
export function isValidIanaTimeZone(value: string): boolean {
  return SUPPORTED_TIME_ZONE_SET.has(value);
}

/**
 * Returns the deduplicated list of supported canonical time zones with "UTC" first.
 */
export function getSupportedTimeZones(): readonly string[] {
  return SUPPORTED_TIME_ZONE_LIST;
}

/**
 * Returns true for explicit canonical targets produced by MODERN_IANA_ALIAS_MAP
 * so non-V8 browsers can submit mapped workerd-canonical zones for authoritative server validation.
 */
export function isMappedCanonicalTimeZone(value: string): boolean {
  return MAPPED_CANONICAL_TIME_ZONES.has(value);
}

/**
 * Maps known modern IANA links emitted by non-V8 browsers directly to workerd-canonical
 * names (without reverting when absent from the browser's Intl set), otherwise checks
 * isValidIanaTimeZone.
 */
export function normalizeBrowserTimeZone(rawTimeZone: string): string | null {
  if (Object.hasOwn(MODERN_IANA_ALIAS_MAP, rawTimeZone)) {
    return MODERN_IANA_ALIAS_MAP[rawTimeZone];
  }
  return isValidIanaTimeZone(rawTimeZone) ? rawTimeZone : null;
}

/**
 * Groups time zones by region prefix with "UTC" placed first and preserves any
 * extra persisted zones even if absent from the browser's Intl list.
 */
export function groupTimeZonesByRegion(
  zones: readonly string[],
  extraZones: readonly string[] = [],
): TimeZoneRegionGroup[] {
  const uniqueZones = new Set<string>(zones);
  for (const extra of extraZones) {
    if (extra) {
      uniqueZones.add(extra);
    }
  }

  const buckets = new Map<string, string[]>();
  for (const zone of uniqueZones) {
    const slashIndex = zone.indexOf("/");
    const region = zone === "UTC" ? "UTC" : slashIndex > 0 ? zone.slice(0, slashIndex) : "Other";
    const list = buckets.get(region);
    if (list) {
      list.push(zone);
    } else {
      buckets.set(region, [zone]);
    }
  }

  const orderedRegions = Array.from(buckets.keys()).sort((a, b) => {
    if (a === "UTC") {
      return -1;
    }
    if (b === "UTC") {
      return 1;
    }
    return a.localeCompare(b);
  });

  return orderedRegions.map((region) => ({
    region,
    zones: (buckets.get(region) ?? []).sort((a, b) => a.localeCompare(b)),
  }));
}
