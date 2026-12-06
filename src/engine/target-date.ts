/**
 * Target-date funds (FR-13). A BlackRock LifePath Index fund holds stocks and
 * bonds in a mix set by its glide path, so counting it all as stock reads the
 * stock share high. The import splits it into a stock part and a bond part
 * from the fund's published target allocation.
 *
 * Source: BlackRock Funds III Form 497K prospectus supplement for the
 * LifePath Index 2030-2070 Funds (SEC filing 0001193125-26-212315, 2026),
 * revised glide path effective on or about 1 June 2026: equity including
 * REITs by years until retirement. Linear between the table's points; 40%
 * at and after the target year (the funds hold their landing mix).
 */

/** [years until the target year, equity share], far out to the target date. */
export const LIFEPATH_INDEX_GLIDE: ReadonlyArray<readonly [number, number]> = [
  [45, 0.99],
  [40, 0.99],
  [35, 0.99],
  [30, 0.99],
  [25, 0.96],
  [20, 0.9],
  [15, 0.81],
  [10, 0.71],
  [5, 0.59],
  [0, 0.4],
]

export const LIFEPATH_INDEX_SOURCE =
  'BlackRock LifePath Index prospectus supplement (Form 497K, 2026), glide path effective about 1 June 2026'

/** True for a BlackRock LifePath Index fund with a target year in its name. */
export function isLifePathIndex(name: string): boolean {
  const lower = name.toLowerCase()
  return (
    /\b(lifepath|lpath)\b/.test(lower) &&
    /\b(index|idx)\b/.test(lower) &&
    targetYearOf(name) !== undefined
  )
}

/** The target year named in a fund's name (2000-2099), or undefined. */
export function targetYearOf(name: string): number | undefined {
  const match = /\b(20\d\d)\b/.exec(name)
  return match ? Number(match[1]) : undefined
}

/**
 * The fund's stock share on asOfDate: years until the target year (the
 * target year less the as-of year), read from the glide path table.
 */
export function lifePathIndexStockShare(
  targetYear: number,
  asOfDate: string
): number {
  const years = targetYear - Number(asOfDate.slice(0, 4))
  const first = LIFEPATH_INDEX_GLIDE[0]
  const last = LIFEPATH_INDEX_GLIDE[LIFEPATH_INDEX_GLIDE.length - 1]
  if (years >= first[0]) return first[1]
  if (years <= last[0]) return last[1]
  for (let i = 0; i < LIFEPATH_INDEX_GLIDE.length - 1; i++) {
    const [farYears, farShare] = LIFEPATH_INDEX_GLIDE[i]
    const [nearYears, nearShare] = LIFEPATH_INDEX_GLIDE[i + 1]
    if (years <= farYears && years >= nearYears) {
      const t = (years - nearYears) / (farYears - nearYears)
      return nearShare + t * (farShare - nearShare)
    }
  }
  return last[1]
}
