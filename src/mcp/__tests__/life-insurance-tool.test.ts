// @vitest-environment node
// REQ-MCP-93: life_insurance_need over MCP, on a passed profile and portfolio.
import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport } from '@modelcontextprotocol/server'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPlanServer } from '../server'

const holding = (id: string, value: number) => ({
  id,
  symbol: id.toUpperCase(),
  name: id,
  assetClass: 'us_equity' as const,
  shares: 1,
  costBasis: value,
  currentPrice: value,
  currentValue: value,
})

const portfolio = {
  id: 'p',
  name: 'Test',
  asOfDate: '2026-11-17',
  accounts: [
    {
      id: 'k',
      name: '401k',
      institution: 'Test',
      accountType: '401k' as const,
      cds: [],
      cashBalance: 0,
      holdings: [holding('eq', 700_000)],
    },
  ],
}

const profile = {
  currentAge: 53,
  targetRetirementAge: 60,
  annualExpenses: 90_000,
  socialSecurityAge: 67,
  socialSecurityMonthly: 4_000,
  spouse: {
    currentAge: 52,
    socialSecurityAge: 67,
    socialSecurityMonthly: 1_500,
  },
}

let client: Client

beforeEach(async () => {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  await createPlanServer().connect(serverTransport)
  client = new Client({ name: 'cover-test', version: '0.0.0' })
  await client.connect(clientTransport)
})

afterEach(async () => {
  await client.close()
})

describe('REQ-MCP-93 life_insurance_need tool', () => {
  it('REQ-MCP-93 returns the cover needed for each case with a provenance stamp', async () => {
    const result = (await client.callTool({
      name: 'life_insurance_need',
      arguments: {
        portfolio,
        profile,
        cases: [{ deceased: 'self', deathAge: 55 }],
        target: 0.8,
        step: 50_000,
      },
    })) as CallToolResult
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
    const body = result.structuredContent as {
      target: number
      rows: { deceased: string; deathAge: number; needed: number | null }[]
      provenance: { tool: string }
    }
    expect(body.target).toBe(0.8)
    expect(body.rows).toHaveLength(1)
    expect(body.rows[0].deathAge).toBe(55)
    expect(body.provenance.tool).toBe('life_insurance_need')
  })

  it('REQ-MCP-93 refuses a target outside 50-99%', async () => {
    const result = (await client.callTool({
      name: 'life_insurance_need',
      arguments: { portfolio, profile, target: 1.2 },
    })) as CallToolResult
    expect(result.isError).toBe(true)
  })
})
