// REQ-MCP-93: how much life insurance keeps the plan at the owner's goal if
// one spouse dies, for each death age tested, on the same portfolio and seed.
import { describe, expect, it } from 'vitest'
import { lifeInsuranceNeed } from '../life-insurance-need'
import { projectRetirement } from '../retirement-projection'
import type { AccountType, Portfolio, UserProfile } from '../types'

function account(id: string, accountType: AccountType, value: number) {
  return {
    id,
    name: id,
    institution: 'Test',
    accountType,
    cds: [],
    cashBalance: 0,
    holdings: [
      {
        id: `${id}-eq`,
        symbol: 'EQ',
        name: 'Equity',
        assetClass: 'us_equity' as const,
        shares: 1,
        costBasis: value * 0.6,
        currentPrice: value * 0.6,
        currentValue: value * 0.6,
      },
      {
        id: `${id}-bd`,
        symbol: 'BD',
        name: 'Bond',
        assetClass: 'us_bond' as const,
        shares: 1,
        costBasis: value * 0.4,
        currentPrice: value * 0.4,
        currentValue: value * 0.4,
      },
    ],
  }
}

const portfolio: Portfolio = {
  id: 'p',
  name: 'Test',
  asOfDate: '2026-11-17',
  accounts: [account('k', '401k', 700_000), account('b', 'brokerage', 30_000)],
}

const profile: UserProfile = {
  currentAge: 53,
  targetRetirementAge: 60,
  annualExpenses: 90_000,
  socialSecurityAge: 67,
  socialSecurityMonthly: 4_000,
  annualContributions: 30_000,
  spouse: {
    currentAge: 52,
    socialSecurityAge: 67,
    socialSecurityMonthly: 1_500,
  },
}

const PATHS = 200

describe('REQ-MCP-93 life insurance need', () => {
  it('REQ-MCP-93 finds the smallest cover, in steps, that brings each death case to the goal', () => {
    const out = lifeInsuranceNeed(portfolio, profile, {
      cases: [{ deceased: 'self', deathAge: 55 }],
      target: 0.85,
      paths: PATHS,
      step: 50_000,
    })
    const row = out.rows[0]
    expect(row.successWithout).toBeLessThan(0.85)
    expect(row.needed).not.toBeNull()
    expect(row.needed! % 50_000).toBe(0)
    expect(row.successWithNeeded).toBeGreaterThanOrEqual(0.85)
    // One step less falls short: the answer is the smallest.
    const less = projectRetirement(
      portfolio,
      {
        ...profile,
        survivor: {
          deceased: 'self',
          deathAge: 55,
          lifeInsurance: row.needed! - 50_000,
        },
      },
      { paths: PATHS }
    )
    expect(less.monteCarlo.successRate).toBeLessThan(0.85)
  })

  it('REQ-MCP-93 a case already at the goal needs none', () => {
    const without = projectRetirement(
      portfolio,
      {
        ...profile,
        survivor: { deceased: 'spouse', deathAge: 90, lifeInsurance: 0 },
      },
      { paths: PATHS }
    ).monteCarlo.successRate
    const out = lifeInsuranceNeed(portfolio, profile, {
      cases: [{ deceased: 'spouse', deathAge: 90 }],
      target: without,
      paths: PATHS,
    })
    expect(out.rows[0].needed).toBe(0)
    expect(out.rows[0].successWithNeeded).toBe(without)
  })

  it('REQ-MCP-93 a case the largest cover cannot rescue says so', () => {
    const out = lifeInsuranceNeed(
      portfolio,
      { ...profile, annualExpenses: 400_000 },
      {
        cases: [{ deceased: 'self', deathAge: 55 }],
        target: 0.95,
        paths: PATHS,
        max: 200_000,
      }
    )
    expect(out.rows[0].needed).toBeNull()
  })

  it('REQ-MCP-93 defaults: both spouses at the next year, the retirement age and 70; target the owner goal', () => {
    const out = lifeInsuranceNeed(
      portfolio,
      { ...profile, goals: { successRate: 0.8 } },
      { paths: 50 }
    )
    expect(out.target).toBe(0.8)
    expect(out.rows.map(r => `${r.deceased}@${r.deathAge}`)).toEqual([
      'self@54',
      'self@60',
      'self@70',
      'spouse@54',
      'spouse@60',
      'spouse@70',
    ])
  })

  it('REQ-MCP-93 is deterministic', () => {
    const run = () =>
      lifeInsuranceNeed(portfolio, profile, {
        cases: [{ deceased: 'self', deathAge: 55 }],
        target: 0.85,
        paths: 100,
      })
    expect(JSON.stringify(run())).toBe(JSON.stringify(run()))
  })
})
