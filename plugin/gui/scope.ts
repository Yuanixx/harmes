/**
 * Selection-preserving filter helper, adapted from Orca.
 *
 * Source: stablyai/orca (MIT License, Copyright (c) 2026 Lovecast Inc.)
 *   src/renderer/src/components/activity/thread-list/activity-scope-filter.ts
 *   ref v1.4.281 (commit 6d1c1d05c733b7ba27685e586c5b0e9927803654)
 * Upstream symbol: filterThreadsByActivityScope. Its `exemptPaneKey` rule keeps the open row
 * visible when a scope change would otherwise hide it, while `matchingThreads` stays the
 * strict set and `hiddenCount` stays honest.
 *
 * Adapted for Harmes: generic over items with an id, a boolean predicate instead of Orca's
 * host/repo/workspace scope shape, and an explicit `keptHidden` flag so the panel can tell
 * the user the selected item is outside the active filter. Input identity is preserved when
 * nothing is hidden, matching upstream. `hiddenCount` counts strict-filter exclusions
 * (items.length - matching.length) and therefore includes an exempted selected row; upstream's
 * hiddenCount only counts rows hidden from view (threads.length - visibleThreads.length).
 */

export interface ScopedFilterResult<T> {
  /** Strict matches plus the selected item when the filter excludes it. */
  visible: T[]
  /** Strict matches only. */
  matching: T[]
  /** Items excluded by the filter (including a kept selected item). */
  hiddenCount: number
  /** True when the selected item is visible only because it was exempted. */
  keptHidden: boolean
}

export function filterKeepingSelected<T>(
  items: T[],
  matches: (item: T) => boolean,
  idOf: (item: T) => string,
  keepID: string | null,
): ScopedFilterResult<T> {
  const matching: T[] = []
  const visible: T[] = []
  let keptHidden = false
  for (const item of items) {
    if (matches(item)) {
      matching.push(item)
      visible.push(item)
    } else if (keepID !== null && idOf(item) === keepID) {
      visible.push(item)
      keptHidden = true
    }
  }
  return {
    visible: visible.length === items.length ? items : visible,
    matching: matching.length === items.length ? items : matching,
    hiddenCount: items.length - matching.length,
    keptHidden,
  }
}
