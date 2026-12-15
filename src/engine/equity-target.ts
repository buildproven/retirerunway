// ---------------------------------------------------------------------------
// RetireRunway – One stock-share setting (REQ-MCP-104)
//
// The owner sets one number: planRules.targetEquityShare, the share of the
// WHOLE portfolio in stocks. When a safe ladder (TIPS or CDs) is saved, the
// projection holds the ladder apart and invests only the rest, so it needs
// the share of that rest. This module does that conversion in one place, so
// plan_check, project_retirement, compare_retirement_scenarios and every
// other tool that runs the projection agree on the same overall share. The
// "share outside the ladder" is internal: no tool asks for it or shows it.
// Deterministic. No AI.
// ---------------------------------------------------------------------------

import type { GlidePoint, UserProfile } from './types'

/**
 * The share of the money outside the ladder that gives `wholeShare` of the
 * whole portfolio in stocks. Capped at 1: a ladder bigger than the bond
 * share cannot be made up by holding more than 100% stocks in the rest.
 */
export function restShareFor(
  wholeShare: number,
  wholeValue: number,
  restValue: number
): number {
  if (restValue <= 0 || wholeValue <= 0) return 0
  if (restValue >= wholeValue) return wholeShare
  return Math.min(1, (wholeShare * wholeValue) / restValue)
}

/** The whole-portfolio share that `restShare` of the money outside the ladder is. */
export function wholeShareFor(
  restShare: number,
  wholeValue: number,
  restValue: number
): number {
  if (wholeValue <= 0) return 0
  if (restValue >= wholeValue) return restShare
  return (restShare * Math.max(0, restValue)) / wholeValue
}

/**
 * The stock share by age the projections use. planRules.targetEquityShare,
 * when saved, is the one setting and wins: a flat path at the share of the
 * rest that equals it overall. Otherwise the saved glidePath (already a share
 * of the rest), or undefined for the snapshot's own share.
 */
export function projectionGlidePath(
  profile: UserProfile,
  wholeValue: number,
  restValue: number
): readonly GlidePoint[] | undefined {
  const target = profile.planRules?.targetEquityShare
  if (target === undefined || !Number.isFinite(target)) return profile.glidePath
  return [
    {
      age: profile.currentAge,
      equityShare: restShareFor(target, wholeValue, restValue),
    },
  ]
}

/** The profile with the one-setting rule cleared, for tests of other shares. */
export function withoutStockTarget(profile: UserProfile): UserProfile {
  return { ...profile, planRules: undefined, glidePath: undefined }
}
