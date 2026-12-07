import { queryOptions } from "@tanstack/react-query";
import type { BlockedTarget } from "../../lib/blocked-target.ts";
import { requestGateHit } from "../../lib/extension-api.ts";

/** Where the Gate keeps its Gate hit ID, so reloading the page reuses it. */
const GATE_HIT_HASH_PREFIX = "#gate-hit=";

function rememberedGateHit(): string | null {
  const { hash } = window.location;
  if (!hash.startsWith(GATE_HIT_HASH_PREFIX)) return null;
  return hash.slice(GATE_HIT_HASH_PREFIX.length) || null;
}

function rememberGateHit(gateHitId: string): void {
  window.history.replaceState(window.history.state, "", `${GATE_HIT_HASH_PREFIX}${gateHitId}`);
}

/**
 * The ID of this visit's Gate hit: the one remembered from an earlier load of this page, or a new
 * one recorded now. Null when the visit is not a Gate hit or recording failed; a Request is still
 * possible then, just not linked.
 */
async function gateHitFor(target: BlockedTarget, isGateHit: boolean): Promise<string | null> {
  if (!isGateHit) return null;
  const remembered = rememberedGateHit();
  if (remembered !== null) return remembered;
  const recorded = await requestGateHit(target.host);
  if (!recorded.ok) return null;
  rememberGateHit(recorded.value);
  return recorded.value;
}

/** Records the Gate hit once per page load; the Request awaits the same query. */
export function gateHitQueryOptions(target: BlockedTarget, isGateHit: boolean) {
  return queryOptions({
    queryKey: ["gate", "hit", target.href, isGateHit],
    queryFn: () => gateHitFor(target, isGateHit),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}
