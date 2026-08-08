import type { ChartTimeframe } from '@/types/preferences'

/**
 * Selectable timeframe units, always lowercase (issue #263). Case never
 * carries meaning: the backend stores and returns these exact values. Order
 * matches the ascending sort weight.
 */
export const TIMEFRAME_UNITS = ['m', 'h', 'd', 'w'] as const

export type TimeframeUnit = (typeof TIMEFRAME_UNITS)[number]

// Ascending sort weight: minutes < hours < days < weeks.
const UNIT_WEIGHT: Record<string, number> = { m: 0, h: 1, d: 2, w: 3 }

/** Compare two timeframes ascending: by unit weight, then by value. */
export function compareTimeframes(a: ChartTimeframe, b: ChartTimeframe): number {
  const weightA = UNIT_WEIGHT[a.unit] ?? Number.MAX_SAFE_INTEGER
  const weightB = UNIT_WEIGHT[b.unit] ?? Number.MAX_SAFE_INTEGER
  if (weightA !== weightB) {
    return weightA - weightB
  }
  return a.value - b.value
}

/** Return a new list sorted ascending (e.g. `1m, 5m, 15m, 1h, 4h, 1d, 1w`). */
export function sortTimeframes(list: ChartTimeframe[]): ChartTimeframe[] {
  return [...list].sort(compareTimeframes)
}

/** Build the display/identity label for a timeframe (e.g. `"15m"`, `"1d"`). */
export function formatTimeframe(timeframe: ChartTimeframe): string {
  return `${timeframe.value}${timeframe.unit}`
}
