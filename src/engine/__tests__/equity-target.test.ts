// One stock-share setting (REQ-MCP-104): planRules.targetEquityShare is the
// share of the whole portfolio, and plan_check, project_retirement and
// compare_retirement_scenarios all read it the same way, safe ladder or not.
import { describe, expect, it } from 'vitest'
import {
  projectionGlidePath,
  restShareFor,
  wholeShareFor,
} from '../equity-target'
import { checkPlan } from '../plan-check'
import { projectRetirement, projectionWarnings } from '../retirement-projection'
import { compareScenarios } from '../scenario-comparison'
import type { Holding, Portfolio, UserProfile } from '../types'

function holding(
  id: string,
  symbol: string,
  assetClass: Holding['assetClass'],
  currentValue: number
): Holding {
  return {
    id,
    symbol,
    name: symbol,
    assetClass,
    shares: currentValue / 100,
    costBasis: currentValue,
    currentPrice: 100,
    currentValue,
  }
}

// $1,000,000 in one 401(k): $600K stocks, $300K bonds, $100K cash.
const portfolio: Portfolio = {
  id: 'p',
  name: 'Test',
  asOfDate: '2026-12-15',
  accounts: [
    {
      id: 'a-401k',
      name: 'BrokerageLink',
      institution: 'Fidelity',
      accountType: '401k',
      cashBalance: 100_000,
      cds: [],
      holdings: [
        holding('h1', 'VOO', 'us_equity', 600_000),
        holding('h2', 'BND', 'us_bond', 300_000),
      ],
    },
  ],
}

// A one-rung TIPS ladder at yield 0 costs exactly $100K today, so the money
// outside it is $900K.
const base: UserProfile = {
  currentAge: 53,
  targetRetirementAge: 60,
  annualExpenses: 70_000,
  socialSecurityAge: 67,
  socialSecurityMonthly: 3_000,
  safeLadder: {
    instrument: 'tips',
    accountType: '401k',
    rungs: [{ age: 60, amount: 100_000, yield: 0 }],
  },
}

const withTarget = (share: number): UserProfile => ({
  ...base,
  planRules: { targetEquityShare: share, minCashBufferYears: 0 },
})

const run = { seed: 42, paths: 300 }

describe('REQ-MCP-104 one stock-share setting', () => {
  it('converts between the whole portfolio and the money outside the ladder', () => {
    expect(restShareFor(0.5, 1_000_000, 900_000)).toBeCloseTo(5 / 9, 12)
    expect(wholeShareFor(5 / 9, 1_000_000, 900_000)).toBeCloseTo(0.5, 12)
    // No ladder: the two are the same number.
    expect(restShareFor(0.55, 1_000_000, 1_000_000)).toBe(0.55)
    // More than all of the rest is capped at 100% stocks.
    expect(restShareFor(0.95, 1_000_000, 900_000)).toBe(1)
  })

  for (const share of [0.46, 0.5, 0.55]) {
    it(`${Math.round(share * 100)}% means ${Math.round(share * 100)}% of everything in plan_check and project_retirement`, () => {
      const profile = withTarget(share)
      const check = checkPlan(
        portfolio,
        profile,
        profile.planRules!,
        '2026-12-15'
      )
      expect(check.measures.targetEquityShare).toBe(share)

      // The projection invests the $900K outside the ladder at the share that
      // is `share` of the whole $1M: the same overall share as plan_check.
      const path = projectionGlidePath(profile, 1_000_000, 900_000)
      expect(path).toHaveLength(1)
      const rest = path![0]!.equityShare
      expect(wholeShareFor(rest, 1_000_000, 900_000)).toBeCloseTo(
        check.measures.targetEquityShare,
        12
      )

      // And projectRetirement really runs that share: identical to the same
      // rest share given directly, and not the old reading of it as a share
      // of the rest (which held more stocks overall).
      const fromTarget = projectRetirement(portfolio, profile, run)
      const direct = projectRetirement(
        portfolio,
        { ...base, glidePath: [{ age: 53, equityShare: rest }] },
        run
      )
      expect(fromTarget.monteCarlo.successRate).toBe(
        direct.monteCarlo.successRate
      )
      // The balance at 60 on the expected path, before spending starts.
      const last = (p: typeof fromTarget) =>
        p.expectedPath.years.find(y => y.age === 60)!.endBalances.total
      expect(last(fromTarget)).toBeCloseTo(last(direct), 6)
      const oldReading = projectRetirement(
        portfolio,
        { ...base, glidePath: [{ age: 53, equityShare: share }] },
        run
      )
      expect(last(fromTarget)).not.toBeCloseTo(last(oldReading), 0)
    })
  }

  it('the target wins over a saved glide path, and the projection says so', () => {
    const profile: UserProfile = {
      ...withTarget(0.5),
      glidePath: [{ age: 53, equityShare: 0.9 }],
    }
    const a = projectRetirement(portfolio, profile, run)
    const b = projectRetirement(portfolio, withTarget(0.5), run)
    expect(a.monteCarlo.successRate).toBe(b.monteCarlo.successRate)
    expect(
      projectionWarnings(portfolio, profile).some(w =>
        w.includes('glidePath is not used')
      )
    ).toBe(true)
  })

  it('compare_retirement_scenarios stockShare is exact: the same run as saving that target', () => {
    const comparison = compareScenarios(
      portfolio,
      withTarget(0.46),
      [
        { name: '50% stocks', changes: {}, stockShare: 0.5 },
        { name: '55% stocks', changes: {}, stockShare: 0.55 },
      ],
      { seed: 42 }
    )
    const [current, fifty, fiftyFive] = comparison.scenarios
    expect(current!.profile.planRules?.targetEquityShare).toBe(0.46)
    expect(fifty!.profile.planRules?.targetEquityShare).toBe(0.5)
    // Other plan rules are kept.
    expect(fiftyFive!.profile.planRules?.minCashBufferYears).toBe(0)
    const saved55 = projectRetirement(portfolio, withTarget(0.55), {
      seed: 42,
    })
    expect(fiftyFive!.successRate).toBe(saved55.monteCarlo.successRate)
  })
})
