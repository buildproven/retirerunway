// REQ-CF-6 (BUI-2421): the mortgage payoff drop, spending phases and the home
// sale housing change reach the cash ladder, the risk score and the alerts, as
// they already reach the scenarios and the Monte Carlo (REQ-CF-2, REQ-CF-3).
import { describe, it, expect } from 'vitest'
import type { Account, Portfolio, UserProfile } from '../types'
import { generateLadderPlan } from '../ladder-plan'
import { calculateSequenceRisk } from '../risk-scoring'
import { generateAlerts } from '../alerts'
import { retirementExpenses } from '../portfolio-math'

const AS_OF = '2026-01-31'

function makePortfolio(cash: number, equity = 0): Portfolio {
  const account: Account = {
    id: 'acc-1',
    name: 'Brokerage',
    institution: 'Fidelity',
    accountType: 'brokerage',
    holdings:
      equity > 0
        ? [
            {
              id: 'h-1',
              symbol: 'VTI',
              name: 'Total Stock',
              assetClass: 'us_equity',
              shares: 1,
              costBasis: equity,
              currentPrice: equity,
              currentValue: equity,
            },
          ]
        : [],
    cds: [],
    cashBalance: cash,
  }
  return { id: 'p-1', name: 'Test', accounts: [account], asOfDate: AS_OF }
}

// Age 58 in 2026; the mortgage (24,000 a year inside the 60,000) ends in 2028,
// at age 60, the target retirement age.
function makeProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    currentAge: 58,
    targetRetirementAge: 60,
    annualExpenses: 60000,
    federalTaxBracket: 0.22,
    mortgage: {
      balance: 50000,
      asOfDate: AS_OF,
      monthlyPayment: 2000,
      payoffDate: '2028-06-30',
    },
    ...overrides,
  }
}

describe('REQ-CF-6 retirementExpenses', () => {
  it('drops the mortgage payment once it is paid off by the retirement age', () => {
    expect(retirementExpenses(makeProfile(), AS_OF)).toBe(36000)
  })

  it('keeps the payment while the mortgage runs past the retirement age', () => {
    const profile = makeProfile({
      mortgage: {
        balance: 200000,
        asOfDate: AS_OF,
        monthlyPayment: 2000,
        payoffDate: '2036-06-30',
      },
    })
    expect(retirementExpenses(profile, AS_OF)).toBe(60000)
  })

  it('reads the first projection year when already past the retirement age', () => {
    const profile = makeProfile({
      currentAge: 66,
      targetRetirementAge: 62,
      mortgage: {
        balance: 50000,
        asOfDate: AS_OF,
        monthlyPayment: 2000,
        payoffDate: '2028-06-30',
      },
    })
    // Payoff at age 68; the first projected year is age 67, still paying.
    expect(retirementExpenses(profile, AS_OF)).toBe(60000)
  })

  it('equals annualExpenses with no mortgage, phase or home sale', () => {
    const profile = makeProfile({ mortgage: undefined })
    expect(retirementExpenses(profile, AS_OF)).toBe(60000)
  })

  it('uses the spending phase in force at the retirement age', () => {
    const profile = makeProfile({
      mortgage: undefined,
      spendingPhases: [{ startAge: 60, annualExpenses: 48000 }],
    })
    expect(retirementExpenses(profile, AS_OF)).toBe(48000)
  })
})

describe('REQ-CF-6 ladder plan', () => {
  it('sizes each rung with that year’s expenses, dropping the mortgage payment', () => {
    const ladder = generateLadderPlan(makePortfolio(1_000_000), makeProfile(), {
      yearsOfCoverage: 5,
    })
    // Rung years 2027..2031 are ages 59..63; the payment ends at age 60.
    const byYear = new Map(ladder.rungs.map(r => [r.year, r.amount]))
    expect(byYear.get(2027)).toBe(60000)
    expect(byYear.get(2028)).toBe(36000)
    expect(byYear.get(2029)).toBe(36000)
    expect(byYear.get(2030)).toBe(36000)
    expect(byYear.get(2031)).toBe(36000)
    expect(ladder.totalFunded).toBe(204000)
  })

  it('counts covered years against each year’s need, not the first year’s', () => {
    const ladder = generateLadderPlan(makePortfolio(1_000_000), makeProfile(), {
      yearsOfCoverage: 5,
    })
    expect(ladder.yearsOfExpensesCovered).toBe(5)
    expect(ladder.annualExpenseTarget).toBe(60000)
  })

  it('partly funds a year against its own need', () => {
    // 60,000 + 18,000 of cash: year 1 is full, year 2 (36,000) half funded.
    const ladder = generateLadderPlan(makePortfolio(78000), makeProfile(), {
      yearsOfCoverage: 2,
    })
    expect(ladder.totalFunded).toBe(78000)
    expect(ladder.yearsOfExpensesCovered).toBe(1.5)
  })

  it('is unchanged without a mortgage', () => {
    const ladder = generateLadderPlan(
      makePortfolio(1_000_000),
      makeProfile({ mortgage: undefined }),
      { yearsOfCoverage: 3 }
    )
    expect(ladder.rungs.map(r => r.amount)).toEqual([60000, 60000, 60000])
    expect(ladder.yearsOfExpensesCovered).toBe(3)
  })

  it('still returns an empty ladder when every year needs nothing', () => {
    const ladder = generateLadderPlan(
      makePortfolio(1_000_000),
      makeProfile({ annualExpenses: 0, mortgage: undefined })
    )
    expect(ladder.rungs).toHaveLength(0)
    expect(ladder.yearsOfExpensesCovered).toBe(0)
  })

  it('skips a year whose spending the mortgage payment alone made up', () => {
    // 24,000 of spending is all mortgage; it ends at age 60 (year 2028).
    const profile = makeProfile({ annualExpenses: 24000 })
    const ladder = generateLadderPlan(makePortfolio(1_000_000), profile, {
      yearsOfCoverage: 4,
    })
    expect(ladder.rungs.map(r => [r.year, r.amount])).toEqual([[2027, 24000]])
    expect(ladder.yearsOfExpensesCovered).toBe(1)
  })
})

describe('REQ-CF-6 risk score', () => {
  it('measures the withdrawal rate on the spending at retirement', () => {
    const risk = calculateSequenceRisk(
      makePortfolio(100000, 900000),
      makeProfile()
    )
    expect(risk.factors.withdrawalRate).toBeCloseTo(0.036, 10)
  })

  it('measures the cash buffer on the spending at retirement', () => {
    const risk = calculateSequenceRisk(
      makePortfolio(72000, 928000),
      makeProfile()
    )
    expect(risk.factors.cashBufferYears).toBeCloseTo(2, 10)
  })

  it('keeps the full spending while the mortgage outlasts retirement', () => {
    const profile = makeProfile({
      mortgage: {
        balance: 200000,
        asOfDate: AS_OF,
        monthlyPayment: 2000,
        payoffDate: '2036-06-30',
      },
    })
    const risk = calculateSequenceRisk(makePortfolio(100000, 900000), profile)
    expect(risk.factors.withdrawalRate).toBeCloseTo(0.06, 10)
  })

  it('is unchanged without a mortgage', () => {
    const risk = calculateSequenceRisk(
      makePortfolio(100000, 900000),
      makeProfile({ mortgage: undefined })
    )
    expect(risk.factors.withdrawalRate).toBeCloseTo(0.06, 10)
    expect(risk.factors.cashBufferYears).toBeCloseTo(100000 / 60000, 10)
  })

  it('keeps a zero cash buffer for zero spending', () => {
    const risk = calculateSequenceRisk(
      makePortfolio(100000, 900000),
      makeProfile({ annualExpenses: 0, mortgage: undefined })
    )
    expect(risk.factors.cashBufferYears).toBe(0)
    expect(risk.factors.withdrawalRate).toBe(0)
  })
})

describe('REQ-CF-6 alerts', () => {
  const ids = (alerts: { id: string }[]) => alerts.map(a => a.id)

  it('does not raise the withdrawal-rate alert for a rate that falls below the threshold once the mortgage is paid', () => {
    // 60,000 / 1,000,000 = 6% (alert); 36,000 / 1,000,000 = 3.6% (none).
    const alerts = generateAlerts(
      makePortfolio(100000, 900000),
      makeProfile(),
      undefined,
      AS_OF
    )
    expect(ids(alerts)).not.toContain('withdrawal-rate')
  })

  it('still raises the withdrawal-rate alert while the mortgage outlasts retirement', () => {
    const profile = makeProfile({
      mortgage: {
        balance: 200000,
        asOfDate: AS_OF,
        monthlyPayment: 2000,
        payoffDate: '2036-06-30',
      },
    })
    const alerts = generateAlerts(
      makePortfolio(100000, 900000),
      profile,
      undefined,
      AS_OF
    )
    expect(ids(alerts)).toContain('withdrawal-rate')
  })

  it('counts the cash buffer in years of the spending at retirement', () => {
    // 50,000 cash: 0.83 years of 60,000 (alert), 1.39 years of 36,000 (none).
    const alerts = generateAlerts(
      makePortfolio(50000, 950000),
      makeProfile(),
      undefined,
      AS_OF
    )
    expect(ids(alerts)).not.toContain('cash-buffer')
  })

  it('reports the cash buffer years against the retirement spending', () => {
    const alerts = generateAlerts(
      makePortfolio(30000, 970000),
      makeProfile(),
      undefined,
      AS_OF
    )
    const buffer = alerts.find(a => a.id === 'cash-buffer')
    expect(buffer?.metric).toBeCloseTo(30000 / 36000, 10)
  })

  it('is unchanged without a mortgage', () => {
    const alerts = generateAlerts(
      makePortfolio(50000, 950000),
      makeProfile({ mortgage: undefined }),
      undefined,
      AS_OF
    )
    expect(ids(alerts)).toContain('withdrawal-rate')
    expect(ids(alerts)).toContain('cash-buffer')
  })
})
