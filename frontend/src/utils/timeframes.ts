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

/**
 * Parse a display token (e.g. `"15m"`, `"1d"`) back into a `ChartTimeframe`.
 * Returns null when the token doesn't match `<positive integer><unit>`, e.g.
 * an empty string or an unrecognised unit.
 */
export function parseTimeframe(token: string): ChartTimeframe | null {
  const match = /^(\d+)([a-zA-Z]+)$/.exec(token)
  if (!match) {
    return null
  }
  const [, digits, unit] = match
  const value = Number(digits)
  if (!Number.isFinite(value) || value <= 0) {
    return null
  }
  return { value, unit: (unit ?? '').toLowerCase() }
}

/**
 * Sort a list of display tokens (e.g. `["1d", "15m"]`) ascending by unit
 * weight then value, reusing `compareTimeframes`. Tokens that fail to parse
 * are kept (never dropped) and sorted alphabetically after all valid ones.
 */
export function sortTimeframeTokens(tokens: string[]): string[] {
  const parsed: { token: string; timeframe: ChartTimeframe }[] = []
  const unparseable: string[] = []
  for (const token of tokens) {
    const timeframe = parseTimeframe(token)
    if (timeframe) {
      parsed.push({ token, timeframe })
    } else {
      unparseable.push(token)
    }
  }
  parsed.sort((a, b) => compareTimeframes(a.timeframe, b.timeframe))
  return [...parsed.map((p) => p.token), ...unparseable.sort()]
}
