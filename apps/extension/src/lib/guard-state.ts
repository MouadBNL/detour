import { err, ok, type Result } from "@detour/result";

export type GuardedSite = {
  readonly domain: string;
};

export type HostAccessStatus = "granted" | "revoked";

/** A guarded site and whether Detour still has host access to it. */
export type GuardedSiteStatus = {
  readonly domain: string;
  readonly hostAccess: HostAccessStatus;
};

export type DomainError = {
  readonly type: "invalid_domain";
  readonly raw: string;
};

const HOSTNAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/u;

/** Normalizes user input (`https://News.YCombinator.com/newest` or `example.com`) to a domain. */
export function normalizeDomain(input: string): Result<string, DomainError> {
  const trimmed = input.trim().toLowerCase().replace(/^\*\./u, "");
  if (!trimmed) return err({ type: "invalid_domain", raw: input });
  const withScheme = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
  if (!URL.canParse(withScheme)) return err({ type: "invalid_domain", raw: input });
  const hostname = new URL(withScheme).hostname.replace(/\.+$/u, "");
  if (!HOSTNAME_PATTERN.test(hostname) && hostname !== "localhost") {
    return err({ type: "invalid_domain", raw: input });
  }
  return ok(hostname);
}

/** Builds optional host-permission match patterns covering a domain and its subdomains. */
export function domainToOriginPatterns(domain: string): readonly string[] {
  if (domain === "localhost") {
    return ["*://localhost/*"];
  }
  return [`*://${domain}/*`, `*://*.${domain}/*`];
}

/** Returns true when `hostname` equals `domain` or is a subdomain of `domain`. */
export function hostnameMatchesDomain(hostname: string, domain: string): boolean {
  const normalizedHost = hostname.toLowerCase();
  const normalizedDomain = domain.toLowerCase();
  return normalizedHost === normalizedDomain || normalizedHost.endsWith(`.${normalizedDomain}`);
}

/** Returns the most specific guarded site covering `host` (longest matching domain), or null. */
export function findMatchingGuardedSite(
  host: string,
  sites: readonly GuardedSite[],
): GuardedSite | null {
  let best: GuardedSite | null = null;
  for (const site of sites) {
    if (!hostnameMatchesDomain(host, site.domain)) continue;
    if (best === null || site.domain.length > best.domain.length) {
      best = site;
    }
  }
  return best;
}

/** Extracts the hostname from an http(s) URL string, or returns null for non-web URLs. */
export function extractWebHostname(url: string | undefined): string | null {
  if (!url || !URL.canParse(url)) return null;
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return parsed.hostname.toLowerCase();
}
