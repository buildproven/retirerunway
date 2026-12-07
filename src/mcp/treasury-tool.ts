// REQ-MCP-91: refresh_treasury_yields reads Treasury's own daily par yield
// curves, the primary source, and saves the 10-year Treasury yield, the
// 10-year TIPS real yield and the TIPS real curve on the profile's market
// data, keeping every other figure there. No AI touches the numbers.
import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import {
  TREASURY_NOMINAL_YIELD_URL,
  TREASURY_REAL_YIELD_URL,
  TreasuryFeedError,
  parseTreasuryNominalYieldXml,
  parseTreasuryRealYieldXml,
} from '../engine/treasury-yields'
import type { MarketData, RealYieldPoint, UserProfile } from '../engine/types'
import { compareMarket } from '../engine/plan-policy'
import { openDataStore } from './git-store'
import { errorResult, fromStore } from './portfolio-tools'
import { jsonResult } from './result'
import { userProfileSchema } from './schemas'

/** Fetches a URL's body as text; tests pass a fake. */
export type FetchText = (url: string) => Promise<string>

const FETCH_TIMEOUT_MS = 10_000

export const defaultFetchText: FetchText = async url => {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { accept: 'application/xml' },
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.text()
}

export interface TreasuryYields {
  /** The older of the two feeds' newest dates, YYYY-MM-DD. */
  readonly date: string
  readonly treasury10y: number
  readonly points: readonly RealYieldPoint[]
}

/** Where the yields came from, written as one sources line. */
function sourceLine(y: TreasuryYields): string {
  return `U.S. Treasury daily par yield curves, ${y.date}: 10-yr Treasury ${(y.treasury10y * 100).toFixed(2)}%, TIPS real ${y.points
    .map(p => `${p.years}y ${(p.yield * 100).toFixed(2)}%`)
    .join(', ')} (home.treasury.gov real_yield.xml, yield.xml)`
}

/** Older yield lines this one replaces. */
function isYieldSource(line: string): boolean {
  return /^(FRED|U\.S\. Treasury)/.test(line)
}

/**
 * The market data with Treasury's yields in place: treasury10y, tipsReal10y
 * (the curve's 10-year point), tipsRealCurve and asOfDate set; every other
 * field kept; the old Treasury or FRED sources line replaced.
 */
export function mergeTreasuryYields(
  existing: MarketData | undefined,
  y: TreasuryYields
): MarketData {
  const tenYear = y.points.find(p => p.years === 10)?.yield
  const sources = [
    sourceLine(y),
    ...(existing?.sources ?? []).filter(line => !isYieldSource(line)),
  ].slice(0, 20)
  return {
    ...existing,
    asOfDate: y.date,
    treasury10y: y.treasury10y,
    ...(tenYear === undefined ? {} : { tipsReal10y: tenYear }),
    tipsRealCurve: [...y.points],
    sources,
  }
}

/** Both Treasury feeds, read and parsed; throws naming the feed that failed. */
export async function readTreasuryYields(
  fetchText: FetchText
): Promise<TreasuryYields> {
  const read = async (url: string) => {
    try {
      return await fetchText(url)
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      throw new TreasuryFeedError(`could not read ${url}: ${why}`)
    }
  }
  const [realXml, nominalXml] = await Promise.all([
    read(TREASURY_REAL_YIELD_URL),
    read(TREASURY_NOMINAL_YIELD_URL),
  ])
  const real = parseTreasuryRealYieldXml(realXml)
  const nominal = parseTreasuryNominalYieldXml(nominalXml)
  return {
    date: real.date < nominal.date ? real.date : nominal.date,
    treasury10y: nominal.treasury10y,
    points: real.points,
  }
}

const refreshInput = z.strictObject({
  save: z.boolean().optional(),
})

export function registerTreasuryTools(
  server: McpServer,
  fetchText: FetchText = defaultFetchText
): void {
  server.registerTool(
    'refresh_treasury_yields',
    {
      title: 'Refresh Treasury yields',
      description:
        "Read today's yields from the primary source, U.S. Treasury's own daily par yield curve and par real yield curve (home.treasury.gov), and save them on the profile's marketData: treasury10y, tipsReal10y and tipsRealCurve (TIPS real yields at 5, 7, 10, 20 and 30 years, so each ladder rung is priced at its own maturity). Every other market figure (forecasts, CD yields, annuity quotes) is kept. Call this before any market search: use search only for figures no primary feed covers. save: false returns the yields without saving. Without a saved profile it returns them unsaved.",
      inputSchema: refreshInput,
    },
    async ({ save }) => {
      let yields: TreasuryYields
      try {
        yields = await readTreasuryYields(fetchText)
      } catch (error) {
        return errorResult([
          {
            field: 'treasury',
            message:
              error instanceof Error
                ? `${error.message} (nothing saved; try again later or read the yields from home.treasury.gov and save them with save_market_data)`
                : String(error),
          },
        ])
      }
      const summary = {
        date: yields.date,
        treasury10y: yields.treasury10y,
        tipsReal10y: yields.points.find(p => p.years === 10)?.yield ?? null,
        tipsRealCurve: yields.points,
        sources: [TREASURY_NOMINAL_YIELD_URL, TREASURY_REAL_YIELD_URL],
      }
      if (save === false) return jsonResult({ saved: false, yields: summary })

      const read = await fromStore(async () =>
        openDataStore('refresh_treasury_yields').readProfile()
      )
      if (!read.ok) return errorResult([read.error])
      if (read.value === undefined)
        return jsonResult({
          saved: false,
          reason: 'no profile saved yet: the yields are returned, not saved',
          yields: summary,
        })
      const marketData = mergeTreasuryYields(
        read.value.profile.marketData,
        yields
      )
      const shape = userProfileSchema.safeParse({
        ...read.value.profile,
        marketData,
      })
      if (!shape.success)
        return errorResult(
          shape.error.issues.map(issue => ({
            field: ['profile', ...issue.path.map(String)].join('.'),
            message: issue.message,
          }))
        )
      const saved = await fromStore(async () =>
        openDataStore('refresh_treasury_yields').saveProfile(
          shape.data as UserProfile,
          new Date().toISOString()
        )
      )
      if (!saved.ok) return errorResult([saved.error])
      return jsonResult({
        saved: true,
        yields: summary,
        marketData,
        comparison: compareMarket(marketData),
        updatedAt: saved.value.updatedAt,
      })
    }
  )
}
