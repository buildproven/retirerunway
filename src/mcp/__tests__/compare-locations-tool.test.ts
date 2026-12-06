// @vitest-environment node
// compare_locations through the MCP server (REQ-MCP-89).
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport } from '@modelcontextprotocol/server'
import type { CallToolResult } from '@modelcontextprotocol/server'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'
import type { UserProfile } from '@/engine/types'
import { createPlanServer } from '../server'

const fixture = readFileSync(
  resolve(
    __dirname,
    '..',
    '..',
    '..',
    'skills',
    'retire-runway',
    'fixtures',
    'csv',
    'fidelity-sample.csv'
  ),
  'utf8'
)

const profile: UserProfile = {
  currentAge: 53,
  targetRetirementAge: 60,
  annualExpenses: 60_000,
  socialSecurityAge: 67,
  socialSecurityMonthly: 3_000,
  annualContributions: 30_000,
  stateTaxRate: 0.0495,
  stateExemptsRetirementIncome: true,
  spouse: {
    currentAge: 52,
    socialSecurityAge: 67,
    socialSecurityMonthly: 1_500,
  },
  preMedicareHealthcare: 24_000,
  home: { estimatedValue: 600_000, low: 550_000, high: 650_000 },
  propertyTaxAnnual: 12_000,
}

let client: Client
let root: string

async function call(
  name: string,
  args: Record<string, unknown> = {}
): Promise<CallToolResult> {
  return (await client.callTool({ name, arguments: args })) as CallToolResult
}

function ok(result: CallToolResult): Record<string, unknown> {
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
  return result.structuredContent as Record<string, unknown>
}

beforeAll(async () => {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  await createPlanServer().connect(serverTransport)
  client = new Client({ name: 'compare-locations-test', version: '0.0.0' })
  await client.connect(clientTransport)
})

afterAll(async () => {
  await client.close()
})

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'rr-locations-'))
  process.env.RETIRE_RUNWAY_DATA_DIR = join(root, 'data')
  ok(await call('save_profile', { profile }))
  ok(
    await call('import_positions', {
      csv: fixture,
      asOfDate: '2026-11-17',
      save: true,
    })
  )
})

afterEach(() => {
  delete process.env.RETIRE_RUNWAY_DATA_DIR
  rmSync(root, { recursive: true, force: true })
})

interface Place {
  id: string
  homePrice: number
  annualHousingCostChange: number
  sources: string[]
}

describe('REQ-MCP-89: compare_locations', () => {
  it('REQ-MCP-89 compares staying with moving to the default states, with sources', async () => {
    const out = ok(await call('compare_locations'))
    const places = out.places as Place[]
    expect(places.map(p => p.id)).toEqual(['NC', 'SC', 'TN', 'GA'])
    for (const p of places) expect(p.sources.length).toBeGreaterThan(0)
    // Tennessee: median home $286,700 x 0.50% = $1,433.50, against $12,000 now.
    expect(places.find(p => p.id === 'TN')?.annualHousingCostChange).toBe(
      -10_566
    )
    const scenarios = out.scenarios as { name: string; successRate: number }[]
    expect(scenarios.map(s => s.name)).toEqual([
      'Current plan',
      'Move to North Carolina',
      'Move to South Carolina',
      'Move to Tennessee',
      'Move to Georgia',
    ])
    expect(out.moveAge).toBe(60)
  })

  it('REQ-MCP-89 refuses research-only countries and asks for the property tax', async () => {
    const au = await call('compare_locations', { places: ['AU'] })
    expect(au.isError).toBe(true)
    expect(JSON.stringify(au.content)).toContain('research only')
    ok(await call('update_profile', { remove: ['propertyTaxAnnual'] }))
    const noTax = await call('compare_locations', { places: ['TN'] })
    expect(noTax.isError).toBe(true)
    expect(JSON.stringify(noTax.content)).toContain('currentPropertyTax')
  })

  it('REQ-MCP-89 uses a home price whatever the case of its place id', async () => {
    const lower = ok(
      await call('compare_locations', {
        places: ['nc'],
        homePrices: { nc: 450_000 },
      })
    )
    const upper = ok(
      await call('compare_locations', {
        places: ['NC'],
        homePrices: { NC: 450_000 },
      })
    )
    const lowerPlace = (lower.places as Place[])[0]
    const upperPlace = (upper.places as Place[])[0]
    expect(lowerPlace?.homePrice).toBe(450_000)
    expect(upperPlace?.homePrice).toBe(450_000)
    // Not the NC median ($288,900): the owner's price sets the property tax.
    expect(lowerPlace?.annualHousingCostChange).toBe(
      upperPlace?.annualHousingCostChange
    )
    expect(lower.scenarios).toEqual(upper.scenarios)
  })

  it("REQ-MCP-89 warns when a place's figures are over 12 months old", async () => {
    // Illinois figures are dated 2025-11-01; the snapshot is 2026-11-17.
    const out = ok(await call('compare_locations', { places: ['IL'] }))
    expect(out.warnings as string[]).toContain(
      'Illinois figures are from 2025-11-01, over 12 months old: refresh them'
    )
  })
})
