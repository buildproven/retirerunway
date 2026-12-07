// Guided setup and the settings view (REQ-MCP-94..96).
//
// setupSteps walks a new owner through the inputs in the order that moves the
// result most, one step at a time, and says which tool saves each answer.
// settingRows lists every setting that steers the projections with its value,
// where the value comes from (the owner, the engine default, the snapshot) and
// what it does, so the owner can see why the result is what it is.
// Deterministic: reads only the saved profile, the snapshot dates and the
// notes, and `today` passed in. Computes no financial figure.
import { POLICY_DEFAULTS } from '../engine/plan-policy'
import {
  MARKET_DATA_STALE_DAYS,
  marketDataAgeDays,
} from '../engine/market-assumptions'
import type { UserProfile } from '../engine/types'
import type { NoteSections } from './plan-notes'

export type StepStatus = 'done' | 'todo' | 'optional'

export interface SetupStep {
  readonly step: number
  readonly key: string
  readonly title: string
  readonly status: StepStatus
  /** Settings this step still needs before it counts as done. */
  readonly needs: readonly string[]
  /** Settings worth asking about once; the step is done without them. */
  readonly stillOpen: readonly string[]
  /** What to ask the owner, in plain words, one question at a time. */
  readonly ask: readonly string[]
  /** The tool that saves the answers. */
  readonly saveWith: string
}

export interface SetupProgress {
  readonly complete: boolean
  /** Steps done out of the steps that must be done (optional ones excluded). */
  readonly done: number
  readonly of: number
  /** The first step still to do, or null when setup is complete. */
  readonly current: SetupStep | null
  readonly steps: readonly SetupStep[]
}

interface StepFacts {
  readonly profile: UserProfile | undefined
  readonly hasSnapshot: boolean
  readonly sections: NoteSections
  readonly today: string
}

interface StepDef {
  readonly key: string
  readonly title: string
  readonly saveWith: string
  readonly ask: readonly string[]
  /** True when the step can be skipped (a renter has no home step). */
  readonly optional?: boolean
  readonly needs: (facts: StepFacts) => string[]
  readonly stillOpen: (facts: StepFacts) => string[]
}

const unset = (value: unknown): boolean => value === undefined

/** The steps, in the order that moves the result most. */
const STEP_DEFS: readonly StepDef[] = [
  {
    key: 'household',
    title: 'You and your household',
    saveWith: 'save_profile',
    ask: [
      'How old are you, and at what age do you want to stop full-time work?',
      'Is there a spouse or partner? How old are they? (If not, say single.)',
      'What do you spend a year today, including any mortgage payment?',
    ],
    needs: ({ profile }) => {
      if (profile === undefined) {
        return ['currentAge', 'targetRetirementAge', 'annualExpenses']
      }
      const single =
        profile.filingStatus === 'single' ||
        profile.filingStatus === 'head_of_household'
      return unset(profile.spouse) && !single ? ['spouse or filingStatus'] : []
    },
    stillOpen: ({ profile }) =>
      profile === undefined || !unset(profile.planningAge)
        ? []
        : ['planningAge (default 95)'],
  },
  {
    key: 'accounts',
    title: 'Your accounts',
    saveWith: 'import_positions',
    ask: [
      "Export a positions CSV from your broker's website (Fidelity, Schwab or Vanguard) and attach it; or paste the balances from Empower or another aggregator (import_balances).",
    ],
    needs: ({ hasSnapshot }) => (hasSnapshot ? [] : ['snapshot']),
    stillOpen: () => [],
  },
  {
    key: 'income',
    title: 'Social Security and other income',
    saveWith: 'save_profile',
    ask: [
      'What monthly Social Security benefit does ssa.gov show for you, and at what age will you claim?',
      'Same for your spouse: their own benefit and claiming age.',
      'Any pension, rental, side-business or one-off money (an inheritance, a foreign pension)?',
    ],
    needs: ({ profile }) => {
      const needs: string[] = []
      if (profile === undefined || unset(profile.socialSecurityMonthly)) {
        needs.push('socialSecurityMonthly')
      }
      if (
        profile?.spouse !== undefined &&
        unset(profile.spouse.socialSecurityMonthly)
      ) {
        needs.push('spouse.socialSecurityMonthly')
      }
      return needs
    },
    stillOpen: ({ profile }) =>
      profile === undefined
        ? []
        : [
            ...(unset(profile.socialSecurityAge)
              ? [
                  `socialSecurityAge (default ${POLICY_DEFAULTS.socialSecurityAge})`,
                ]
              : []),
            ...(unset(profile.pensionMonthly) &&
            unset(profile.otherIncomeMonthly) &&
            unset(profile.lumpSums)
              ? ['pensionMonthly, otherIncomeMonthly or lumpSums']
              : []),
          ],
  },
  {
    key: 'saving',
    title: 'Saving until you stop work',
    saveWith: 'save_profile',
    ask: [
      'How much goes into savings each year until you stop, employer match included?',
      'At what age do you leave your employer? (At 55 or later the Rule of 55 opens the 401(k) without the 10% penalty.)',
      'Is there deferred compensation (NQDC)? When and over how many years does it pay out?',
    ],
    needs: ({ profile }) =>
      profile !== undefined &&
      profile.currentAge < profile.targetRetirementAge &&
      unset(profile.annualContributions)
        ? ['annualContributions']
        : profile === undefined
          ? ['annualContributions']
          : [],
    stillOpen: ({ profile }) =>
      profile === undefined
        ? []
        : [
            ...(unset(profile.separationAge)
              ? ['separationAge (default: the retirement age)']
              : []),
            ...(unset(profile.nqdcPayout) ? ['nqdcPayout (if any)'] : []),
          ],
  },
  {
    key: 'healthcare',
    title: 'Health cover before Medicare',
    saveWith: 'save_profile',
    ask: [
      'What would Marketplace (ACA) cover cost the household a year before 65? A real quote from healthcare.gov for your ages and ZIP is best.',
      'Will you buy Marketplace cover and claim the premium tax credit?',
    ],
    needs: ({ profile }) =>
      profile === undefined
        ? ['preMedicareHealthcare']
        : profile.targetRetirementAge < 65 &&
            unset(profile.preMedicareHealthcare)
          ? ['preMedicareHealthcare']
          : [],
    stillOpen: ({ profile }) =>
      profile === undefined ||
      profile.targetRetirementAge >= 65 ||
      !unset(profile.acaPremiumTaxCredit)
        ? []
        : ['acaPremiumTaxCredit'],
  },
  {
    key: 'taxes',
    title: 'Taxes',
    saveWith: 'save_profile',
    ask: [
      'Which state will you live in, and what is its income tax rate? Does it exempt retirement income (Illinois does)?',
    ],
    needs: ({ profile }) =>
      profile === undefined || unset(profile.stateTaxRate)
        ? ['stateTaxRate']
        : [],
    stillOpen: ({ profile }) =>
      profile === undefined
        ? []
        : [
            ...(unset(profile.stateExemptsRetirementIncome)
              ? ['stateExemptsRetirementIncome']
              : []),
            ...(unset(profile.withdrawalTaxRate)
              ? ['withdrawalTaxRate (portfolio_analysis only)']
              : []),
          ],
  },
  {
    key: 'home',
    title: 'Your home',
    saveWith: 'save_profile',
    optional: true,
    ask: [
      'Do you own your home? Its rough value, and the mortgage balance, rate, payment and payoff date?',
      'Would you consider selling or downsizing, and at what age?',
    ],
    needs: () => [],
    stillOpen: ({ profile }) =>
      profile === undefined
        ? ['home', 'mortgage']
        : [
            ...(unset(profile.home) ? ['home'] : []),
            ...(unset(profile.mortgage) ? ['mortgage'] : []),
            ...(unset(profile.homeSale)
              ? ['homeSale (a downsize to test)']
              : []),
          ],
  },
  {
    key: 'markets',
    title: "Today's markets",
    saveWith: 'refresh_treasury_yields',
    ask: [
      "Nothing to ask: refresh Treasury and TIPS yields from Treasury's own feed (refresh_treasury_yields), then save today's CD yields and the firms' 10-year stock forecasts with save_market_data.",
    ],
    needs: ({ profile, today }) => {
      const data = profile?.marketData
      if (data === undefined) return ['marketData']
      return marketDataAgeDays(data, today) > MARKET_DATA_STALE_DAYS
        ? [`marketData (older than ${MARKET_DATA_STALE_DAYS} days)`]
        : []
    },
    stillOpen: () => [],
  },
  {
    key: 'goals',
    title: 'Goals and working rules',
    saveWith: 'propose_plan_rules',
    ask: [
      'What chance of success do you want before you would retire, and what is the latest age you would work to?',
      'Should the app keep its working rules (stock share, cash buffer, CD or TIPS ladder) up to date itself, or ask you before each change?',
    ],
    needs: ({ profile }) =>
      profile === undefined ||
      (unset(profile.goals) && unset(profile.planRules))
        ? ['goals or planRules']
        : [],
    stillOpen: ({ profile }) =>
      profile === undefined
        ? []
        : [
            ...(unset(profile.planRules) ? ['planRules'] : []),
            ...(unset(profile.withdrawalOrder)
              ? ['withdrawalOrder (default taxableFirst)']
              : []),
          ],
  },
  {
    key: 'first-review',
    title: 'First review and decisions',
    saveWith: 'review_plan',
    ask: [
      'Run review_plan with today as asOfDate, walk the owner through the headline and top levers, and save each decision they make in the decisions notes section.',
    ],
    needs: ({ sections }) =>
      sections.decisions.text.trim() === '' ? ['decisions notes'] : [],
    stillOpen: () => [],
  },
]

/** Guided setup progress from the saved data (REQ-MCP-94). */
export function setupProgress(
  profile: UserProfile | undefined,
  hasSnapshot: boolean,
  sections: NoteSections,
  today: string
): SetupProgress {
  const facts: StepFacts = { profile, hasSnapshot, sections, today }
  const steps: SetupStep[] = STEP_DEFS.map((def, index) => {
    const needs = def.needs(facts)
    const stillOpen = def.stillOpen(facts)
    const status: StepStatus =
      needs.length > 0
        ? 'todo'
        : def.optional === true && stillOpen.length > 0
          ? 'optional'
          : 'done'
    return {
      step: index + 1,
      key: def.key,
      title: def.title,
      status,
      needs,
      stillOpen,
      ask: def.ask,
      saveWith: def.saveWith,
    }
  })
  const required = steps.filter(step => step.status !== 'optional')
  const done = required.filter(step => step.status === 'done').length
  const current = steps.find(step => step.status === 'todo') ?? null
  return {
    complete: current === null,
    done,
    of: required.length,
    current,
    steps,
  }
}

// ---------------------------------------------------------------- settings

export type SettingSource = 'you' | 'default' | 'not set' | 'snapshot'

/** How far a setting can move the success rate, as a rough guide. */
export type SettingWeight = 'high' | 'medium' | 'low'

export interface SettingRow {
  readonly group: string
  readonly setting: string
  /** The profile field, for update_profile. */
  readonly field: string
  readonly value: string
  readonly source: SettingSource
  readonly weight: SettingWeight
  /** What the setting does to the result. */
  readonly effect: string
}

const money = (value: number): string =>
  `$${Math.round(value).toLocaleString('en-US')}`
const pct = (value: number): string =>
  `${(Math.round(value * 10_000) / 100).toLocaleString('en-US')}%`
const yesNo = (value: boolean): string => (value ? 'yes' : 'no')

interface RowSpec {
  readonly group: string
  readonly setting: string
  readonly field: string
  readonly weight: SettingWeight
  readonly effect: string
  /** The value the owner saved, formatted, or undefined when unset. */
  readonly saved: string | undefined
  /** The engine's default when unset; omitted when unset means "none". */
  readonly fallback?: string
}

function row(spec: RowSpec): SettingRow {
  const source: SettingSource =
    spec.saved !== undefined
      ? 'you'
      : spec.fallback !== undefined
        ? 'default'
        : 'not set'
  return {
    group: spec.group,
    setting: spec.setting,
    field: spec.field,
    value: spec.saved ?? spec.fallback ?? '—',
    source,
    weight: spec.weight,
    effect: spec.effect,
  }
}

const fmt = <T>(
  value: T | undefined,
  format: (value: T) => string
): string | undefined => (value === undefined ? undefined : format(value))

/**
 * Every setting that steers the projections, with its value and where it
 * comes from (REQ-MCP-95). An empty list when no profile is saved.
 */
export function settingRows(
  profile: UserProfile | undefined,
  snapshot: { asOfDate: string; totalValue: number } | undefined
): SettingRow[] {
  const rows: SettingRow[] = []
  if (snapshot !== undefined) {
    rows.push({
      group: 'Money',
      setting: 'Investments',
      field: 'snapshot',
      value: `${money(snapshot.totalValue)} on ${snapshot.asOfDate}`,
      source: 'snapshot',
      weight: 'high',
      effect:
        'The starting balance and stock share of every projection; re-import after trades.',
    })
  }
  if (profile === undefined) return rows
  const p = profile
  const specs: RowSpec[] = [
    // Timing
    {
      group: 'Timing',
      setting: 'Your age',
      field: 'currentAge',
      weight: 'low',
      effect: 'Where the projection starts.',
      saved: String(p.currentAge),
    },
    {
      group: 'Timing',
      setting: 'Retirement age',
      field: 'targetRetirementAge',
      weight: 'high',
      effect:
        'When pay and saving stop and withdrawals start. Each year earlier means one more year of withdrawals and one less of saving.',
      saved: String(p.targetRetirementAge),
    },
    {
      group: 'Timing',
      setting: 'Age leaving the employer',
      field: 'separationAge',
      weight: 'medium',
      effect:
        'At 55 or later the Rule of 55 lets that 401(k) pay out without the 10% penalty; it also starts an NQDC payout tied to leaving.',
      saved: fmt(p.separationAge, String),
      fallback: `${p.targetRetirementAge} (the retirement age)`,
    },
    {
      group: 'Timing',
      setting: 'Plan to age',
      field: 'planningAge',
      weight: 'medium',
      effect:
        'How long the money must last. Success means not running out before this age.',
      saved: fmt(p.planningAge, String),
      fallback: '95',
    },
    {
      group: 'Household',
      setting: 'Spouse',
      field: 'spouse',
      weight: 'medium',
      effect:
        "Adds the spouse's Social Security and sets married filing jointly and healthcare for two.",
      saved: fmt(p.spouse, s => `age ${s.currentAge}`),
    },
    {
      group: 'Household',
      setting: 'Filing status',
      field: 'filingStatus',
      weight: 'low',
      effect: 'Sets the federal tax brackets and the IRMAA thresholds.',
      saved: p.filingStatus,
      fallback: p.spouse !== undefined ? 'married_filing_jointly' : 'single',
    },
    // Spending
    {
      group: 'Spending',
      setting: 'Spending a year',
      field: 'annualExpenses',
      weight: 'high',
      effect:
        "Today's dollars, including the mortgage payment while it is paid. The single biggest driver of the result.",
      saved: money(p.annualExpenses),
    },
    {
      group: 'Spending',
      setting: 'Spending by age',
      field: 'spendingPhases',
      weight: 'high',
      effect:
        'Replaces the yearly spending from each age (for example lower after 75).',
      saved:
        p.spendingPhases === undefined || p.spendingPhases.length === 0
          ? undefined
          : p.spendingPhases
              .map(
                phase => `${money(phase.annualExpenses)} from ${phase.startAge}`
              )
              .join('; '),
      fallback: 'flat',
    },
    {
      group: 'Spending',
      setting: 'Health cover before 65',
      field: 'preMedicareHealthcare',
      weight: 'high',
      effect:
        'Added on top of spending each year from retirement to 65 (half while only one spouse is under 65).',
      saved: fmt(p.preMedicareHealthcare, v => `${money(v)} a year`),
    },
    {
      group: 'Spending',
      setting: 'ACA premium tax credit',
      field: 'acaPremiumTaxCredit',
      weight: 'medium',
      effect:
        'Cuts the health cost before 65 when income stays under 400% of the poverty line; 401(k) withdrawals raise income.',
      saved: fmt(p.acaPremiumTaxCredit, yesNo),
      fallback: 'no',
    },
    {
      group: 'Spending',
      setting: 'Health cost growth above inflation',
      field: 'healthcareRealGrowth',
      weight: 'low',
      effect: 'How much faster than prices health cover before 65 rises.',
      saved: fmt(p.healthcareRealGrowth, pct),
      fallback: '0%',
    },
    {
      group: 'Spending',
      setting: 'Long-term care',
      field: 'longTermCare',
      weight: 'medium',
      effect: 'A care cost on top of spending for a set number of years.',
      saved: fmt(
        p.longTermCare,
        c =>
          `${money(c.annualCost)} a year for ${c.years} years from ${c.startAge}`
      ),
    },
    {
      group: 'Spending',
      setting: 'Card and short-term debt',
      field: 'consumerDebt',
      weight: 'low',
      effect: 'Debt to clear; review_plan weighs it against free cash.',
      saved: fmt(p.consumerDebt, money),
    },
    // Income
    {
      group: 'Income',
      setting: 'Social Security (you)',
      field: 'socialSecurityMonthly',
      weight: 'high',
      effect:
        'Lifetime income from the claiming age; cuts what the portfolio must pay.',
      saved: fmt(p.socialSecurityMonthly, v => `${money(v)}/mo`),
    },
    {
      group: 'Income',
      setting: 'Claiming age (you)',
      field: 'socialSecurityAge',
      weight: 'medium',
      effect: 'Later claiming pays more each month but starts later.',
      saved: fmt(p.socialSecurityAge, String),
      fallback: String(POLICY_DEFAULTS.socialSecurityAge),
    },
    {
      group: 'Income',
      setting: 'Social Security (spouse)',
      field: 'spouse.socialSecurityMonthly',
      weight: 'high',
      effect: "The spouse's own benefit from their claiming age.",
      saved:
        p.spouse?.socialSecurityMonthly === undefined
          ? undefined
          : `${money(p.spouse.socialSecurityMonthly)}/mo from ${p.spouse.socialSecurityAge ?? POLICY_DEFAULTS.socialSecurityAge}`,
    },
    {
      group: 'Income',
      setting: 'Social Security grows with inflation',
      field: 'socialSecurityCola',
      weight: 'medium',
      effect:
        'Keeps benefits in step with prices (SSA estimates are in today’s dollars).',
      saved: fmt(p.socialSecurityCola, yesNo),
      fallback: 'yes',
    },
    {
      group: 'Income',
      setting: 'Social Security cut',
      field: 'socialSecurityCut',
      weight: 'medium',
      effect: 'Tests a benefit cut such as the trust fund shortfall.',
      saved: fmt(p.socialSecurityCut, () => 'tested'),
    },
    {
      group: 'Income',
      setting: 'Pension',
      field: 'pensionMonthly',
      weight: 'medium',
      effect: 'Lifetime income from retirement.',
      saved: fmt(p.pensionMonthly, v => `${money(v)}/mo`),
    },
    {
      group: 'Income',
      setting: 'Other income',
      field: 'otherIncomeMonthly',
      weight: 'high',
      effect: 'Side income between its start and end ages.',
      saved: fmt(
        p.otherIncomeMonthly,
        v =>
          `${money(v)}/mo from ${p.otherIncomeStartAge ?? p.targetRetirementAge}${p.otherIncomeEndAge === undefined ? '' : ` to ${p.otherIncomeEndAge}`}`
      ),
    },
    {
      group: 'Income',
      setting: 'One-off money',
      field: 'lumpSums',
      weight: 'medium',
      effect:
        'After-tax money that arrives at an age (an inheritance, a foreign pension).',
      saved:
        p.lumpSums === undefined || p.lumpSums.length === 0
          ? undefined
          : p.lumpSums
              .map(sum => `${sum.name}: ${money(sum.amount)} at ${sum.age}`)
              .join('; '),
    },
    // Saving
    {
      group: 'Saving',
      setting: 'Saved each year until retirement',
      field: 'annualContributions',
      weight: 'high',
      effect:
        'Added to the portfolio every working year, employer match included.',
      saved: fmt(p.annualContributions, money),
    },
    {
      group: 'Saving',
      setting: 'NQDC payout',
      field: 'nqdcPayout',
      weight: 'medium',
      effect: 'When deferred pay arrives and is taxed.',
      saved: fmt(p.nqdcPayout, n => `from ${n.startAge} over ${n.years} years`),
    },
    // Home
    {
      group: 'Home',
      setting: 'Home value',
      field: 'home',
      weight: 'low',
      effect: 'Counts in net worth only; it is spent only through a home sale.',
      saved: fmt(p.home, h => money(h.estimatedValue)),
    },
    {
      group: 'Home',
      setting: 'Mortgage',
      field: 'mortgage',
      weight: 'medium',
      effect:
        'The payment sits inside spending and drops out at the payoff date or a home sale.',
      saved: fmt(
        p.mortgage,
        m =>
          `${money(m.balance)}${m.monthlyPayment === undefined ? '' : `, ${money(m.monthlyPayment)}/mo`}${m.payoffDate === undefined ? '' : `, paid off ${m.payoffDate}`}`
      ),
    },
    {
      group: 'Home',
      setting: 'Home sale or downsize',
      field: 'homeSale',
      weight: 'high',
      effect:
        'Frees home equity at that age and changes housing costs after it.',
      saved: fmt(
        p.homeSale,
        s =>
          `at ${s.age}${s.salePrice === undefined ? '' : `, sell ${money(s.salePrice)}`}${s.replacementHomeCost === undefined ? '' : `, buy ${money(s.replacementHomeCost)}`}`
      ),
    },
    {
      group: 'Home',
      setting: 'Move',
      field: 'relocation',
      weight: 'medium',
      effect: 'A move at an age with its own state tax and cost of living.',
      saved: fmt(p.relocation, r => `${r.place} at ${r.age}`),
    },
    {
      group: 'Home',
      setting: 'Reverse mortgage',
      field: 'reverseMortgage',
      weight: 'medium',
      effect: 'Draws on the home without selling it.',
      saved: fmt(p.reverseMortgage, r => `opened at ${r.openAge}`),
    },
    // Taxes
    {
      group: 'Taxes',
      setting: 'State tax rate',
      field: 'stateTaxRate',
      weight: 'medium',
      effect: 'Flat state tax on taxable income.',
      saved: fmt(p.stateTaxRate, pct),
    },
    {
      group: 'Taxes',
      setting: 'State exempts retirement income',
      field: 'stateExemptsRetirementIncome',
      weight: 'medium',
      effect:
        'When yes, 401(k)/IRA withdrawals, pensions and Social Security pay no state tax (Illinois).',
      saved: fmt(p.stateExemptsRetirementIncome, yesNo),
      fallback: 'no',
    },
    {
      group: 'Taxes',
      setting: 'Flat tax on withdrawals',
      field: 'withdrawalTaxRate',
      weight: 'low',
      effect:
        'Used by portfolio_analysis only; project_retirement uses the brackets.',
      saved: fmt(p.withdrawalTaxRate, pct),
    },
    // Investing
    {
      group: 'Investing',
      setting: 'Market assumptions',
      field: 'marketAssumptions',
      weight: 'high',
      effect:
        'The expected stock, bond and inflation rates for the first years; forecast means lower valuation-based returns.',
      saved: fmt(p.marketAssumptions, m => m.preset ?? 'custom'),
      fallback: 'long-run averages',
    },
    {
      group: 'Investing',
      setting: 'Market data',
      field: 'marketData',
      weight: 'medium',
      effect:
        "Today's Treasury, TIPS and CD yields and the firms' forecasts the rules are tested on.",
      saved: fmt(p.marketData, d => `as of ${d.asOfDate}`),
    },
    {
      group: 'Investing',
      setting: 'Stock share by age',
      field: 'glidePath',
      weight: 'medium',
      effect:
        'The stock share each year; without it the snapshot share is held.',
      saved:
        p.glidePath === undefined || p.glidePath.length === 0
          ? undefined
          : p.glidePath
              .map(point => `${pct(point.equityShare)} at ${point.age}`)
              .join('; '),
      fallback: 'the snapshot share every year',
    },
    {
      group: 'Investing',
      setting: 'Withdrawal order',
      field: 'withdrawalOrder',
      weight: 'medium',
      effect:
        'Which accounts pay spending first; changes tax and the ACA credit.',
      saved: p.withdrawalOrder,
      fallback: 'taxableFirst',
    },
    {
      group: 'Investing',
      setting: 'Safe ladder (TIPS or CDs)',
      field: 'safeLadder',
      weight: 'medium',
      effect: 'Locks bridge-year spending in bonds that mature each year.',
      saved: fmt(p.safeLadder, () => 'set'),
    },
    {
      group: 'Investing',
      setting: 'Income annuity',
      field: 'incomeAnnuity',
      weight: 'medium',
      effect: 'Buys lifetime income with part of the portfolio.',
      saved: fmt(
        p.incomeAnnuity,
        a => `${money(a.premium)} at ${a.purchaseAge}`
      ),
    },
    // Goals and rules
    {
      group: 'Goals and rules',
      setting: 'Target chance of success',
      field: 'goals.successRate',
      weight: 'low',
      effect:
        'The bar a retirement age must clear in review_plan and earliest_retirement.',
      saved: fmt(p.goals?.successRate, pct),
      fallback: 'the GO line',
    },
    {
      group: 'Goals and rules',
      setting: 'Latest age to consider',
      field: 'goals.latestAge',
      weight: 'low',
      effect: 'The oldest retirement age the search tries.',
      saved: fmt(p.goals?.latestAge, String),
    },
    {
      group: 'Goals and rules',
      setting: 'Rules kept up to date by the app',
      field: 'goals.autoApplyRules',
      weight: 'low',
      effect:
        'When yes, the app saves its proposed rules itself and tells you what changed.',
      saved: fmt(p.goals?.autoApplyRules, yesNo),
      fallback: 'no (ask first)',
    },
    {
      group: 'Goals and rules',
      setting: 'Target stock share',
      field: 'planRules.targetEquityShare',
      weight: 'medium',
      effect:
        'What plan_check rebalances to; it does not change the projection.',
      saved: fmt(p.planRules?.targetEquityShare, pct),
    },
    {
      group: 'Goals and rules',
      setting: 'Cash buffer',
      field: 'planRules.minCashBufferYears',
      weight: 'low',
      effect: 'Years of spending plan_check keeps out of stocks.',
      saved: fmt(p.planRules?.minCashBufferYears, v => `${v} years`),
    },
    {
      group: 'What-ifs saved on the plan',
      setting: 'Survivor test',
      field: 'survivor',
      weight: 'high',
      effect: 'One spouse dies at an age; the survivor files single.',
      saved: fmt(p.survivor, s => `${s.deceased} dies at ${s.deathAge}`),
    },
    {
      group: 'What-ifs saved on the plan',
      setting: 'Job loss or pay gap',
      field: 'incomeGap',
      weight: 'high',
      effect: 'Months without pay before retirement.',
      saved: fmt(p.incomeGap, g => `${g.months} months from ${g.startAge}`),
    },
    {
      group: 'What-ifs saved on the plan',
      setting: 'Job change',
      field: 'jobChange',
      weight: 'medium',
      effect: 'A new employer at an age, and what happens to the old 401(k).',
      saved: fmt(p.jobChange, j => `at ${j.age}, old plan: ${j.oldPlan}`),
    },
  ]
  return [...rows, ...specs.map(row)]
}

/** The rows as one markdown table per group, for a client to show as-is. */
export function settingsMarkdown(rows: readonly SettingRow[]): string {
  const groups: string[] = []
  for (const r of rows) if (!groups.includes(r.group)) groups.push(r.group)
  const cell = (text: string): string => text.replace(/\|/g, '\\|')
  return groups
    .map(group => {
      const lines = rows
        .filter(r => r.group === group)
        .map(
          r =>
            `| ${cell(r.setting)} | ${cell(r.value)} | ${r.source} | ${r.weight} |`
        )
      return [
        `**${group}**`,
        '',
        '| Setting | Value | From | Moves result |',
        '|---|---|---|---|',
        ...lines,
      ].join('\n')
    })
    .join('\n\n')
}
