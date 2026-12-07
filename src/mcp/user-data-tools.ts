// MCP tools over the user data store (REQ-MCP-11..13, REQ-MCP-15,
// REQ-MCP-17..18, REQ-MCP-33, REQ-MCP-35..37). They read and write the user's profile and position
// snapshots in the store the environment names (src/mcp/git-store.ts
// openDataStore): a private GitHub repo folder, else $RETIRE_RUNWAY_DATA_DIR.
import { lawTablesMessage } from '../engine/law-tables'
import type { McpServer } from '@modelcontextprotocol/server'
import packageJson from '../../package.json'
import {
  calculatePortfolioValue,
  mortgagePayoffWarning,
} from '../engine/portfolio-math'
import {
  MARKET_DATA_STALE_DAYS,
  marketDataAgeDays,
  staleForecastsMessage,
} from '../engine/market-assumptions'
import { compareMarket } from '../engine/plan-policy'
import type { UserProfile } from '../engine/types'
import { UserProfileSchema } from '../lib/validation-schemas'
import type { FieldError } from './portfolio-tools'
import { errorResult, fromStore } from './portfolio-tools'
import { jsonResult } from './result'
import {
  deleteUserDataInput,
  noInput,
  saveMarketDataInput,
  savePlanNotesInput,
  saveProfileInput,
  updateProfileInput,
  userProfileSchema,
} from './schemas'
import { ProfilePatchError, patchProfile } from './profile-patch'
import { toolCatalog } from './tool-door'
import type { ToolRegistry } from './tool-door'
import { openDataStore } from './git-store'
import { WHATS_NEW } from './instructions'
import {
  MAX_SECTION_LENGTH,
  SECTION_KEYS,
  SECTION_TITLES,
  emptySections,
  findSensitiveContent,
  noteRejection,
  openItemLines,
} from './plan-notes'
import type { NoteSections } from './plan-notes'
import { setupProgress, settingRows, settingsMarkdown } from './plan-setup'
import type { SetupProgress } from './plan-setup'

/** The newest snapshots get_briefing lists. */
const BRIEFING_SNAPSHOTS = 5

interface MissingInput {
  readonly field: string
  readonly why: string
  /** The tool that fixes it. */
  readonly fixWith: string
}

interface BriefingWarning {
  readonly message: string
  /** The tool that fixes it. */
  readonly fixWith: string
}

interface NextAction {
  readonly action: string
  /** The tool to call, or null when the step is the user's. */
  readonly tool: string | null
}

/** The most next actions get_briefing returns. */
const MAX_NEXT_ACTIONS = 5

/**
 * The inputs a saved profile leaves out that move the result most, in the
 * order the server instructions name them. Deterministic: reads only the
 * profile and whether a snapshot is saved.
 */
export function missingInputs(
  profile: UserProfile | undefined,
  hasSnapshot: boolean
): MissingInput[] {
  const missing: MissingInput[] = []
  if (profile === undefined) {
    missing.push({
      field: 'profile',
      why: 'no profile is saved: ask for the basics and call save_profile',
      fixWith: 'save_profile',
    })
  }
  if (!hasSnapshot) {
    missing.push({
      field: 'snapshot',
      why: 'no positions are saved: import a positions CSV with import_positions and save: true',
      fixWith: 'import_positions',
    })
  }
  if (profile === undefined) return missing
  if (
    profile.currentAge < profile.targetRetirementAge &&
    profile.annualContributions === undefined
  ) {
    missing.push({
      field: 'annualContributions',
      why: 'savings until retirement (including any employer match) are not set',
      fixWith: 'save_profile',
    })
  }
  if (
    profile.targetRetirementAge < 65 &&
    (profile.spendingPhases ?? []).length === 0
  ) {
    missing.push({
      field: 'spendingPhases',
      why: 'retiring before 65 with no spending phases: health insurance before Medicare is not modelled',
      fixWith: 'save_profile',
    })
  }
  if (profile.socialSecurityMonthly === undefined) {
    missing.push({
      field: 'socialSecurityMonthly',
      why: 'no Social Security benefit is set (ask for each spouse)',
      fixWith: 'save_profile',
    })
  }
  // REQ-MCP-75: recommendations follow today's markets only with market data.
  if (profile.marketData === undefined) {
    missing.push({
      field: 'marketData',
      why: "no market data: the forecast returns use figures committed with the app and no TIPS or CD ladder is tested; call refresh_treasury_yields for the Treasury and TIPS yields from Treasury's own feed, then search the best call-protected CD yields by term and the firms' 10-year stock forecasts (each firm's own page) and call save_market_data",
      fixWith: 'save_market_data',
    })
  }
  if (profile.withdrawalTaxRate === undefined) {
    missing.push({
      field: 'withdrawalTaxRate',
      why: 'no tax on withdrawals: annualExpenses is read as the gross withdrawal',
      fixWith: 'save_profile',
    })
  }
  return missing
}

/** A warning when saved market data is older than MARKET_DATA_STALE_DAYS (REQ-MCP-75). */
export function marketDataWarning(
  profile: UserProfile | undefined,
  today: string
): BriefingWarning | undefined {
  const data = profile?.marketData
  if (data === undefined) return undefined
  const age = marketDataAgeDays(data, today)
  if (age <= MARKET_DATA_STALE_DAYS) {
    const stale = staleForecastsMessage(data, today)
    return stale === undefined
      ? undefined
      : { message: stale, fixWith: 'save_market_data' }
  }
  return {
    message: `market data is from ${data.asOfDate} (${age} days old): call refresh_treasury_yields for the Treasury and TIPS yields (Treasury's own feed), search today's CD yields and the firms' stock forecasts (each firm's own page), save them with save_market_data, then run review_plan so the recommendations follow current markets`,
    fixWith: 'save_market_data',
  }
}

/**
 * Warnings about saved notes that are already stored: a section over the
 * 4,000-character cap (only notes migrated from one text can be) or holding
 * sensitive content saved before the server refused it.
 */
export function notesWarnings(sections: NoteSections): BriefingWarning[] {
  const warnings: BriefingWarning[] = []
  for (const key of SECTION_KEYS) {
    const { text } = sections[key]
    const title = SECTION_TITLES[key]
    if (text.length > MAX_SECTION_LENGTH) {
      warnings.push({
        message: `${title} holds ${text.length.toLocaleString('en-US')} characters, over the ${MAX_SECTION_LENGTH.toLocaleString('en-US')} limit; move parts into the other sections and shorten it`,
        fixWith: 'save_plan_notes',
      })
    }
    const kinds = findSensitiveContent(text)
    if (kinds.length > 0) {
      warnings.push({
        message: `${title} contains what looks like a ${kinds.join(', ')}; remove it`,
        fixWith: 'save_plan_notes',
      })
    }
  }
  return warnings
}

/**
 * Up to five next actions, deterministic: fix each warning, then (with saved
 * data) run plan_check or set its rules, then each missing input, then the
 * open items in order.
 */
export function nextActions(
  warnings: readonly BriefingWarning[],
  missing: readonly MissingInput[],
  sections: NoteSections,
  hasSavedData: boolean,
  hasPlanRules = false,
  setup?: SetupProgress
): NextAction[] {
  // REQ-MCP-96: while setup is not complete, its current step comes first.
  const setupStep: NextAction[] =
    setup?.current == null
      ? []
      : [
          {
            action: `Setup step ${setup.current.step} of ${setup.steps.length}, ${setup.current.title}: run setup_guide and ask its questions one at a time`,
            tool: 'setup_guide',
          },
        ]
  // REQ-MCP-47: with saved data, the rule-based recommendations come first after fixes.
  const planCheck: NextAction[] = !hasSavedData
    ? []
    : hasPlanRules
      ? [
          {
            action:
              'Run plan_check with asOfDate set to today: the recommendations from your rules',
            tool: 'plan_check',
          },
        ]
      : [
          {
            action:
              'Draft your plan rules with propose_plan_rules (stock share tested, ladder, cash buffer, sales), then save the ones you approve with save_profile',
            tool: 'propose_plan_rules',
          },
        ]
  const actions: NextAction[] = [
    ...warnings.map(warning => ({
      action: `Fix: ${warning.message}`,
      tool: warning.fixWith,
    })),
    ...setupStep,
    ...planCheck,
    ...missing.map(item => ({
      action: `Set ${item.field}: ${item.why}`,
      tool: item.fixWith,
    })),
    ...openItemLines(sections).map(line => ({
      action: `Open item: ${line}`,
      tool: null,
    })),
  ]
  return actions.slice(0, MAX_NEXT_ACTIONS)
}

export function registerUserDataTools(
  server: McpServer,
  registry?: ToolRegistry
): void {
  server.registerTool(
    'get_briefing',
    {
      title: 'Get briefing',
      description:
        "Call this first in every conversation. Returns, in order: warnings (such as a mortgage payoff date that does not match the loan, or saved notes that break a rule) and missing inputs that move the result most, each naming the tool that fixes it; the saved profile with when it was saved and the newest snapshot dates with their totals; the plan notes by section (decisions, scenarios, confirmedFigures, openItems, agentLog), each with its text and revision; at most five next actions; the server version with what's new; and tools: every tool the server has now with its arguments (required ones end in *). A tool in that list but not in your tool list was added after this chat started: call it with run_tool. Reads only; changes nothing.",
      inputSchema: noInput,
    },
    async () => {
      const read = await fromStore(async () => {
        const store = openDataStore('get_briefing')
        const [profile, snapshots, notes] = await Promise.all([
          store.readProfile(),
          store.listSnapshots(),
          store.readNotes(),
        ])
        return { profile, snapshots, notes }
      })
      if (!read.ok) return errorResult([read.error])
      const { profile, snapshots, notes } = read.value
      const sections = notes?.sections ?? emptySections()
      const payoffWarning =
        profile === undefined
          ? undefined
          : mortgagePayoffWarning(profile.profile)
      const marketWarning = marketDataWarning(
        profile?.profile,
        new Date().toISOString().slice(0, 10)
      )
      // REQ-MCP-84: the engine's tax and benefit figures against the law.
      const lawMessage = lawTablesMessage(new Date().toISOString().slice(0, 10))
      const warnings: BriefingWarning[] = [
        ...(lawMessage === undefined
          ? []
          : [{ message: lawMessage, fixWith: 'an engine release' }]),
        ...(payoffWarning === undefined
          ? []
          : [{ message: payoffWarning, fixWith: 'save_profile' }]),
        ...(marketWarning === undefined ? [] : [marketWarning]),
        ...notesWarnings(sections),
      ]
      const missing = missingInputs(profile?.profile, snapshots.length > 0)
      const setup = setupProgress(
        profile?.profile,
        snapshots.length > 0,
        sections,
        new Date().toISOString().slice(0, 10)
      )
      return jsonResult({
        ok: true,
        checks: { warnings, missing },
        // REQ-MCP-96: where the owner is in the guided setup.
        setup: {
          complete: setup.complete,
          done: setup.done,
          of: setup.of,
          currentStep:
            setup.current === null
              ? null
              : {
                  step: setup.current.step,
                  title: setup.current.title,
                  needs: setup.current.needs,
                },
        },
        profile: profile ?? null,
        snapshots: snapshots.slice(0, BRIEFING_SNAPSHOTS).map(snapshot => ({
          asOfDate: snapshot.asOfDate,
          file: snapshot.file,
          totalValue: calculatePortfolioValue(snapshot.portfolio),
        })),
        snapshotCount: snapshots.length,
        notes: {
          file: notes?.file ?? null,
          migratedFromSingleText: notes?.migratedFromSingleText ?? false,
          sections: SECTION_KEYS.map(key => ({
            section: key,
            title: SECTION_TITLES[key],
            ...sections[key],
          })),
        },
        nextActions: nextActions(
          warnings,
          missing,
          sections,
          profile !== undefined && snapshots.length > 0,
          profile?.profile.planRules !== undefined,
          setup
        ),
        server: { version: packageJson.version, whatsNew: WHATS_NEW },
        // REQ-MCP-73: the live tool list, read fresh by every chat.
        ...(registry === undefined ? {} : { tools: toolCatalog(registry) }),
      })
    }
  )

  server.registerTool(
    'save_plan_notes',
    {
      title: 'Save plan notes',
      description:
        "Replace one section of the plan notes kept with the saved profile. Pass section (decisions, scenarios, confirmedFigures, openItems or agentLog), the section's full new text, and expectedRevision: the section's revision from get_briefing (0 for a section never saved). Only that section changes. When another chat saved the section since, nothing is saved and the result names the current revision: call get_briefing, merge, and save again with that revision. Each section holds at most 4,000 characters of short, factual markdown. Text with account or card numbers, Social Security or other government ID numbers, or passwords is refused.",
      inputSchema: savePlanNotesInput,
    },
    async ({ section, text, expectedRevision }) => {
      const rejection = noteRejection(section, text)
      if (rejection !== undefined) {
        return errorResult([{ field: 'text', message: rejection }])
      }
      const saved = await fromStore(async () =>
        openDataStore('save_plan_notes').saveNotesSection({
          section,
          text,
          expectedRevision,
          updatedAt: new Date().toISOString(),
        })
      )
      if (!saved.ok) return errorResult([saved.error])
      const result = saved.value
      const title = SECTION_TITLES[section]
      if (!result.ok) {
        return {
          ...jsonResult({
            ok: false,
            conflict: {
              section,
              expectedRevision,
              currentRevision: result.currentRevision,
            },
            errors: [
              {
                field: 'expectedRevision',
                message: `notes not saved: ${title} is at revision ${result.currentRevision}, not ${expectedRevision}; another chat saved it since. Call get_briefing, merge your change into the current ${title} text, and save again with expectedRevision ${result.currentRevision}.`,
              },
            ],
          }),
          isError: true,
        }
      }
      return jsonResult({
        ok: true,
        file: result.notes.file,
        section,
        revision: result.revision,
        updatedAt: result.notes.sections[section].updatedAt,
      })
    }
  )

  server.registerTool(
    'save_profile',
    {
      title: 'Save profile',
      description:
        'Validate a retirement profile (the profile the portfolio tools take: currentAge, targetRetirementAge, annualExpenses and the optional Social Security, pension, income, tax, home, mortgage, annualContributions, spendingPhases and homeSale fields) and save it in the data store (the local data folder, or the private GitHub repo folder the server is set up with), so portfolio_analysis, tax_strategy and trade_plan can be called without it. Returns field-level errors and saves nothing when a value is invalid.',
      inputSchema: saveProfileInput,
    },
    async ({ profile }) => {
      // The same value rules portfolio_analysis applies (AnalyzeRequestSchema.userProfile).
      const parsed = UserProfileSchema.safeParse(profile)
      if (!parsed.success) {
        const errors: FieldError[] = parsed.error.issues.map(issue => ({
          field: ['profile', ...issue.path.map(String)].join('.'),
          message: issue.message,
        }))
        return errorResult(errors)
      }
      const saved = await fromStore(async () =>
        openDataStore('save_profile').saveProfile(
          profile,
          new Date().toISOString()
        )
      )
      if (!saved.ok) return errorResult([saved.error])
      return jsonResult({ ok: true, ...saved.value })
    }
  )

  // REQ-MCP-74: change only the fields that change.
  server.registerTool(
    'update_profile',
    {
      title: 'Update profile fields',
      description:
        'Change saved profile fields without resending the whole profile. Pass set (dotted field paths to new values, such as {"planRules.outsideCash": 15135, "consumerDebt": 20036}; arrays such as planRules.tasks are replaced whole) and remove (paths to drop, such as homeSale). The merged profile is checked by the same rules as save_profile, and nothing is saved when any value is invalid. Returns the paths that changed and the saved profile. Needs a saved profile (save_profile first). Save only what the owner confirmed.',
      inputSchema: updateProfileInput,
    },
    async ({ set, remove }) => {
      const read = await fromStore(async () =>
        openDataStore('update_profile').readProfile()
      )
      if (!read.ok) return errorResult([read.error])
      if (read.value === undefined)
        return errorResult([
          {
            field: 'profile',
            message:
              'no profile saved yet: call save_profile with the whole profile first',
          },
        ])
      let patched: ReturnType<typeof patchProfile>
      try {
        patched = patchProfile(
          read.value.profile as unknown as Record<string, unknown>,
          set ?? {},
          remove ?? []
        )
      } catch (error) {
        if (!(error instanceof ProfilePatchError)) throw error
        return errorResult([{ field: error.field, message: error.message }])
      }
      if (patched.changed.length === 0)
        return jsonResult({
          ok: true,
          changed: [],
          message: 'nothing changed: every value already matched',
          updatedAt: read.value.updatedAt,
        })
      const shape = userProfileSchema.safeParse(patched.profile)
      const issues = shape.success
        ? (() => {
            const values = UserProfileSchema.safeParse(shape.data)
            return values.success ? [] : values.error.issues
          })()
        : shape.error.issues
      if (issues.length > 0)
        return errorResult(
          issues.map(issue => ({
            field: ['profile', ...issue.path.map(String)].join('.'),
            message: issue.message,
          }))
        )
      const profile = (
        shape.success ? shape.data : patched.profile
      ) as UserProfile
      const saved = await fromStore(async () =>
        openDataStore('update_profile').saveProfile(
          profile,
          new Date().toISOString()
        )
      )
      if (!saved.ok) return errorResult([saved.error])
      return jsonResult({ ok: true, changed: patched.changed, ...saved.value })
    }
  )

  // REQ-MCP-75: the market data every forecast-return run uses.
  server.registerTool(
    'save_market_data',
    {
      title: 'Save market data',
      description:
        "Save today's market data on the profile (marketData), replacing the last: asOfDate, the 10-year Treasury yield (treasury10y), the 10-year TIPS real yield (tipsReal10y), the best call-protected new-issue CD yields by term (cdYields [{ termYears, rate }]), the firms' 10-year US stock forecasts (stockForecasts [{ source, asOf, mean }]), the firms' 10-year forecasts by asset class (assetForecasts [{ name, assetClass, mean, volatility?, source, asOf }]: gold and broad commodities as commodity, REITs as reit, non-US developed as intl_equity, emerging as emerging_equity, US value or growth as us_equity, bonds as us_bond), lifetime annuity payout quotes (annuityQuotes [{ age, payoutRate, joint, source, asOf }]) and sources. Rates are decimals (0.05 = 5%). Read every figure from a current source (Treasury or FRED for yields, the broker's CD page, the firms' own outlooks) and name it in sources. From then on the forecast returns in project_retirement, plan_verdict, propose_plan_rules and review_plan use these figures (stocks at the forecasts' average, bonds at the Treasury yield, inflation at the breakeven), and propose_plan_rules tests locking the bridge years in a TIPS or CD ladder at these yields. Returns the comparison of safe yields with stocks and of every asset class with TIPS. Needs a saved profile.",
      inputSchema: saveMarketDataInput,
    },
    async ({ marketData }) => {
      const read = await fromStore(async () =>
        openDataStore('save_market_data').readProfile()
      )
      if (!read.ok) return errorResult([read.error])
      if (read.value === undefined)
        return errorResult([
          {
            field: 'profile',
            message: 'no profile saved yet: call save_profile first',
          },
        ])
      const merged = { ...read.value.profile, marketData }
      const shape = userProfileSchema.safeParse(merged)
      if (!shape.success)
        return errorResult(
          shape.error.issues.map(issue => ({
            field: ['profile', ...issue.path.map(String)].join('.'),
            message: issue.message,
          }))
        )
      const saved = await fromStore(async () =>
        openDataStore('save_market_data').saveProfile(
          shape.data as UserProfile,
          new Date().toISOString()
        )
      )
      if (!saved.ok) return errorResult([saved.error])
      return jsonResult({
        ok: true,
        marketData,
        comparison: compareMarket(marketData),
        updatedAt: saved.value.updatedAt,
      })
    }
  )

  server.registerTool(
    'setup_guide',
    {
      title: 'Guided setup',
      description:
        "The onboarding guide. Returns every setup step in the order that moves the result most (household, accounts, income, saving, health cover before 65, taxes, home, today's markets, goals and rules, first review), each with status (done, todo, optional), the settings it still needs, the settings worth asking about once (stillOpen), the questions to ask in plain words and the tool that saves the answers; plus progress and the current step. Ask the current step's questions one at a time, save each answer, then call it again. Reads only; changes nothing.",
      inputSchema: noInput,
    },
    async () => {
      const read = await fromStore(async () => {
        const store = openDataStore('setup_guide')
        const [profile, snapshots, notes] = await Promise.all([
          store.readProfile(),
          store.listSnapshots(),
          store.readNotes(),
        ])
        return { profile, snapshots, notes }
      })
      if (!read.ok) return errorResult([read.error])
      const { profile, snapshots, notes } = read.value
      const progress = setupProgress(
        profile?.profile,
        snapshots.length > 0,
        notes?.sections ?? emptySections(),
        new Date().toISOString().slice(0, 10)
      )
      return jsonResult({
        ok: true,
        ...progress,
        headline: progress.complete
          ? `Setup complete (${progress.done} of ${progress.of} steps). Use plan_settings to see every setting and review_plan for where the plan stands.`
          : `Step ${progress.current?.step} of ${progress.steps.length}: ${progress.current?.title} (${progress.done} of ${progress.of} required steps done).`,
      })
    }
  )

  server.registerTool(
    'plan_settings',
    {
      title: 'Plan settings and decisions',
      description:
        'Everything that steers the result in one view: every setting the projections read, grouped (Money, Timing, Household, Spending, Income, Saving, Home, Taxes, Investing, Goals and rules, What-ifs saved on the plan), each with its value, where it comes from (you, default, snapshot or not set), how far it can move the result (high, medium, low) and what it does; markdown with one table per group to show as-is; the decisions, confirmed figures and scenarios from the plan notes; and when the profile and snapshot were saved. For the measured effect of each change, run rank_levers. To change a setting, call update_profile with its field. Reads only; changes nothing.',
      inputSchema: noInput,
    },
    async () => {
      const read = await fromStore(async () => {
        const store = openDataStore('plan_settings')
        const [profile, snapshots, notes] = await Promise.all([
          store.readProfile(),
          store.listSnapshots(),
          store.readNotes(),
        ])
        return { profile, snapshots, notes }
      })
      if (!read.ok) return errorResult([read.error])
      const { profile, snapshots, notes } = read.value
      const newest = snapshots.at(0)
      const snapshot =
        newest === undefined
          ? undefined
          : {
              asOfDate: newest.asOfDate,
              totalValue: calculatePortfolioValue(newest.portfolio),
            }
      const rows = settingRows(profile?.profile, snapshot)
      const sections = notes?.sections ?? emptySections()
      return jsonResult({
        ok: true,
        profileSavedAt: profile?.updatedAt ?? null,
        snapshotAsOf: snapshot?.asOfDate ?? null,
        ...(profile === undefined
          ? { message: 'no profile saved: run setup_guide' }
          : {}),
        counts: {
          fromYou: rows.filter(r => r.source === 'you').length,
          defaults: rows.filter(r => r.source === 'default').length,
          notSet: rows.filter(r => r.source === 'not set').length,
        },
        settings: rows,
        markdown: settingsMarkdown(rows),
        decisions: {
          decisions: sections.decisions.text,
          confirmedFigures: sections.confirmedFigures.text,
          scenarios: sections.scenarios.text,
        },
      })
    }
  )

  server.registerTool(
    'get_profile',
    {
      title: 'Get saved profile',
      description:
        'Return the profile saved in the data store with save_profile and when it was saved (updatedAt), or saved: false when there is none.',
      inputSchema: noInput,
    },
    async () => {
      const read = await fromStore(async () =>
        openDataStore('get_profile').readProfile()
      )
      if (!read.ok) return errorResult([read.error])
      if (read.value === undefined) {
        return jsonResult({
          ok: true,
          saved: false,
          message: 'no profile saved: call save_profile',
        })
      }
      return jsonResult({ ok: true, saved: true, ...read.value })
    }
  )

  server.registerTool(
    'list_snapshots',
    {
      title: 'List saved snapshots',
      description:
        'List the position snapshots saved in the data store by import_positions with save: true, newest first, each with its as-of date and total value. The portfolio tools use the newest one when called without a portfolio.',
      inputSchema: noInput,
    },
    async () => {
      const listed = await fromStore(async () =>
        openDataStore('list_snapshots').listSnapshots()
      )
      if (!listed.ok) return errorResult([listed.error])
      return jsonResult({
        ok: true,
        snapshots: listed.value.map(snapshot => ({
          asOfDate: snapshot.asOfDate,
          file: snapshot.file,
          totalValue: calculatePortfolioValue(snapshot.portfolio),
        })),
      })
    }
  )

  server.registerTool(
    'delete_user_data',
    {
      title: 'Delete saved user data',
      description:
        'Delete the profile, the plan notes (every section) and every snapshot saved in the data store. Deletes only with confirm: true; ask the user first. Returns the files removed and any other files left in the data folder.',
      inputSchema: deleteUserDataInput,
    },
    async ({ confirm }) => {
      if (!confirm) {
        return jsonResult({
          ok: false,
          removed: [],
          message:
            'nothing deleted: pass confirm: true to delete the saved profile, plan notes and snapshots',
        })
      }
      const deleted = await fromStore(async () => {
        const store = openDataStore('delete_user_data')
        return { ...store.location, ...(await store.deleteAll()) }
      })
      if (!deleted.ok) return errorResult([deleted.error])
      return jsonResult({ ok: true, ...deleted.value })
    }
  )
}
