// Moving to another state as a lever (REQ-MCP-89). Invented household only.
import { describe, expect, it } from 'vitest'
import { userProfileSchema } from '../../mcp/schemas'
import {
  LOCATIONS,
  locationFiguresStale,
  monthsBetween,
  moveScenario,
  relocationFor,
} from '../locations'
import { projectRetirement } from '../retirement-projection'
import { applyScenario } from '../scenario-comparison'
import type { Account, Portfolio, UserProfile } from '../types'

function account(
  id: string,
  accountType: Account['accountType'],
  value: number
): Account {
  return {
    id,
    name: id,
    institution: 'Broker',
    accountType,
    cashBalance: value,
    cds: [],
    holdings: [],
  }
}

const portfolio: Portfolio = {
  id: 'p',
  name: 'Test',
  asOfDate: '2026-11-28',
  accounts: [account('k', '401k', 1_500_000)],
}

// Illinois retirees: retirement income exempt, so only the move changes state tax.
const profile: UserProfile = {
  currentAge: 59,
  targetRetirementAge: 60,
  separationAge: 60,
  annualExpenses: 90_000,
  socialSecurityAge: 67,
  socialSecurityMonthly: 3_000,
  stateTaxRate: 0.0495,
  stateExemptsRetirementIncome: true,
  spouse: { currentAge: 59 },
  home: { estimatedValue: 900_000 },
  propertyTaxAnnual: 15_000,
}

const run = { paths: 1 }
const yearAt = (r: ReturnType<typeof projectRetirement>, age: number) =>
  r.expectedPath.years.find(y => y.age === age)!

describe('REQ-MCP-89: moving to another state', () => {
  it('REQ-MCP-89 applies the new state income tax only from the move age', () => {
    const nc = projectRetirement(
      portfolio,
      { ...profile, relocation: relocationFor(LOCATIONS.NC!, 62) },
      run
    )
    const stay = projectRetirement(portfolio, profile, run)
    // Illinois exempts the 401(k) withdrawals: no state tax before the move.
    expect(yearAt(stay, 61).taxes.state).toBe(0)
    expect(yearAt(nc, 61).taxes.state).toBe(0)
    // North Carolina taxes them at 3.99% after its $25,500 joint deduction.
    const y = yearAt(nc, 63)
    expect(y.taxes.state).toBeGreaterThan(0)
    expect(yearAt(stay, 63).taxes.state).toBe(0)
  })

  it('REQ-MCP-89 Tennessee charges no state income tax and Georgia excludes $35,000 a person from 62', () => {
    const tn = projectRetirement(
      portfolio,
      { ...profile, relocation: relocationFor(LOCATIONS.TN!, 60) },
      run
    )
    expect(tn.expectedPath.years.every(y => y.taxes.state === 0)).toBe(true)
    // Georgia: two people at 62-64 exclude $70,000 plus the $30,000 deduction,
    // so withdrawals of about $100,000 or less are untaxed then.
    const ga = projectRetirement(
      portfolio,
      { ...profile, relocation: relocationFor(LOCATIONS.GA!, 60) },
      run
    )
    const nc = projectRetirement(
      portfolio,
      { ...profile, relocation: relocationFor(LOCATIONS.NC!, 60) },
      run
    )
    expect(yearAt(ga, 63).taxes.state).toBeLessThan(yearAt(nc, 63).taxes.state)
  })

  it('REQ-MCP-89 builds the move as a home sale at the new price with the property tax change', () => {
    const scenario = moveScenario(LOCATIONS.TN!, {
      age: 60,
      homePrice: 450_000,
      currentPropertyTax: 15_000,
    })
    // 450,000 x 0.50% = 2,250 a year, against 15,000 now.
    expect(scenario.changes.homeSale).toEqual({
      age: 60,
      replacementHomeCost: 450_000,
      annualHousingCostChange: -12_750,
    })
    expect(scenario.changes.relocation).toMatchObject({
      age: 60,
      place: 'Tennessee',
      stateTaxRate: 0,
      stateExemptsRetirementIncome: true,
    })
    const moved = applyScenario(profile, scenario)
    expect(userProfileSchema.safeParse(moved).success).toBe(true)
    // Selling a $900,000 home to buy at $450,000 and cutting $12,750 a year
    // leaves more money at the end than staying.
    const stay = projectRetirement(portfolio, profile, run)
    const move = projectRetirement(portfolio, moved, run)
    const last = (r: ReturnType<typeof projectRetirement>) =>
      r.expectedPath.years[r.expectedPath.years.length - 1]!.endBalances.total
    expect(last(move)).toBeGreaterThan(last(stay))
  })

  it('REQ-MCP-89 keeps countries research only and dates every modelled place', () => {
    expect(LOCATIONS.AU?.modelled).toBe(false)
    expect(LOCATIONS.PT?.modelled).toBe(false)
    for (const place of Object.values(LOCATIONS).filter(p => p.modelled)) {
      expect(place.sources.length).toBeGreaterThan(0)
      expect(place.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(place.propertyTaxRate).toBeGreaterThan(0)
      expect(place.medianHomeValue).toBeGreaterThan(0)
    }
    expect(monthsBetween('2025-11-01', '2026-11-28')).toBe(12)
  })

  it('REQ-MCP-89 calls figures stale once they are over 12 months old', () => {
    expect(locationFiguresStale('2025-11-01', '2026-10-31')).toBe(false)
    expect(locationFiguresStale('2025-11-01', '2026-11-01')).toBe(false)
    // 12 months and one day, and 12 months and 29 days: both over 12 months.
    expect(locationFiguresStale('2025-11-01', '2026-11-02')).toBe(true)
    expect(locationFiguresStale('2025-11-01', '2026-11-30')).toBe(true)
    expect(locationFiguresStale('2025-11-30', '2026-11-30')).toBe(false)
    expect(locationFiguresStale('2025-11-30', '2026-12-01')).toBe(true)
  })
})
