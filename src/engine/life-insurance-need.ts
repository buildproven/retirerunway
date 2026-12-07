// REQ-MCP-93: the smallest life insurance payout (today's dollars, in
// steps) that keeps the plan's chance of success at the owner's goal if one
// spouse dies at a given age. Each case runs project_retirement with the
// survivor scenario on the same portfolio, seed and paths, so the answers
// are deterministic and comparable.
import { VERDICT_THRESHOLDS } from './plan-verdict'
import { projectRetirement } from './retirement-projection'
import type { Portfolio, UserProfile } from './types'

export interface LifeCoverCase {
  readonly deceased: 'self' | 'spouse'
  /** The owner's age in the year of death. */
  readonly deathAge: number
}

export interface LifeCoverRow extends LifeCoverCase {
  /** Chance of success with no insurance. */
  readonly successWithout: number
  /** Smallest payout that reaches the target; null if even `max` does not. */
  readonly needed: number | null
  /** Chance of success with `needed` (or with `max` when needed is null). */
  readonly successWithNeeded: number
}

export interface LifeInsuranceNeedOptions {
  readonly cases?: readonly LifeCoverCase[]
  /** Chance of success to reach; defaults to goals.successRate, then the GO line. */
  readonly target?: number
  readonly seed?: number
  readonly paths?: number
  /** Payout step, today's dollars. Default 25,000. */
  readonly step?: number
  /** Largest payout tried. Default 2,000,000. */
  readonly max?: number
}

export interface LifeInsuranceNeed {
  readonly target: number
  readonly step: number
  readonly max: number
  readonly rows: readonly LifeCoverRow[]
}

/** Both spouses, dying next year, at the retirement age and at 70. */
export function defaultCoverCases(profile: UserProfile): LifeCoverCase[] {
  const ages = [
    ...new Set([profile.currentAge + 1, profile.targetRetirementAge, 70]),
  ]
    .filter(age => age > profile.currentAge)
    .sort((a, b) => a - b)
  const who: ('self' | 'spouse')[] =
    profile.spouse === undefined ? ['self'] : ['self', 'spouse']
  return who.flatMap(deceased => ages.map(deathAge => ({ deceased, deathAge })))
}

export function lifeInsuranceNeed(
  portfolio: Portfolio,
  profile: UserProfile,
  options: LifeInsuranceNeedOptions = {}
): LifeInsuranceNeed {
  const target =
    options.target ??
    profile.goals?.successRate ??
    VERDICT_THRESHOLDS.go.successRate
  const step = Math.max(1_000, options.step ?? 25_000)
  const max = Math.max(step, options.max ?? 2_000_000)
  const cases = options.cases ?? defaultCoverCases(profile)
  const projectionOptions = {
    ...(options.seed === undefined ? {} : { seed: options.seed }),
    ...(options.paths === undefined ? {} : { paths: options.paths }),
  }

  const rows = cases.map(c => {
    const successAt = (lifeInsurance: number): number =>
      projectRetirement(
        portfolio,
        {
          ...profile,
          survivor: {
            ...profile.survivor,
            deceased: c.deceased,
            deathAge: c.deathAge,
            lifeInsurance,
          },
        },
        projectionOptions
      ).monteCarlo.successRate
    const without = successAt(0)
    if (without >= target)
      return {
        ...c,
        successWithout: without,
        needed: 0,
        successWithNeeded: without,
      }
    const top = Math.floor(max / step)
    const atTop = successAt(top * step)
    if (atTop < target)
      return {
        ...c,
        successWithout: without,
        needed: null,
        successWithNeeded: atTop,
      }
    // Success rises with the payout: binary search on whole steps.
    let lo = 0
    let hi = top
    let atHi = atTop
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2)
      const rate = successAt(mid * step)
      if (rate >= target) {
        hi = mid
        atHi = rate
      } else lo = mid
    }
    return {
      ...c,
      successWithout: without,
      needed: hi * step,
      successWithNeeded: atHi,
    }
  })
  return { target, step, max, rows }
}
