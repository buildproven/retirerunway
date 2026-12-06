// ---------------------------------------------------------------------------
// RetireRunway – Places to move to (REQ-MCP-89)
//
// State income tax rules for retirees and state-average property tax and home
// values, each with its source and date, and the scenario a move builds:
// a homeSale at the move age (sell here, buy at the new price, property tax
// change) plus a relocation (the new state's income tax from then).
// State averages hide wide county differences; towns come from Lifescape.
// Deterministic. No AI.
// ---------------------------------------------------------------------------

import type { ScenarioInput } from './scenario-comparison'
import type { Relocation, UserProfile } from './types'

export interface LocationData {
  readonly id: string
  readonly name: string
  readonly kind: 'us_state' | 'country'
  /** False while the place is research only and cannot be modelled yet. */
  readonly modelled: boolean
  readonly stateTaxRate: number
  readonly exemptsRetirementIncome: boolean
  /** Household (married filing jointly) state standard deduction, today's dollars. */
  readonly standardDeductionJoint: number
  readonly retirementExclusions: readonly { age: number; perPerson: number }[]
  /** Average effective property tax on owner-occupied homes. */
  readonly propertyTaxRate: number
  readonly medianHomeValue: number
  /** Oldest as-of date among the figures; refresh when past 12 months. */
  readonly asOf: string
  readonly sources: readonly string[]
  readonly notes: readonly string[]
}

/** Months after which a location's figures should be re-checked. */
export const LOCATION_STALE_MONTHS = 12

const PROPERTY_SOURCE =
  'WalletHub/taxpayers.net from Census ACS: effective property tax rate and median home value (2026 edition)'

export const LOCATIONS: Readonly<Record<string, LocationData>> = {
  IL: {
    id: 'IL',
    name: 'Illinois',
    kind: 'us_state',
    modelled: true,
    stateTaxRate: 0.0495,
    exemptsRetirementIncome: true,
    standardDeductionJoint: 0,
    retirementExclusions: [],
    propertyTaxRate: 0.0179,
    medianHomeValue: 273_186,
    asOf: '2025-11-01',
    sources: [
      'Illinois exempts Social Security, pensions, 401(k) and IRA income; 4.95% flat on other income (IL-1040 Line 5; countrytaxcalc.com 2026, Kiplinger)',
      'NAHB from 2024 ACS: Illinois $17.93 per $1,000 of home value (eyeonhousing.org, Nov 2025)',
    ],
    notes: [
      'Property tax is the cost here, not income tax: county bills vary widely, and some suburbs run well above the state average.',
    ],
  },
  NC: {
    id: 'NC',
    name: 'North Carolina',
    kind: 'us_state',
    modelled: true,
    stateTaxRate: 0.0399,
    exemptsRetirementIncome: false,
    standardDeductionJoint: 25_500,
    retirementExclusions: [],
    propertyTaxRate: 0.0066,
    medianHomeValue: 288_900,
    asOf: '2026-02-17',
    sources: [
      'NC taxes 401(k), IRA and pensions at a flat 3.99% for 2026; Social Security exempt; $25,500 joint standard deduction (clearmoneyguide.com Oct 2026; myplaniq.com Nov 2026)',
      PROPERTY_SOURCE,
    ],
    notes: [
      'No general retirement exclusion; NC rate cuts are scheduled, so re-check yearly.',
    ],
  },
  SC: {
    id: 'SC',
    name: 'South Carolina',
    kind: 'us_state',
    modelled: true,
    stateTaxRate: 0.06,
    exemptsRetirementIncome: false,
    standardDeductionJoint: 0,
    retirementExclusions: [
      { age: 0, perPerson: 3_000 },
      { age: 65, perPerson: 15_000 },
    ],
    propertyTaxRate: 0.0048,
    medianHomeValue: 259_000,
    asOf: '2026-02-17',
    sources: [
      'SC: Social Security exempt; retirement deduction $3,000 under 65 and $10,000 at 65+, with the age-65 deduction up to $15,000 combined per person; 6% top rate (clearmoneyguide.com Oct 2026; myannuitystore.com Nov 2026)',
      PROPERTY_SOURCE,
    ],
    notes: [
      'Sources disagree on the 2026 top rate (6% vs 5.21%): 6% is used to stay cautious. SC starts from federal AGI, so the federal standard deduction is not repeated here.',
    ],
  },
  TN: {
    id: 'TN',
    name: 'Tennessee',
    kind: 'us_state',
    modelled: true,
    stateTaxRate: 0,
    exemptsRetirementIncome: true,
    standardDeductionJoint: 0,
    retirementExclusions: [],
    propertyTaxRate: 0.005,
    medianHomeValue: 286_700,
    asOf: '2026-02-17',
    sources: [
      'Tennessee has no individual income tax (Tax Foundation 2026 State Income Tax Rates, via incomelaboratory.com)',
      PROPERTY_SOURCE,
    ],
    notes: [
      'Sales tax is among the highest in the US; Shelby County suburbs run near 0.9-1.0% property tax, well above the state average.',
    ],
  },
  GA: {
    id: 'GA',
    name: 'Georgia',
    kind: 'us_state',
    modelled: true,
    stateTaxRate: 0.0499,
    exemptsRetirementIncome: false,
    standardDeductionJoint: 30_000,
    retirementExclusions: [
      { age: 62, perPerson: 35_000 },
      { age: 65, perPerson: 65_000 },
    ],
    propertyTaxRate: 0.0077,
    medianHomeValue: 303_300,
    asOf: '2026-02-17',
    sources: [
      'GA: 4.99% for 2026; retirement income exclusion $35,000 per person at 62-64 and $65,000 at 65+; Social Security exempt; $30,000 joint standard deduction (myplaniq.com Nov 2026; clearmoneyguide.com Oct 2026)',
      PROPERTY_SOURCE,
    ],
    notes: [
      'The exclusion is per person on each person’s own retirement income; the model applies it to the household total.',
    ],
  },
  FL: {
    id: 'FL',
    name: 'Florida',
    kind: 'us_state',
    modelled: true,
    stateTaxRate: 0,
    exemptsRetirementIncome: true,
    standardDeductionJoint: 0,
    retirementExclusions: [],
    propertyTaxRate: 0.0076,
    medianHomeValue: 359_000,
    asOf: '2026-02-17',
    sources: [
      'Florida has no individual income tax (Tax Foundation 2026)',
      PROPERTY_SOURCE,
    ],
    notes: [
      'Homeowners insurance is far above the national average and rising; it is not in the housing cost change, so add it before deciding.',
    ],
  },
  AU: {
    id: 'AU',
    name: 'Australia',
    kind: 'country',
    modelled: false,
    stateTaxRate: 0,
    exemptsRetirementIncome: false,
    standardDeductionJoint: 0,
    retirementExclusions: [],
    propertyTaxRate: 0,
    medianHomeValue: 0,
    asOf: '2026-11-28',
    sources: [],
    notes: [
      'Research only: needs the US-Australia tax treaty treatment of 401(k)/IRA withdrawals and Social Security, Australian tax rates, Medicare eligibility (an Australian citizen, and a spouse on a partner visa), visa cost, home prices by city and currency risk. A cross-border CPA check comes before any decision.',
    ],
  },
  PT: {
    id: 'PT',
    name: 'Portugal',
    kind: 'country',
    modelled: false,
    stateTaxRate: 0,
    exemptsRetirementIncome: false,
    standardDeductionJoint: 0,
    retirementExclusions: [],
    propertyTaxRate: 0,
    medianHomeValue: 0,
    asOf: '2026-11-28',
    sources: [],
    notes: [
      'Research only: needs the US-Portugal treaty, Portuguese tax on foreign pensions after the NHR regime ended, residence visa rules, private health cover (US Medicare does not pay abroad), home prices and currency risk. A cross-border CPA check comes before any decision.',
    ],
  },
}

/** The relocation (state income tax rules) a move to this place applies from age. */
export function relocationFor(location: LocationData, age: number): Relocation {
  return {
    age,
    place: location.name,
    stateTaxRate: location.stateTaxRate,
    stateExemptsRetirementIncome: location.exemptsRetirementIncome,
    ...(location.standardDeductionJoint > 0
      ? { standardDeduction: location.standardDeductionJoint }
      : {}),
    ...(location.retirementExclusions.length > 0
      ? {
          retirementExclusions: location.retirementExclusions.map(e => ({
            ...e,
          })),
        }
      : {}),
  }
}

export interface MoveOptions {
  readonly age: number
  /** Price of the next home; defaults to the place's median home value. */
  readonly homePrice?: number
  /** Property tax paid now, today's dollars a year. */
  readonly currentPropertyTax: number
}

/**
 * The scenario for moving: sell the current home at age (its saved value,
 * 6% selling costs), buy at homePrice, property tax changes from the current
 * bill to homePrice x the place's rate, and the place's income tax applies.
 */
export function moveScenario(
  location: LocationData,
  options: MoveOptions
): ScenarioInput {
  const homePrice = options.homePrice ?? location.medianHomeValue
  const newPropertyTax = homePrice * location.propertyTaxRate
  return {
    name: `Move to ${location.name}`.slice(0, 40),
    changes: {
      homeSale: {
        age: options.age,
        replacementHomeCost: homePrice,
        annualHousingCostChange: Math.round(
          newPropertyTax - options.currentPropertyTax
        ),
      },
      relocation: relocationFor(location, options.age),
    } as Partial<UserProfile>,
  }
}

/**
 * Whether a place's figures dated asOf are over LOCATION_STALE_MONTHS old on
 * asOfDate: true once asOfDate is past asOf plus that many months.
 */
export function locationFiguresStale(asOf: string, asOfDate: string): boolean {
  const limit = new Date(`${asOf}T00:00:00Z`)
  limit.setUTCMonth(limit.getUTCMonth() + LOCATION_STALE_MONTHS)
  return new Date(`${asOfDate}T00:00:00Z`).getTime() > limit.getTime()
}

/** Whole months between two ISO dates. */
export function monthsBetween(from: string, to: string): number {
  const a = new Date(`${from}T00:00:00Z`)
  const b = new Date(`${to}T00:00:00Z`)
  return (
    (b.getUTCFullYear() - a.getUTCFullYear()) * 12 +
    (b.getUTCMonth() - a.getUTCMonth())
  )
}
