// FR-13: a BlackRock LifePath Index fund is split into its stock and bond
// parts from the fund's published glide path, so the stock share does not
// read high.
import { describe, expect, it } from 'vitest'
import { parsePortfolioCSV } from '../csv-parser'
import {
  LIFEPATH_INDEX_GLIDE,
  isLifePathIndex,
  lifePathIndexStockShare,
  targetYearOf,
} from '../target-date'

describe('FR-13 LifePath Index stock share from the published glide path', () => {
  it('reads the table at its own points', () => {
    expect(lifePathIndexStockShare(2036, '2026-12-04')).toBeCloseTo(0.71, 10)
    expect(lifePathIndexStockShare(2031, '2026-12-04')).toBeCloseTo(0.59, 10)
    expect(lifePathIndexStockShare(2026, '2026-12-04')).toBeCloseTo(0.4, 10)
  })

  it('interpolates between points: 2030 in 2026 is 4 years out, 40% + 4/5 of 19 = 55.2%', () => {
    expect(lifePathIndexStockShare(2030, '2026-12-04')).toBeCloseTo(0.552, 10)
  })

  it('2035 in 2026 is 9 years out: 59% + 4/5 of 12 = 68.6%', () => {
    expect(lifePathIndexStockShare(2035, '2026-12-04')).toBeCloseTo(0.686, 10)
  })

  it('holds 40% after the target year and 99% from 30 years out', () => {
    expect(lifePathIndexStockShare(2020, '2026-12-04')).toBeCloseTo(0.4, 10)
    expect(lifePathIndexStockShare(2070, '2026-12-04')).toBeCloseTo(0.99, 10)
  })

  it('never rises as the target year nears', () => {
    let previous = 1
    for (let year = 2070; year >= 2020; year--) {
      const share = lifePathIndexStockShare(year, '2026-01-01')
      expect(share).toBeLessThanOrEqual(previous)
      previous = share
    }
  })

  it('keeps the table sorted from far out to the target date', () => {
    const years = LIFEPATH_INDEX_GLIDE.map(point => point[0])
    expect([...years].sort((a, b) => b - a)).toEqual(years)
  })

  it('knows a LifePath Index fund by its plan and brokerage names', () => {
    expect(isLifePathIndex('BlackRock LifePath Index 2030 N')).toBe(true)
    expect(isLifePathIndex('BTC LPATH IDX 2030 N')).toBe(true)
    expect(isLifePathIndex('BlackRock LifePath Dynamic 2030')).toBe(false)
    expect(isLifePathIndex('Fidelity Freedom 2030')).toBe(false)
    expect(targetYearOf('BTC LPATH IDX 2035 N')).toBe(2035)
  })
})

describe('FR-13 import splits a LifePath Index fund into stock and bonds', () => {
  const csv = [
    'Account,Symbol,Name,Shares,Price,Value,CostBasis',
    'Company 401(k),UDHH,BlackRock LifePath Index 2030 N,1000,20,20000,18000',
    'Company 401(k),VOO,Vanguard S&P 500 ETF,10,600,6000,5000',
  ].join('\n')

  it('splits the value 55.2% stock and 44.8% bonds when the as-of date is known', () => {
    const result = parsePortfolioCSV(csv, { asOfDate: '2026-12-04' })
    const parts = result.accounts[0].holdings.filter(h => h.symbol === 'UDHH')
    expect(parts).toHaveLength(2)
    const stock = parts.find(h => h.assetClass === 'us_equity')!
    const bonds = parts.find(h => h.assetClass === 'us_bond')!
    // 20,000 x 0.552 = 11,040; the rest, 8,960, is bonds.
    expect(stock.currentValue).toBeCloseTo(11040, 2)
    expect(bonds.currentValue).toBeCloseTo(8960, 2)
    expect(stock.shares + bonds.shares).toBeCloseTo(1000, 6)
    expect(stock.costBasis + bonds.costBasis).toBeCloseTo(18000, 2)
    expect(stock.id).not.toBe(bonds.id)
    expect(
      result.warnings.some(w => w.includes('UDHH') && w.includes('55%'))
    ).toBe(true)
    expect(result.warnings.some(w => w.includes('reads high'))).toBe(false)
  })

  it('keeps the total value unchanged', () => {
    const result = parsePortfolioCSV(csv, { asOfDate: '2026-12-04' })
    const total = result.accounts[0].holdings.reduce(
      (sum, h) => sum + h.currentValue,
      0
    )
    expect(total).toBeCloseTo(26000, 2)
  })

  it('without an as-of date keeps one holding and the reads-high warning', () => {
    const result = parsePortfolioCSV(csv)
    expect(
      result.accounts[0].holdings.filter(h => h.symbol === 'UDHH')
    ).toHaveLength(1)
    expect(result.warnings.some(w => w.includes('reads high'))).toBe(true)
  })
})
