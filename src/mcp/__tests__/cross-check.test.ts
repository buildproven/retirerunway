// REQ-MCP-88: cross_check asks other models for leads and never computes.
import { describe, expect, it } from 'vitest'
import {
  CROSS_CHECK_MODELS,
  crossCheck,
  crossCheckInput,
  type Generate,
} from '../cross-check'

function fake(
  answers: Record<string, string | Error>,
  calls: { model: string; prompt: string }[] = []
): Generate {
  return async ({ model, prompt }) => {
    calls.push({ model, prompt })
    const answer = answers[model]
    if (answer instanceof Error) throw answer
    return {
      text: answer ?? `answer from ${model}`,
      sources:
        model === CROSS_CHECK_MODELS.search
          ? [{ url: 'https://example.org/vcmm', title: 'VCMM' }]
          : [],
    }
  }
}

describe('REQ-MCP-88 cross_check', () => {
  it('asks the search and second models, then the reviewer with both answers', async () => {
    const calls: { model: string; prompt: string }[] = []
    const result = await crossCheck(
      {
        question: 'What are the latest 10-year US stock forecasts?',
        context: 'Retire at 60, TIPS ladder 60-66',
        asOfDate: '2026-11-28',
      },
      fake(
        {
          [CROSS_CHECK_MODELS.search]: 'Vanguard 4.8-6.8% (Sep 30 2026)',
          [CROSS_CHECK_MODELS.second]: 'J.P. Morgan 7.5% (2027 LTCMA)',
        },
        calls
      )
    )
    expect(result.answers.map(a => a.role)).toEqual([
      'search',
      'second',
      'reviewer',
    ])
    expect(result.answers.every(a => a.ok)).toBe(true)
    expect(result.answers[0]?.sources).toEqual([
      { url: 'https://example.org/vcmm', title: 'VCMM' },
    ])
    const reviewerCall = calls.find(
      c => c.model === CROSS_CHECK_MODELS.reviewer
    )
    expect(reviewerCall?.prompt).toContain('Vanguard 4.8-6.8% (Sep 30 2026)')
    expect(reviewerCall?.prompt).toContain('J.P. Morgan 7.5% (2027 LTCMA)')
    expect(reviewerCall?.prompt).toContain('https://example.org/vcmm')
    expect(reviewerCall?.prompt).toContain('Retire at 60, TIPS ladder 60-66')
    expect(result.rule).toMatch(/^These are leads, not data/)
  })

  it('keeps going when one model fails and skips the reviewer when both fail', async () => {
    const one = await crossCheck(
      { question: 'Latest TIPS yields today?', asOfDate: '2026-11-28' },
      fake({ [CROSS_CHECK_MODELS.second]: new Error('gateway 503') })
    )
    expect(one.answers[1]).toMatchObject({
      ok: false,
      text: 'not answered: gateway 503',
    })
    expect(one.answers[2]?.ok).toBe(true)

    const none = await crossCheck(
      { question: 'Latest TIPS yields today?', asOfDate: '2026-11-28' },
      fake({
        [CROSS_CHECK_MODELS.search]: new Error('no auth'),
        [CROSS_CHECK_MODELS.second]: new Error('no auth'),
      })
    )
    expect(none.answers.map(a => a.ok)).toEqual([false, false, false])
    expect(none.answers[2]?.text).toBe(
      'not run: neither research model answered'
    )
  })

  it('takes a question of at least 10 characters and a YYYY-MM-DD date', () => {
    expect(crossCheckInput.safeParse({ question: 'short' }).success).toBe(false)
    expect(
      crossCheckInput.safeParse({
        question: 'Latest TIPS yields today?',
        asOfDate: '28/11/2026',
      }).success
    ).toBe(false)
    expect(
      crossCheckInput.safeParse({
        question: 'Latest TIPS yields today?',
        asOfDate: '2026-11-28',
      }).success
    ).toBe(true)
  })
})
