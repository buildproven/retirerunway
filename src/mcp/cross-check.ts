// REQ-MCP-88: cross_check asks other AI models the same research question
// and hands back their answers, their sources and a reviewer's critique as
// LEADS. It computes nothing and saves nothing: the engine stays the only
// calculator, and a figure from here enters a plan only after its own dated
// source page confirms it.
//
// Models run through Vercel AI Gateway (model strings such as
// 'perplexity/sonar'). On Vercel the deployment authenticates by OIDC, so
// no API key is stored; elsewhere AI_GATEWAY_API_KEY is needed.
import { generateText } from 'ai'
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/server'
import { errorResult } from './portfolio-tools'
import { jsonResult } from './result'

/** The models each role uses; each can be changed by an environment variable. */
export const CROSS_CHECK_MODELS = {
  /** Searches the web and cites every claim. */
  search: process.env.CROSS_CHECK_SEARCH_MODEL ?? 'perplexity/sonar',
  /** A second model family, for a second view. */
  second: process.env.CROSS_CHECK_SECOND_MODEL ?? 'google/gemini-3.7-flash',
  /** Reads both answers and the owner's context and critiques them. */
  reviewer: process.env.CROSS_CHECK_REVIEWER_MODEL ?? 'openai/gpt-5.4',
} as const

export interface CrossCheckSource {
  readonly url: string
  readonly title?: string
}

export interface GenerateResult {
  readonly text: string
  readonly sources: readonly CrossCheckSource[]
}

/** The one call this module makes; tests pass a fake. */
export type Generate = (args: {
  readonly model: string
  readonly system: string
  readonly prompt: string
  readonly maxOutputTokens: number
}) => Promise<GenerateResult>

export const defaultGenerate: Generate = async args => {
  const result = await generateText({
    model: args.model,
    system: args.system,
    prompt: args.prompt,
    maxOutputTokens: args.maxOutputTokens,
  })
  const sources: CrossCheckSource[] = []
  for (const source of result.sources ?? []) {
    if (source.sourceType === 'url' && typeof source.url === 'string')
      sources.push({
        url: source.url,
        ...(source.title === undefined ? {} : { title: source.title }),
      })
  }
  return { text: result.text, sources }
}

export interface CrossCheckAnswer {
  readonly role: 'search' | 'second' | 'reviewer'
  readonly model: string
  readonly ok: boolean
  readonly text: string
  readonly sources: readonly CrossCheckSource[]
}

export interface CrossCheckResult {
  readonly question: string
  readonly asOfDate: string
  readonly answers: readonly CrossCheckAnswer[]
  readonly rule: string
}

const LEAD_RULE =
  'These are leads, not data: quote or save a figure only after its own dated source page confirms it, and say which model raised it. Where the models disagree, say so and check the primary source.'

const RESEARCH_SYSTEM = (asOfDate: string) =>
  `Today is ${asOfDate}. Answer the research question with the most recent published figures and research you can find. For every figure give its source, the source's own publication or as-of date, and a link when you have one. Say plainly when you are unsure or when a figure is older than 12 months. Be concise: bullets, under 350 words.`

const REVIEWER_SYSTEM = (asOfDate: string) =>
  `Today is ${asOfDate}. You review research for a retirement plan. Given the question, the owner's context and two other models' answers: list (1) where they agree, (2) where they disagree or a figure looks stale or wrong, (3) what both missed that a careful planner would check, and (4) the primary sources to confirm each figure. Do not invent figures. Under 300 words.`

/** Runs the search and second models together, then the reviewer on both. */
export async function crossCheck(
  input: {
    readonly question: string
    readonly context?: string
    readonly asOfDate: string
  },
  generate: Generate = defaultGenerate
): Promise<CrossCheckResult> {
  const prompt =
    input.context === undefined || input.context.trim() === ''
      ? input.question
      : `${input.question}\n\nContext:\n${input.context}`
  const ask = async (
    role: CrossCheckAnswer['role'],
    model: string,
    system: string,
    text: string,
    maxOutputTokens: number
  ): Promise<CrossCheckAnswer> => {
    try {
      const out = await generate({
        model,
        system,
        prompt: text,
        maxOutputTokens,
      })
      return { role, model, ok: true, text: out.text, sources: out.sources }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        role,
        model,
        ok: false,
        text: `not answered: ${message}`,
        sources: [],
      }
    }
  }
  const [search, second] = await Promise.all([
    ask(
      'search',
      CROSS_CHECK_MODELS.search,
      RESEARCH_SYSTEM(input.asOfDate),
      prompt,
      1200
    ),
    ask(
      'second',
      CROSS_CHECK_MODELS.second,
      RESEARCH_SYSTEM(input.asOfDate),
      prompt,
      1200
    ),
  ])
  const answered = [search, second].filter(a => a.ok)
  const reviewer =
    answered.length === 0
      ? {
          role: 'reviewer' as const,
          model: CROSS_CHECK_MODELS.reviewer,
          ok: false,
          text: 'not run: neither research model answered',
          sources: [],
        }
      : await ask(
          'reviewer',
          CROSS_CHECK_MODELS.reviewer,
          REVIEWER_SYSTEM(input.asOfDate),
          [
            prompt,
            ...answered.map(
              a =>
                `Answer from ${a.model}:\n${a.text}${
                  a.sources.length === 0
                    ? ''
                    : `\nSources: ${a.sources.map(s => s.url).join(', ')}`
                }`
            ),
          ].join('\n\n'),
          1000
        )
  return {
    question: input.question,
    asOfDate: input.asOfDate,
    answers: [search, second, reviewer],
    rule: LEAD_RULE,
  }
}

export const crossCheckInput = z.strictObject({
  question: z.string().trim().min(10).max(2000),
  context: z.string().trim().max(4000).optional(),
  asOfDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
})

export function registerCrossCheckTools(
  server: McpServer,
  generate: Generate = defaultGenerate
): void {
  server.registerTool(
    'cross_check',
    {
      title: 'Cross-check research with other AI models',
      description:
        "Ask other AI models the same research question for a second opinion: a web-searching model (Perplexity, with sources), a second model family (Google Gemini), and a reviewer (OpenAI GPT) that compares both answers with the owner's context and lists agreements, disagreements, stale figures and what both missed. Use it before recommending a strategy, when refreshing forecasts, yields, tax or benefit rules, and whenever the owner says 'cross-check'. Pass question, optional context (the plan facts that matter, never account numbers or personal IDs) and asOfDate (today). Returns each model's answer, its sources and the review. Everything it returns is a lead: confirm each figure on its dated source page before quoting it or saving it. It computes and saves nothing.",
      inputSchema: crossCheckInput,
    },
    async ({ question, context, asOfDate }) => {
      const today = asOfDate ?? new Date().toISOString().slice(0, 10)
      const result = await crossCheck(
        {
          question,
          ...(context === undefined ? {} : { context }),
          asOfDate: today,
        },
        generate
      )
      if (result.answers.every(a => !a.ok))
        return errorResult([
          {
            field: 'cross_check',
            message: `no model answered (AI Gateway not reachable from this server: on Vercel it authenticates by OIDC; elsewhere set AI_GATEWAY_API_KEY): ${result.answers[0]?.text ?? ''}`,
          },
        ])
      return jsonResult({ ...result })
    }
  )
}
