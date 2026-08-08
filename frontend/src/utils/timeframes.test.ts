import { describe, expect, it } from 'vitest'
import type { ChartTimeframe } from '@/types/preferences'
import en from '@/i18n/locales/en.json'
import fr from '@/i18n/locales/fr.json'
import es from '@/i18n/locales/es.json'
import itLocale from '@/i18n/locales/it.json'
import de from '@/i18n/locales/de.json'
import pt from '@/i18n/locales/pt.json'
import {
  TIMEFRAME_UNITS,
  compareTimeframes,
  formatTimeframe,
  parseTimeframe,
  sortTimeframeTokens,
  sortTimeframes,
} from './timeframes'

describe('TIMEFRAME_UNITS', () => {
  it('is lowercase — case never carries meaning (issue #263)', () => {
    expect([...TIMEFRAME_UNITS]).toEqual(['m', 'h', 'd', 'w'])
  })

  it('has a translation key for every unit in every locale', () => {
    const locales = { en, fr, es, it: itLocale, de, pt }
    const expected = [...TIMEFRAME_UNITS].sort()

    for (const [lang, content] of Object.entries(locales)) {
      const labels: Record<string, string> = content.trade.form.timeframe_units
      expect(Object.keys(labels).sort(), lang).toEqual(expected)
    }
  })
})

describe('formatTimeframe', () => {
  it('concatenates value and unit', () => {
    expect(formatTimeframe({ value: 15, unit: 'm' })).toBe('15m')
    expect(formatTimeframe({ value: 1, unit: 'd' })).toBe('1d')
    expect(formatTimeframe({ value: 1, unit: 'w' })).toBe('1w')
  })
})

describe('sortTimeframes', () => {
  it('sorts ascending by unit weight then value', () => {
    const input: ChartTimeframe[] = [
      { value: 1, unit: 'w' },
      { value: 4, unit: 'h' },
      { value: 15, unit: 'm' },
      { value: 1, unit: 'd' },
      { value: 1, unit: 'h' },
      { value: 1, unit: 'm' },
      { value: 5, unit: 'm' },
    ]
    expect(sortTimeframes(input).map(formatTimeframe)).toEqual([
      '1m',
      '5m',
      '15m',
      '1h',
      '4h',
      '1d',
      '1w',
    ])
  })

  it('does not mutate the input array', () => {
    const input: ChartTimeframe[] = [
      { value: 4, unit: 'h' },
      { value: 1, unit: 'm' },
    ]
    sortTimeframes(input)
    expect(input.map(formatTimeframe)).toEqual(['4h', '1m'])
  })
})

describe('compareTimeframes', () => {
  it('orders minutes before hours before days before weeks', () => {
    expect(compareTimeframes({ value: 1, unit: 'm' }, { value: 1, unit: 'h' })).toBeLessThan(0)
    expect(compareTimeframes({ value: 1, unit: 'h' }, { value: 1, unit: 'd' })).toBeLessThan(0)
    expect(compareTimeframes({ value: 1, unit: 'd' }, { value: 1, unit: 'w' })).toBeLessThan(0)
  })

  it('orders by value within the same unit', () => {
    expect(compareTimeframes({ value: 5, unit: 'm' }, { value: 15, unit: 'm' })).toBeLessThan(0)
  })
})

describe('parseTimeframe', () => {
  it('parses a display token into value and unit', () => {
    expect(parseTimeframe('15m')).toEqual({ value: 15, unit: 'm' })
    expect(parseTimeframe('1d')).toEqual({ value: 1, unit: 'd' })
    expect(parseTimeframe('4h')).toEqual({ value: 4, unit: 'h' })
  })

  it('lowercases the unit', () => {
    expect(parseTimeframe('15M')).toEqual({ value: 15, unit: 'm' })
  })

  it('returns null for unparseable tokens', () => {
    expect(parseTimeframe('')).toBeNull()
    expect(parseTimeframe('abc')).toBeNull()
    expect(parseTimeframe('m15')).toBeNull()
    expect(parseTimeframe('0m')).toBeNull()
  })
})

describe('sortTimeframeTokens', () => {
  it('sorts tokens ascending by unit weight then value', () => {
    expect(sortTimeframeTokens(['15m', '1d', '1h', '1m', '4h', '5m'])).toEqual([
      '1m',
      '5m',
      '15m',
      '1h',
      '4h',
      '1d',
    ])
  })

  it('keeps unparseable tokens, sorted alphabetically after the valid ones', () => {
    expect(sortTimeframeTokens(['1d', 'weird', '1m', 'abc'])).toEqual([
      '1m',
      '1d',
      'abc',
      'weird',
    ])
  })
})
