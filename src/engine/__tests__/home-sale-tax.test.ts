// REQ-MCP-92: a home sale on the v2 projection. Its amounts are today's
// dollars, so the sale-year cash grows with inflation like every other
// today's-dollar input (the mortgage balance is a fixed debt and does not);
// a gain over the main-home exclusion ($500,000 married filing jointly,
// $250,000 otherwise, a fixed dollar amount the law does not index) is
// taxed as a long-term capital gain in the sale year and counts in MAGI.
import { describe, expect, it } from 'vitest'
import { HOME_SALE_EXCLUSION, homeSaleFlow } from '../portfolio-math'
import { projectRetirement, projectionWarnings } from '../retirement-projection'
import type { HomeSaleResult } from '../portfolio-math'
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
  accounts: [account('k', '401k', 900_000), account('b', 'brokerage', 30_000)],
}

const base: UserProfile = {
  currentAge: 53,
  targetRetirementAge: 60,
  annualExpenses: 90_000,
  socialSecurityAge: 67,
  socialSecurityMonthly: 4_000,
  annualContributions: 30_000,
  stateTaxRate: 0.0495,
  stateExemptsRetirementIncome: true,
  spouse: {
    currentAge: 52,
    socialSecurityAge: 67,
    socialSecurityMonthly: 2_000,
  },
  home: { estimatedValue: 950_000 },
  homeSale: {
    age: 60,
    salePrice: 950_000,
    sellingCostRate: 0.06,
    replacementHomeCost: 475_000,
  },
}

const sale: HomeSaleResult = {
  age: 60,
  year: 2033,
  salePrice: 950_000,
  sellingCosts: 57_000,
  mortgageBalancePaid: 200_000,
  replacementHomeCost: 475_000,
  netProceeds: 950_000 - 57_000 - 200_000 - 475_000,
  annualHousingCostChange: 0,
}

const yearAt = (result: ReturnType<typeof projectRetirement>, age: number) => {
  const year = result.expectedPath.years.find(y => y.age === age)
  if (year === undefined) throw new Error(`no year ${age}`)
  return year
}

describe('REQ-MCP-92 home sale: dollars and the gain exclusion', () => {
  it('REQ-MCP-92 the sale-year cash grows with inflation; the mortgage paid off does not', () => {
    const flow = homeSaleFlow(sale, undefined, 1.2, 'married_filing_jointly')
    expect(flow.proceeds).toBeCloseTo(
      (950_000 - 57_000 - 475_000) * 1.2 - 200_000,
      2
    )
    expect(
      homeSaleFlow(sale, undefined, 1, 'married_filing_jointly').proceeds
    ).toBe(sale.netProceeds)
  })

  it('REQ-MCP-92 without a cost basis the gain is assumed within the exclusion', () => {
    expect(
      homeSaleFlow(sale, undefined, 1.2, 'married_filing_jointly').taxableGain
    ).toBe(0)
  })

  it('REQ-MCP-92 the gain over the exclusion is taxable; the exclusion is not indexed', () => {
    // Gain = 893,000 x 1.2 - 300,000 = 771,600; less 500,000 = 271,600.
    const married = homeSaleFlow(sale, 300_000, 1.2, 'married_filing_jointly')
    expect(married.taxableGain).toBeCloseTo(
      (950_000 - 57_000) * 1.2 - 300_000 - 500_000,
      2
    )
    const single = homeSaleFlow(sale, 300_000, 1.2, 'single')
    expect(single.taxableGain - married.taxableGain).toBe(250_000)
    expect(HOME_SALE_EXCLUSION.married_filing_jointly).toBe(500_000)
    // A basis that keeps the gain under the exclusion leaves nothing taxable.
    expect(
      homeSaleFlow(sale, 600_000, 1.2, 'married_filing_jointly').taxableGain
    ).toBe(0)
  })

  it('REQ-MCP-92 a taxable gain raises the sale-year tax and MAGI; a small gain changes nothing', () => {
    const none = projectRetirement(portfolio, base, { paths: 1 })
    const low = projectRetirement(
      portfolio,
      { ...base, homeSale: { ...base.homeSale!, costBasis: 300_000 } },
      { paths: 1 }
    )
    const high = projectRetirement(
      portfolio,
      { ...base, homeSale: { ...base.homeSale!, costBasis: 900_000 } },
      { paths: 1 }
    )
    expect(yearAt(low, 60).taxes.federal).toBeGreaterThan(
      yearAt(none, 60).taxes.federal + 20_000
    )
    expect(yearAt(low, 60).magi).toBeGreaterThan(
      yearAt(none, 60).magi + 100_000
    )
    // Illinois taxes a capital gain even with retirement income exempt.
    expect(yearAt(low, 60).taxes.state).toBeGreaterThan(
      yearAt(none, 60).taxes.state
    )
    // Only the sale year carries the gain.
    expect(yearAt(low, 62).magi).toBeLessThan(yearAt(low, 60).magi)
    expect(JSON.stringify(high.expectedPath.years)).toBe(
      JSON.stringify(none.expectedPath.years)
    )
  })

  it('REQ-MCP-92 higher inflation brings more sale cash in nominal dollars, so the same or more in today’s dollars', () => {
    const flat = projectRetirement(
      portfolio,
      { ...base, marketAssumptions: { inflationMean: 0 } },
      { paths: 1 }
    )
    const rising = projectRetirement(
      portfolio,
      { ...base, marketAssumptions: { inflationMean: 0.03 } },
      { paths: 1 }
    )
    const jump = (r: ReturnType<typeof projectRetirement>) =>
      yearAt(r, 60).endBalances.taxable - yearAt(r, 59).endBalances.taxable
    // In today's dollars the sale adds about the same in both; before the fix
    // inflation shrank it by the price level at 60 (about 19% at 3%).
    expect(jump(rising)).toBeGreaterThan(jump(flat) * 0.95)
  })

  it('REQ-MCP-92 warns when no cost basis is saved and the sale could exceed the exclusion', () => {
    const text = projectionWarnings(portfolio, base).join('\n')
    expect(text).toMatch(/homeSale\.costBasis/)
    expect(text).toMatch(/\$500,000/)
    const withBasis = projectionWarnings(portfolio, {
      ...base,
      homeSale: { ...base.homeSale!, costBasis: 700_000 },
    }).join('\n')
    expect(withBasis).not.toMatch(/homeSale\.costBasis/)
  })
})
