// @vitest-environment node
// REQ-MCP-91: refresh_treasury_yields reads Treasury's own daily yield curves
// (the primary source) and saves them on the profile's market data, keeping
// every other figure there.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport } from '@modelcontextprotocol/server'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  TREASURY_NOMINAL_YIELD_URL,
  TREASURY_REAL_YIELD_URL,
} from '@/engine/treasury-yields'
import type { MarketData, UserProfile } from '@/engine/types'
import { createPlanServer } from '../server'
import { mergeTreasuryYields } from '../treasury-tool'

const fixtures = resolve(
  __dirname,
  '..',
  '..',
  '..',
  'skills',
  'retire-runway',
  'fixtures',
  'treasury'
)
const feeds: Record<string, string> = {
  [TREASURY_REAL_YIELD_URL]: readFileSync(
    resolve(fixtures, 'real_yield.xml'),
    'utf8'
  ),
  [TREASURY_NOMINAL_YIELD_URL]: readFileSync(
    resolve(fixtures, 'yield.xml'),
    'utf8'
  ),
}

const existing: MarketData = {
  asOfDate: '2026-11-28',
  treasury10y: 0.0508,
  tipsReal10y: 0.0295,
  stockForecasts: [
    { source: 'Vanguard VCMM', asOf: '2026-09-30', mean: 0.058 },
  ],
  sources: [
    'FRED DGS10 10-yr Treasury 5.08% (2026-12-03)',
    'Vanguard VCMM as of 2026-09-30',
  ],
}

const profile: UserProfile = {
  currentAge: 53,
  targetRetirementAge: 60,
  annualExpenses: 96_000,
  marketData: existing,
}

let root: string
let client: Client
const fetched: string[] = []

async function connect(fetchText: (url: string) => Promise<string>) {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  await createPlanServer({ fetchText }).connect(serverTransport)
  client = new Client({ name: 'treasury-test', version: '0.0.0' })
  await client.connect(clientTransport)
}

async function call(
  name: string,
  args: Record<string, unknown> = {}
): Promise<CallToolResult> {
  return (await client.callTool({ name, arguments: args })) as CallToolResult
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'rr-treasury-'))
  process.env.RETIRE_RUNWAY_DATA_DIR = join(root, 'data')
  fetched.length = 0
  await connect(async url => {
    fetched.push(url)
    const body = feeds[url]
    if (body === undefined) throw new Error(`unexpected url ${url}`)
    return body
  })
})

afterEach(async () => {
  await client.close()
  delete process.env.RETIRE_RUNWAY_DATA_DIR
  rmSync(root, { recursive: true, force: true })
})

describe('REQ-MCP-91 refresh_treasury_yields', () => {
  it('REQ-MCP-91 merges the newest curves into market data and keeps the rest', () => {
    const merged = mergeTreasuryYields(existing, {
      date: '2026-12-04',
      treasury10y: 0.0501,
      points: [
        { years: 5, yield: 0.0273 },
        { years: 10, yield: 0.029 },
      ],
    })
    expect(merged.asOfDate).toBe('2026-12-04')
    expect(merged.treasury10y).toBe(0.0501)
    expect(merged.tipsReal10y).toBe(0.029)
    expect(merged.tipsRealCurve).toHaveLength(2)
    expect(merged.stockForecasts).toEqual(existing.stockForecasts)
    // The old FRED yield line is replaced by the Treasury line; others stay.
    expect(merged.sources?.[0]).toMatch(
      /^U\.S\. Treasury daily par yield curves, 2026-12-04/
    )
    expect(merged.sources).toContain('Vanguard VCMM as of 2026-09-30')
    expect(merged.sources?.some(s => s.startsWith('FRED'))).toBe(false)
  })

  it('REQ-MCP-91 reads both Treasury feeds and returns the yields without a saved profile', async () => {
    const result = await call('refresh_treasury_yields')
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
    const body = result.structuredContent as {
      saved: boolean
      yields: { date: string; treasury10y: number; tipsReal10y: number }
    }
    expect(new Set(fetched)).toEqual(
      new Set([TREASURY_REAL_YIELD_URL, TREASURY_NOMINAL_YIELD_URL])
    )
    expect(body.saved).toBe(false)
    expect(body.yields.date).toBe('2026-12-04')
    expect(body.yields.treasury10y).toBe(0.0501)
    expect(body.yields.tipsReal10y).toBe(0.0290335)
  })

  it('REQ-MCP-91 saves onto the profile market data when a profile is saved', async () => {
    const saved = await call('save_profile', { profile })
    expect(saved.isError, JSON.stringify(saved.content)).toBeFalsy()
    const result = await call('refresh_treasury_yields')
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
    expect((result.structuredContent as { saved: boolean }).saved).toBe(true)
    const read = await call('get_profile')
    const data = (
      read.structuredContent as { profile: { marketData: MarketData } }
    ).profile.marketData
    expect(data.treasury10y).toBe(0.0501)
    expect(data.tipsRealCurve?.find(p => p.years === 7)?.yield).toBe(0.0280797)
    expect(data.stockForecasts).toEqual(existing.stockForecasts)
  })

  it('REQ-MCP-91 a feed that cannot be read is a tool error naming it, and nothing is saved', async () => {
    await client.close()
    await connect(async () => {
      throw new Error('HTTP 503')
    })
    await call('save_profile', { profile })
    const result = await call('refresh_treasury_yields')
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toMatch(/treasury\.gov/)
    const read = await call('get_profile')
    expect(
      (read.structuredContent as { profile: { marketData: MarketData } })
        .profile.marketData.treasury10y
    ).toBe(0.0508)
  })
})
