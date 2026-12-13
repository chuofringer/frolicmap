import { useFiltersStore } from '@/stores/useFiltersStore'

/**
 * Count of active drawer-scoped filter facets, for the "Filters (N)" badge
 * shared by the mobile bottom bar's Filters button, the desktop "All
 * filters" chip, and the mobile list panel's Filters entry point. freeOnly
 * counts here AND renders as its own "Free only ✓" chip on desktop — free is
 * deliberately double-signalled (the shipped decision).
 */
export function useActiveFilterCount(): number {
  // Select only the facets this counts — a whole-store subscription would
  // re-render every badge on every nearby-center/reset change.
  const freeOnly = useFiltersStore((s) => s.freeOnly)
  const indoorOnly = useFiltersStore((s) => s.indoorOnly)
  const outdoorOnly = useFiltersStore((s) => s.outdoorOnly)
  const ageMin = useFiltersStore((s) => s.ageMin)
  const ageMax = useFiltersStore((s) => s.ageMax)
  return (
    (freeOnly ? 1 : 0) +
    (indoorOnly || outdoorOnly ? 1 : 0) +
    (ageMin !== 0 || ageMax !== 18 ? 1 : 0)
  )
}
