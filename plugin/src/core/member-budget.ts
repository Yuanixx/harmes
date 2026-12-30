import type { TeamState } from "./types.ts"

/** Per-member caps use the largest individual charge; the observed ledger stays intact. */
export function budgetUsed(state: TeamState): number {
  if (state.budget.memberTokenBudget === undefined) return state.budget.tokensObserved

  let largest = 0
  for (const { usage } of state.members) {
    if (!usage) continue
    largest = Math.max(largest, usage.tokensObserved - (usage.breakdown?.observed.cacheRead ?? 0))
  }
  return largest
}
