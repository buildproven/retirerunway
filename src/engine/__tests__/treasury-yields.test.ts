// REQ-MCP-91: Treasury's own yield curves are the primary source for the
// 10-year Treasury, the TIPS real yields and a yield for each ladder rung.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { chooseInstrument } from '../safe-ladder'
import {
  TreasuryFeedError,
  parseTreasuryNominalYieldXml,
  parseTreasuryRealYieldXml,
  tipsRealYieldFor,
} from '../treasury-yields'

const fixtures = resolve(
  __dirname,
  '..',
  '..',
  '..',
  'skills',
  'retire-runway',
  'fixtures',
  'treasury'
)
const realXml = readFileSync(resolve(fixtures, 'real_yield.xml'), 'utf8')
const nominalXml = readFileSync(resolve(fixtures, 'yield.xml'), 'utf8')

describe('REQ-MCP-91 Treasury yield curves', () => {
  it('REQ-MCP-91 reads the newest real yield curve, in decimals, whatever the record order', () => {
    const curve = parseTreasuryRealYieldXml(realXml)
    expect(curve.date).toBe('2026-12-04')
    expect(curve.points).toEqual([
      { years: 5, yield: 0.0273068 },
      { years: 7, yield: 0.0280797 },
      { years: 10, yield: 0.0290335 },
      { years: 20, yield: 0.0312815 },
      { years: 30, yield: 0.032559 },
    ])
  })

  it('REQ-MCP-91 reads the newest 10-year Treasury yield', () => {
    expect(parseTreasuryNominalYieldXml(nominalXml)).toEqual({
      date: '2026-12-04',
      treasury10y: 0.0501,
    })
  })

  it('REQ-MCP-91 refuses a feed with no records or no 10-year value', () => {
    expect(() => parseTreasuryRealYieldXml('<QR_TIPS_R-EBB/>')).toThrow(
      TreasuryFeedError
    )
    expect(() =>
      parseTreasuryNominalYieldXml(
        '<G_NEW_DATE><BID_CURVE_DATE>04-DEC-26</BID_CURVE_DATE></G_NEW_DATE>'
      )
    ).toThrow(TreasuryFeedError)
  })

  it('REQ-MCP-91 a rung gets the real yield for its own maturity, interpolated on the curve', () => {
    const data = {
      asOfDate: '2026-12-04',
      tipsReal10y: 0.029,
      tipsRealCurve: parseTreasuryRealYieldXml(realXml).points,
    }
    expect(tipsRealYieldFor(data, 7)).toBeCloseTo(0.0280797, 7)
    // 8 years: a third of the way from 7 to 10.
    expect(tipsRealYieldFor(data, 8)).toBeCloseTo(
      0.0280797 + (0.0290335 - 0.0280797) / 3,
      7
    )
    // Shorter than 5 or longer than 30: the nearest point.
    expect(tipsRealYieldFor(data, 2)).toBeCloseTo(0.0273068, 7)
    expect(tipsRealYieldFor(data, 40)).toBeCloseTo(0.032559, 7)
  })

  it('REQ-MCP-91 without a curve the 10-year real yield is used, as before', () => {
    expect(tipsRealYieldFor({ tipsReal10y: 0.029 }, 7)).toBe(0.029)
    expect(tipsRealYieldFor({}, 7)).toBeUndefined()
  })

  it('REQ-MCP-91 the ladder chooses and prices a 7-year rung at the 7-year real yield', () => {
    const choice = chooseInstrument(
      {
        asOfDate: '2026-12-04',
        treasury10y: 0.0501,
        tipsReal10y: 0.0290335,
        tipsRealCurve: parseTreasuryRealYieldXml(realXml).points,
      },
      7
    )
    expect(choice?.instrument).toBe('tips')
    expect(choice?.realYield).toBeCloseTo(0.0280797, 7)
  })
})
