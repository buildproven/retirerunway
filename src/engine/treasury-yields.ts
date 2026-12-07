// REQ-MCP-91: Treasury's own daily yield curves, the primary source for the
// 10-year Treasury yield, the TIPS real yields and a real yield for each
// ladder rung. Parsing is pure and deterministic; fetching lives in the MCP
// layer.
import type { MarketData, RealYieldPoint } from './types'

/** Treasury's daily par real yield curve (TIPS), XML. */
export const TREASURY_REAL_YIELD_URL =
  'https://home.treasury.gov/sites/default/files/interest-rates/real_yield.xml'

/** Treasury's daily par yield curve (nominal), XML. */
export const TREASURY_NOMINAL_YIELD_URL =
  'https://home.treasury.gov/sites/default/files/interest-rates/yield.xml'

export class TreasuryFeedError extends Error {}

const MONTHS: Record<string, string> = {
  JAN: '01',
  FEB: '02',
  MAR: '03',
  APR: '04',
  MAY: '05',
  JUN: '06',
  JUL: '07',
  AUG: '08',
  SEP: '09',
  OCT: '10',
  NOV: '11',
  DEC: '12',
}

/** "04-DEC-26" to "2026-12-04"; undefined when it does not match. */
function feedDate(text: string): string | undefined {
  const match = /^(\d{2})-([A-Z]{3})-(\d{2})$/.exec(text.trim().toUpperCase())
  if (match === null) return undefined
  const month = MONTHS[match[2]]
  if (month === undefined) return undefined
  return `20${match[3]}-${month}-${match[1]}`
}

function tag(record: string, name: string): string | undefined {
  const match = new RegExp(`<${name}>([^<]*)</${name}>`).exec(record)
  return match === null ? undefined : match[1].trim()
}

function percent(record: string, name: string): number | undefined {
  const text = tag(record, name)
  if (text === undefined || text === '') return undefined
  const value = Number(text)
  // Percent to decimal, rounded to 7 places so the output is stable.
  return Number.isFinite(value) ? Math.round(value * 1e5) / 1e7 : undefined
}

function records(xml: string): string[] {
  return xml.match(/<G_NEW_DATE>[\s\S]*?<\/G_NEW_DATE>/g) ?? []
}

/** The record with the newest date under `dateTag`, with its ISO date. */
function newest(
  xml: string,
  dateTag: string,
  feed: string
): { date: string; record: string } {
  let best: { date: string; record: string } | undefined
  for (const record of records(xml)) {
    const date = feedDate(tag(record, dateTag) ?? '')
    if (date === undefined) continue
    if (best === undefined || date > best.date) best = { date, record }
  }
  if (best === undefined)
    throw new TreasuryFeedError(`${feed}: no dated records in the feed`)
  return best
}

const REAL_TENORS: readonly [number, string][] = [
  [5, 'TC_5YEAR'],
  [7, 'TC_7YEAR'],
  [10, 'TC_10YEAR'],
  [20, 'TC_20YEAR'],
  [30, 'TC_30YEAR'],
]

/** The newest par real yield curve: date and points by maturity, in decimals. */
export function parseTreasuryRealYieldXml(xml: string): {
  date: string
  points: RealYieldPoint[]
} {
  const { date, record } = newest(xml, 'TIPS_CURVE_DATE', 'real yield curve')
  const points: RealYieldPoint[] = []
  for (const [years, name] of REAL_TENORS) {
    const value = percent(record, name)
    if (value !== undefined) points.push({ years, yield: value })
  }
  if (!points.some(p => p.years === 10))
    throw new TreasuryFeedError(`real yield curve: no 10-year value on ${date}`)
  return { date, points }
}

/** The newest 10-year Treasury yield (nominal), in decimals. */
export function parseTreasuryNominalYieldXml(xml: string): {
  date: string
  treasury10y: number
} {
  const { date, record } = newest(xml, 'BID_CURVE_DATE', 'par yield curve')
  const treasury10y = percent(record, 'BC_10YEAR')
  if (treasury10y === undefined)
    throw new TreasuryFeedError(`par yield curve: no 10-year value on ${date}`)
  return { date, treasury10y }
}

/**
 * The TIPS real yield for a maturity `termYears` out: linear on the saved
 * curve between its points, the nearest point outside them; without a curve,
 * the 10-year real yield.
 */
export function tipsRealYieldFor(
  data: Pick<MarketData, 'tipsReal10y' | 'tipsRealCurve'>,
  termYears: number
): number | undefined {
  const curve = [...(data.tipsRealCurve ?? [])].sort(
    (a, b) => a.years - b.years
  )
  if (curve.length === 0) return data.tipsReal10y
  const first = curve[0]
  const last = curve[curve.length - 1]
  if (termYears <= first.years) return first.yield
  if (termYears >= last.years) return last.yield
  for (let i = 1; i < curve.length; i++) {
    const hi = curve[i]
    const lo = curve[i - 1]
    if (termYears <= hi.years) {
      const t = (termYears - lo.years) / (hi.years - lo.years)
      return lo.yield + t * (hi.yield - lo.yield)
    }
  }
  return last.yield
}
