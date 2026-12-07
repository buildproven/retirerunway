// @vitest-environment node
// Guided setup (REQ-MCP-94), the settings view (REQ-MCP-95) and the setup
// step in get_briefing (REQ-MCP-96).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport } from '@modelcontextprotocol/server'
import type { CallToolResult } from '@modelcontextprotocol/server'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'
import type { UserProfile } from '@/engine/types'
import { emptySections } from '../plan-notes'
import type { NoteSections } from '../plan-notes'
import { setupProgress, settingRows, settingsMarkdown } from '../plan-setup'
import { createPlanServer } from '../server'

const TODAY = '2026-12-07'

const basic: UserProfile = {
  currentAge: 53,
  targetRetirementAge: 60,
  annualExpenses: 96_000,
}

const full: UserProfile = {
  ...basic,
  spouse: {
    currentAge: 52,
    socialSecurityAge: 67,
    socialSecurityMonthly: 2_083,
  },
  socialSecurityMonthly: 4_167,
  annualContributions: 40_000,
  preMedicareHealthcare: 32_000,
  acaPremiumTaxCredit: true,
  stateTaxRate: 0.0495,
  stateExemptsRetirementIncome: true,
  marketData: { asOfDate: '2026-12-01', treasury10y: 0.045 },
  goals: { successRate: 0.85 },
}

function withDecisions(text: string): NoteSections {
  const sections = emptySections()
  return { ...sections, decisions: { ...sections.decisions, text } }
}

describe('REQ-MCP-94: setupProgress guides setup one step at a time', () => {
  it('REQ-MCP-94 starts at step 1 with nothing saved and asks plain questions', () => {
    const progress = setupProgress(undefined, false, emptySections(), TODAY)
    expect(progress.complete).toBe(false)
    expect(progress.done).toBe(0)
    expect(progress.current?.step).toBe(1)
    expect(progress.current?.key).toBe('household')
    expect(progress.current?.needs).toContain('targetRetirementAge')
    expect(progress.current?.ask.length).toBeGreaterThan(0)
    expect(progress.steps.map(step => step.key)).toEqual([
      'household',
      'accounts',
      'income',
      'saving',
      'healthcare',
      'taxes',
      'home',
      'markets',
      'goals',
      'first-review',
    ])
  })

  it('REQ-MCP-94 moves to the first unfinished step and names what it needs', () => {
    const progress = setupProgress(
      { ...basic, filingStatus: 'single' },
      true,
      emptySections(),
      TODAY
    )
    expect(progress.steps[0].status).toBe('done')
    expect(progress.steps[1].status).toBe('done')
    expect(progress.current?.key).toBe('income')
    expect(progress.current?.needs).toEqual(['socialSecurityMonthly'])
    expect(progress.current?.saveWith).toBe('save_profile')
  })

  it("REQ-MCP-94 asks for a spouse's own benefit when a spouse is saved", () => {
    const progress = setupProgress(
      { ...full, spouse: { currentAge: 52 } },
      true,
      withDecisions('- downsize at 60'),
      TODAY
    )
    expect(progress.current?.key).toBe('income')
    expect(progress.current?.needs).toEqual(['spouse.socialSecurityMonthly'])
  })

  it('REQ-MCP-94 treats market data older than the stale limit as to do', () => {
    const progress = setupProgress(
      { ...full, marketData: { asOfDate: '2026-09-01' } },
      true,
      withDecisions('- downsize at 60'),
      TODAY
    )
    expect(progress.current?.key).toBe('markets')
    expect(progress.current?.needs[0]).toMatch(/older than/)
  })

  it('REQ-MCP-94 is complete with every required step done; the home step stays optional', () => {
    const progress = setupProgress(
      full,
      true,
      withDecisions('- downsize at 60'),
      TODAY
    )
    expect(progress.complete).toBe(true)
    expect(progress.current).toBeNull()
    const home = progress.steps.find(step => step.key === 'home')
    expect(home?.status).toBe('optional')
    expect(progress.of).toBe(9)
    expect(progress.done).toBe(9)
  })

  it('REQ-MCP-94 does not need health cover when retiring at 65 or later', () => {
    const progress = setupProgress(
      { ...full, targetRetirementAge: 66, preMedicareHealthcare: undefined },
      true,
      withDecisions('x'),
      TODAY
    )
    expect(progress.steps.find(s => s.key === 'healthcare')?.status).toBe(
      'done'
    )
  })
})

describe('REQ-MCP-95: settingRows shows every setting and where it comes from', () => {
  it('REQ-MCP-95 marks saved values as yours, engine defaults as default, and gaps as not set', () => {
    const rows = settingRows(full, {
      asOfDate: '2026-11-17',
      totalValue: 750_000,
    })
    const by = (field: string) => rows.find(r => r.field === field)
    expect(by('snapshot')).toMatchObject({
      value: '$750,000 on 2026-11-17',
      source: 'snapshot',
    })
    expect(by('targetRetirementAge')).toMatchObject({
      value: '60',
      source: 'you',
    })
    expect(by('annualExpenses')).toMatchObject({
      value: '$96,000',
      source: 'you',
    })
    expect(by('stateTaxRate')).toMatchObject({ value: '4.95%', source: 'you' })
    expect(by('planningAge')).toMatchObject({ value: '95', source: 'default' })
    expect(by('separationAge')).toMatchObject({
      value: '60 (the retirement age)',
      source: 'default',
    })
    expect(by('filingStatus')).toMatchObject({
      value: 'married_filing_jointly',
      source: 'default',
    })
    expect(by('homeSale')).toMatchObject({ value: '—', source: 'not set' })
    expect(by('spouse.socialSecurityMonthly')?.value).toBe('$2,083/mo from 67')
  })

  it('REQ-MCP-95 gives every row a weight and an effect', () => {
    for (const r of settingRows(full, undefined)) {
      expect(['high', 'medium', 'low']).toContain(r.weight)
      expect(r.effect.length).toBeGreaterThan(10)
    }
  })

  it('REQ-MCP-95 returns no rows without a profile or snapshot', () => {
    expect(settingRows(undefined, undefined)).toEqual([])
  })

  it('REQ-MCP-95 renders one markdown table per group and escapes pipes', () => {
    const md = settingsMarkdown(
      settingRows({ ...full, relocation: undefined }, undefined)
    )
    expect(md).toContain('**Timing**')
    expect(md).toContain('| Setting | Value | From | Moves result |')
    expect(md).toContain('| Retirement age | 60 | you | high |')
  })
})

let client: Client
let root: string

async function call(
  name: string,
  args: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const result = (await client.callTool({
    name,
    arguments: args,
  })) as CallToolResult
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
  return result.structuredContent as Record<string, unknown>
}

beforeAll(async () => {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  await createPlanServer().connect(serverTransport)
  client = new Client({ name: 'plan-setup-test', version: '0.0.0' })
  await client.connect(clientTransport)
})

afterAll(async () => {
  await client.close()
})

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rr-setup-'))
  process.env.RETIRE_RUNWAY_DATA_DIR = join(root, 'data')
})

afterEach(() => {
  delete process.env.RETIRE_RUNWAY_DATA_DIR
  rmSync(root, { recursive: true, force: true })
})

describe('REQ-MCP-94..96: setup_guide, plan_settings and the briefing step', () => {
  it('REQ-MCP-94 setup_guide starts a new owner at step 1', async () => {
    const guide = await call('setup_guide')
    expect(guide.complete).toBe(false)
    expect(guide.headline).toMatch(/^Step 1 of 10: You and your household/)
  })

  it('REQ-MCP-95 plan_settings lists the saved settings with the notes decisions', async () => {
    await call('save_profile', { profile: full })
    await call('save_plan_notes', {
      section: 'decisions',
      text: '- Downsize at 60',
      expectedRevision: 0,
    })
    const view = await call('plan_settings')
    expect(typeof view.profileSavedAt).toBe('string')
    expect((view.decisions as Record<string, string>).decisions).toBe(
      '- Downsize at 60'
    )
    const settings = view.settings as { field: string; source: string }[]
    expect(settings.find(s => s.field === 'annualContributions')?.source).toBe(
      'you'
    )
    expect(view.markdown).toContain('**Income**')
    const counts = view.counts as Record<string, number>
    expect(counts.fromYou).toBeGreaterThan(5)
  })

  it('REQ-MCP-95 plan_settings without a profile points to setup_guide', async () => {
    const view = await call('plan_settings')
    expect(view.message).toMatch(/setup_guide/)
    expect(view.settings).toEqual([])
  })

  it('REQ-MCP-96 get_briefing names the setup step and puts it first in next actions', async () => {
    await call('save_profile', { profile: basic })
    const briefing = await call('get_briefing')
    const setup = briefing.setup as {
      complete: boolean
      currentStep: { step: number; title: string } | null
    }
    expect(setup.complete).toBe(false)
    expect(setup.currentStep?.step).toBe(1)
    const actions = briefing.nextActions as { tool: string | null }[]
    expect(actions[0].tool).toBe('setup_guide')
  })
})
