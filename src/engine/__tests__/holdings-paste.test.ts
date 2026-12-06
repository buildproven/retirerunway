// FR-13: a holdings summary pasted as Markdown tables (the text Claude's
// Personal Finance gives from Plaid) imports like a CSV.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parsePortfolioCSV } from '../csv-parser'
import { holdingsMarkdownToCsv, isHoldingsMarkdown } from '../holdings-paste'

const text = readFileSync(
  resolve(
    __dirname,
    '..',
    '..',
    '..',
    'skills',
    'retire-runway',
    'fixtures',
    'csv',
    'holdings-summary.md'
  ),
  'utf8'
)

function parsed() {
  return parsePortfolioCSV(text, { asOfDate: '2026-12-04' })
}

function account(name: string) {
  const found = parsed().accounts.find(a => a.name.startsWith(name))
  if (!found) throw new Error(`no account ${name}`)
  return found
}

function total(holdings: { currentValue: number }[], cash = 0): number {
  return holdings.reduce((sum, h) => sum + h.currentValue, cash)
}

describe('FR-13 holdings summary pasted as Markdown tables', () => {
  it('knows the pasted summary from a CSV', () => {
    expect(isHoldingsMarkdown(text)).toBe(true)
    expect(isHoldingsMarkdown('Account,Symbol,Value\nX,VOO,1')).toBe(false)
  })

  it('reads every account with holdings and skips the summary table and the empty account', () => {
    const names = parsed().accounts.map(a => a.name)
    expect(names).toEqual([
      'Fidelity BrokerageLink',
      'Fidelity NQDC – Example Co',
      'Vanguard Traditional IRA',
      'Fidelity Joint WROS-TOD (taxable)',
    ])
  })

  it('drops the masked account numbers from the names', () => {
    for (const a of parsed().accounts) expect(a.name).not.toMatch(/••|\d{4}$/)
  })

  it('types each account from its name', () => {
    expect(account('Fidelity BrokerageLink').accountType).toBe('401k')
    expect(account('Fidelity NQDC').accountType).toBe('nqdc')
    expect(account('Vanguard Traditional IRA').accountType).toBe(
      'traditional_ira'
    )
    expect(account('Fidelity Joint').accountType).toBe('brokerage')
  })

  it('matches each account balance in its heading', () => {
    const bl = account('Fidelity BrokerageLink')
    expect(total(bl.holdings, bl.cashBalance)).toBeCloseTo(120000, 2)
    const nq = account('Fidelity NQDC')
    expect(total(nq.holdings, nq.cashBalance)).toBeCloseTo(30000, 2)
    const ira = account('Vanguard Traditional IRA')
    // Rows add to 10,000; the heading says 10,050, so 50 is added as cash.
    expect(total(ira.holdings, ira.cashBalance)).toBeCloseTo(10050, 2)
    const joint = account('Fidelity Joint')
    expect(total(joint.holdings, joint.cashBalance)).toBeCloseTo(5000, 2)
  })

  it('counts the not-itemized line and the CASH line as cash, not stock', () => {
    const cashOf = (name: string) => {
      const a = account(name)
      return (
        a.cashBalance +
        a.holdings
          .filter(
            h => h.assetClass === 'cash' || h.assetClass === 'money_market'
          )
          .reduce((s, h) => s + h.currentValue, 0)
      )
    }
    expect(cashOf('Fidelity BrokerageLink')).toBeCloseTo(40000, 2)
    expect(cashOf('Fidelity Joint')).toBeCloseTo(200, 2)
  })

  it('names the balance gap it filled', () => {
    expect(
      parsed().warnings.some(
        w => w.includes('Vanguard Traditional IRA') && w.includes('$50')
      )
    ).toBe(true)
  })

  it('reads signs, commas and the unicode minus, and keeps cost basis', () => {
    const vxus = account('Fidelity BrokerageLink').holdings.find(
      h => h.symbol === 'VXUS'
    )!
    expect(vxus.shares).toBe(250)
    expect(vxus.currentValue).toBeCloseTo(20000, 2)
    expect(vxus.costBasis).toBeCloseTo(21000, 2)
    expect(vxus.assetClass).toBe('intl_equity')
  })

  it('gives a fund with no ticker a symbol from its name, and splits a LifePath Index fund', () => {
    const nq = account('Fidelity NQDC')
    const lifePath = nq.holdings.filter(h => h.name.includes('LifePath'))
    expect(lifePath).toHaveLength(2)
    expect(lifePath[0].symbol).not.toBe('UNKNOWN')
    expect(lifePath[0].symbol).toBe(lifePath[1].symbol)
    const stable = nq.holdings.find(h => h.name.includes('Stable Value'))!
    expect(stable.assetClass).toBe('money_market')
  })

  it('gives the same CSV for the same text', () => {
    expect(holdingsMarkdownToCsv(text).csv).toBe(
      holdingsMarkdownToCsv(text).csv
    )
  })
})
