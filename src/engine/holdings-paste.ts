/**
 * Holdings pasted as Markdown tables (FR-13): the text Claude's Personal
 * Finance gives from Plaid, one "## <account> ••1234 — $balance" heading per
 * account and a table with Ticker, Fund, Shares, Price, Value and Cost
 * columns under it. It becomes a generic positions CSV, so the CSV parser's
 * account typing and asset-class rules apply to it unchanged.
 */

export interface HoldingsPasteResult {
  csv: string
  warnings: string[]
}

const HEADER = 'Account,Symbol,Name,Shares,Price,Value,CostBasis'

/** True when the text has an account heading and a holdings table. */
export function isHoldingsMarkdown(text: string): boolean {
  return (
    /^\s{0,3}#{2,3}\s+\S/m.test(text) &&
    /^\s*\|.*\b(ticker|symbol)\b.*\|/im.test(text)
  )
}

interface Columns {
  symbol?: number
  name?: number
  shares?: number
  price?: number
  value: number
  cost?: number
}

function cells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map(cell => cell.trim())
}

function columnsOf(header: string[]): Columns | undefined {
  const find = (re: RegExp): number | undefined => {
    const index = header.findIndex(cell => re.test(cell.toLowerCase()))
    return index === -1 ? undefined : index
  }
  const value = find(/^(market |current )?value$/)
  const symbol = find(/^(ticker|symbol)$/)
  if (value === undefined || symbol === undefined) return undefined
  return {
    symbol,
    value,
    name: find(/^(fund|name|description|holding|security)$/),
    shares: find(/^(shares|quantity|qty|units)$/),
    price: find(/^(last )?price$/),
    cost: find(/^cost( basis)?$/),
  }
}

/** A dollar or share figure: commas, $, + and the Unicode minus are read. */
function amount(cell: string | undefined): number | undefined {
  if (cell === undefined) return undefined
  const cleaned = cell
    .replace(/\*/g, '')
    .replace(/[−–]/g, '-')
    .replace(/[$,+\s]/g, '')
  if (cleaned === '' || /^[-—]+$/.test(cleaned)) return undefined
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : undefined
}

const NO_TICKER = /^[-–—]*$/
const CASH_NAME = /\b(cash|not itemized|uninvested|available balance)\b/i

/** The account name from a heading, without the masked number or balance. */
function accountName(heading: string): string {
  const beforeBalance = heading.split(/\s[—–-]\s*\$/)[0]
  return beforeBalance
    .replace(/\s*(••|\.{2,}|x{2,})\s*\d+/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function balanceOf(heading: string): number | undefined {
  const match = /\s[—–-]\s*\$([\d,]+(?:\.\d+)?)/.exec(heading)
  return match ? amount(match[1]) : undefined
}

/** A stable symbol for a fund with no ticker: initials, then its year. */
function symbolFromName(name: string): string {
  const words = name.split(/[\s\-–]+/).filter(Boolean)
  const initials = words
    .filter(w => /^[A-Za-z]/.test(w))
    .map(w => w[0].toUpperCase())
    .join('')
  const year = /\b(20\d\d)\b/.exec(name)?.[1] ?? ''
  return (initials + year).slice(0, 12) || 'FUND'
}

function csvField(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

function money(n: number): string {
  return `$${Math.round(n).toLocaleString('en-US')}`
}

export function holdingsMarkdownToCsv(text: string): HoldingsPasteResult {
  const rows: string[] = [HEADER]
  const warnings: string[] = [
    'Read as a pasted holdings summary (Markdown tables), not a CSV',
  ]
  let account: string | undefined
  let balance: number | undefined
  let listed = 0
  let columns: Columns | undefined

  const closeAccount = () => {
    if (account === undefined || balance === undefined) return
    const gap = balance - listed
    if (listed > 0 && gap >= 1) {
      rows.push(
        [account, 'CASH', 'Not itemized', '', '', gap.toFixed(2), '']
          .map(csvField)
          .join(',')
      )
      warnings.push(
        `${account}: its balance (${money(balance)}) is ${money(gap)} above the listed holdings, so ${money(gap)} was added as cash`
      )
    } else if (listed > 0 && gap <= -1) {
      warnings.push(
        `${account}: the listed holdings are ${money(-gap)} above its balance (${money(balance)}); prices may be from different days`
      )
    }
  }

  for (const line of text.split(/\r?\n/)) {
    const heading = /^\s{0,3}#{2,3}\s+(.+?)\s*$/.exec(line)
    if (heading) {
      closeAccount()
      account = accountName(heading[1])
      balance = balanceOf(heading[1])
      listed = 0
      columns = undefined
      continue
    }
    if (!/^\s*\|/.test(line)) {
      columns = undefined
      continue
    }
    const row = cells(line)
    if (columns === undefined) {
      columns = columnsOf(row)
      continue
    }
    if (row.every(cell => /^:?-{3,}:?$/.test(cell))) continue
    if (account === undefined) continue
    if (row.some(cell => /^\*\*.*\*\*$/.test(cell))) continue

    const ticker = (columns.symbol === undefined ? '' : row[columns.symbol])
      .replace(/\*/g, '')
      .trim()
    const name = (columns.name === undefined ? '' : row[columns.name])
      .replace(/\s*\((cash|cash-like|likely cash)\)/gi, '')
      .trim()
    const value = amount(row[columns.value])
    if (value === undefined) continue
    const shares = amount(
      columns.shares === undefined ? undefined : row[columns.shares]
    )
    const price = amount(
      columns.price === undefined ? undefined : row[columns.price]
    )
    const cost = amount(
      columns.cost === undefined ? undefined : row[columns.cost]
    )
    listed += value

    const noTicker = NO_TICKER.test(ticker)
    const isCash =
      ticker.toUpperCase() === 'CASH' ||
      (noTicker && shares === undefined && CASH_NAME.test(name))
    const symbol = isCash
      ? 'CASH'
      : noTicker
        ? symbolFromName(name)
        : ticker.toUpperCase()
    rows.push(
      [
        account,
        symbol,
        name || symbol,
        shares === undefined ? '' : String(shares),
        price === undefined ? '' : String(price),
        value.toFixed(2),
        cost === undefined ? '' : cost.toFixed(2),
      ]
        .map(csvField)
        .join(',')
    )
  }
  closeAccount()

  return { csv: rows.join('\n'), warnings }
}
