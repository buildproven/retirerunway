// The trial budget for plan reviews in tests (BUI-2515, REQ-MCP-69). Reads
// every test file in src/engine/__tests__ and src/mcp/__tests__ and fails when
// a review in one runs above the budget, so a new slow test cannot come back
// unnoticed.
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  REVIEW_TOOLS,
  REVIEW_TRIAL_BUDGET,
  reviewTrialProblems,
} from '../review-trial-budget'

const TEST_DIRS = ['src/engine/__tests__', 'src/mcp/__tests__']

describe('REQ-MCP-69: a review in a test runs within the trial budget', () => {
  const files = TEST_DIRS.flatMap(dir =>
    readdirSync(resolve(dir))
      .filter(name => name.endsWith('.test.ts'))
      .map(name => join(dir, name))
  )

  it('REQ-MCP-69 finds the test files it checks', () => {
    expect(files.length).toBeGreaterThan(50)
    expect(files).toContain('src/engine/__tests__/debt-and-annuity.test.ts')
    expect(files).toContain('src/mcp/__tests__/plan-verdict-tool.test.ts')
  })

  it('REQ-MCP-69 runs no review in a test above the trial budget', () => {
    const problems = files.flatMap(file =>
      reviewTrialProblems(readFileSync(resolve(file), 'utf8'), file)
    )
    expect(problems).toEqual([])
  })

  describe('the check itself', () => {
    const problems = (source: string) =>
      reviewTrialProblems(source, 'sample.test.ts')

    it('REQ-MCP-69 keeps the budget at 100 paths and covers both review tools', () => {
      // 155 projections at 100 paths: under 5 s on an unloaded Mac.
      expect(REVIEW_TRIAL_BUDGET).toBe(100)
      expect([...REVIEW_TOOLS].sort()).toEqual(['plan_verdict', 'review_plan'])
      for (const tool of REVIEW_TOOLS)
        expect(problems(`await call('${tool}', {})`)).toEqual([
          `sample.test.ts:1: the ${tool} tool takes no path count and runs at 1,000 paths; mock '@/engine/config' with MONTE_CARLO_DEFAULTS.NUM_PATHS of at most 100`,
        ])
      expect(problems(`reviewPlan(p, q, d, { paths: 101 })`)).toEqual([
        'sample.test.ts:1: reviewPlan runs 101 paths, over the budget of 100',
      ])
    })

    it('REQ-MCP-69 flags a review above the budget, with or without a const', () => {
      expect(
        problems(`reviewPlan(p, q, d, { seed: 42, paths: 200 })`)
      ).toHaveLength(1)
      expect(
        problems(
          `const run = { seed: 42, paths: 1_000 }\nreviewPlan(p, q, d, run)`
        )
      ).toHaveLength(1)
      expect(
        problems(
          `const run = { seed: 42, paths: 50 }\nreviewPlan(p, q, d, { ...run, paths: 300 })`
        )
      ).toHaveLength(1)
      expect(
        problems(`const paths = 400\nreviewPlan(p, q, d, { seed: 42, paths })`)
      ).toHaveLength(1)
    })

    it('REQ-MCP-69 flags a review with no options or no paths', () => {
      expect(problems(`reviewPlan(p, q, d)`)).toHaveLength(1)
      expect(problems(`reviewPlan(p, q, d, { seed: 42 })`)).toHaveLength(1)
      expect(
        problems(`const run = { seed: 42 }\nreviewPlan(p, q, d, run)`)
      ).toHaveLength(1)
    })

    it('REQ-MCP-69 flags an unseeded review and an unseeded review tool call', () => {
      expect(problems(`reviewPlan(p, q, d, { paths: 50 })`)).toHaveLength(1)
      expect(
        problems(`const run = { paths: 50 }\nreviewPlan(p, q, d, { ...run })`)
      ).toHaveLength(1)
      const mock =
        `vi.mock('@/engine/config', async importOriginal => ({ ...(await importOriginal()), ` +
        `MONTE_CARLO_DEFAULTS: { NUM_PATHS: 100 } }))\n`
      expect(problems(mock + `await call('plan_verdict', {})`)).toHaveLength(1)
      expect(
        problems(mock + `await call('plan_verdict', { seed: 42 })`)
      ).toEqual([])
    })

    it('REQ-MCP-69 flags options it cannot read, and the worst of two declarations', () => {
      expect(problems(`reviewPlan(p, q, d, options())`)).toHaveLength(1)
      expect(problems(`reviewPlan(p, q, d, { paths: pick() })`)).toHaveLength(1)
      expect(
        problems(
          `describe('a', () => { const run = { paths: 50 } })\ndescribe('b', () => { const run = { paths: 500 } })\nreviewPlan(p, q, d, run)`
        )
      ).toHaveLength(1)
    })

    it('REQ-MCP-69 accepts a review at or under the budget', () => {
      expect(
        problems(
          `reviewPlan(p, q, d, { seed: 42, paths: ${REVIEW_TRIAL_BUDGET} })`
        )
      ).toEqual([])
      expect(
        problems(
          `const run = { seed: 42, paths: 50 }\nreviewPlan(p, q, d, run)`
        )
      ).toEqual([])
      expect(
        problems(
          `const base = { paths: 1 }\nreviewPlan(p, q, d, { ...base, seed: 7 })`
        )
      ).toEqual([])
    })

    it('REQ-MCP-69 flags a review tool call unless the config is mocked within budget', () => {
      const call = `await client.callTool({ name: 'review_plan', arguments: {} })\nawait call('plan_verdict', {})`
      expect(problems(call)).toHaveLength(2)
      expect(
        problems(`client.callTool({ name: 'review_plan', arguments: {} })`)
      ).toHaveLength(1)
      expect(problems(`await call('plan_verdict', {})`)).toHaveLength(1)
      const mock = (paths: number) =>
        `vi.mock('@/engine/config', async importOriginal => ({ ...(await importOriginal()), MONTE_CARLO_DEFAULTS: { NUM_PATHS: ${paths} } }))\n`
      expect(
        problems(mock(1000) + `await call('plan_verdict', {})`)
      ).toHaveLength(1)
      expect(
        problems(mock(100) + `await call('plan_verdict', { seed: 42 })`)
      ).toEqual([])
      expect(problems(`const names = ['review_plan', 'plan_verdict']`)).toEqual(
        []
      )
    })
  })
})
