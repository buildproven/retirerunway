// @vitest-environment node
// The git store refuses a public data repo, so retirement data never lands in
// a public repo (REQ-MCP-100, REQ-MCP-101, BUI-2423). GitHub is faked by an
// injected fetch that answers the repo read and the contents API.
import { describe, expect, it } from 'vitest'
import type { Portfolio, UserProfile } from '@/engine/types'
import { GitStore } from '../git-store'
import { UserStoreError, snapshotPortfolio } from '../user-store'

const REPO = 'example-owner/finance-data'
const REPO_URL = `https://api.github.com/repos/${REPO}`
const CONTENTS = `${REPO_URL}/contents/`
const CREDENTIAL = 'test-credential-0123456789'

const profile: UserProfile = {
  currentAge: 56,
  targetRetirementAge: 57,
  annualExpenses: 80_000,
  socialSecurityAge: 67,
  socialSecurityMonthly: 2_500,
  stateTaxRate: 0.05,
  federalTaxBracket: 0.22,
}

function portfolio(asOfDate: string): Portfolio {
  return snapshotPortfolio({ name: 'Test', accounts: [] }, asOfDate)
}

interface RepoReply {
  readonly status: number
  readonly body: unknown
}

/** A GitHub double: the repo read answers `repoReply`; contents are in memory. */
class FakeGitHub {
  repoReply: RepoReply = { status: 200, body: { private: true } }
  readonly urls: string[] = []
  readonly writes: string[] = []
  readonly files = new Map<string, { content: string; sha: string }>()

  repoReads(): number {
    return this.urls.filter(url => url === REPO_URL).length
  }

  contentsCalls(): number {
    return this.urls.filter(url => url.startsWith(CONTENTS)).length
  }

  readonly fetch = async (
    input: string,
    init: RequestInit
  ): Promise<Response> => {
    this.urls.push(input)
    const method = init.method ?? 'GET'
    const answer = (status: number, body: unknown): Response =>
      new Response(JSON.stringify(body), { status })
    if (input === REPO_URL) {
      return answer(this.repoReply.status, this.repoReply.body)
    }
    if (!input.startsWith(CONTENTS)) return answer(404, {})
    const path = decodeURIComponent(input.slice(CONTENTS.length))
    if (method === 'GET') {
      const file = this.files.get(path)
      if (file !== undefined) {
        return answer(200, {
          type: 'file',
          sha: file.sha,
          encoding: 'base64',
          content: Buffer.from(file.content).toString('base64'),
        })
      }
      const found = new Map<string, { type: string; sha: string }>()
      for (const [key, file] of this.files) {
        if (!key.startsWith(`${path}/`)) continue
        const [name, ...rest] = key.slice(path.length + 1).split('/')
        found.set(
          name,
          rest.length > 0
            ? { type: 'dir', sha: 'dir' }
            : { type: 'file', sha: file.sha }
        )
      }
      if (found.size === 0) return answer(404, { message: 'Not Found' })
      return answer(
        200,
        [...found].map(([name, entry]) => ({ name, ...entry }))
      )
    }
    this.writes.push(`${method} ${path}`)
    const body = JSON.parse(String(init.body)) as { content?: string }
    if (method === 'DELETE') this.files.delete(path)
    else {
      this.files.set(path, {
        content: Buffer.from(String(body.content), 'base64').toString('utf8'),
        sha: `sha-${this.writes.length}`,
      })
    }
    return answer(200, {})
  }
}

function store(github: FakeGitHub): GitStore {
  return new GitStore({
    repo: REPO,
    path: 'retire-runway',
    token: CREDENTIAL,
    tool: 'save_profile',
    fetch: github.fetch,
  })
}

async function storeError(promise: Promise<unknown>): Promise<UserStoreError> {
  const thrown = await promise.then(
    () => undefined,
    (error: unknown) => error
  )
  expect(thrown).toBeInstanceOf(UserStoreError)
  return thrown as UserStoreError
}

const SAVED_AT = '2026-11-01T00:00:00.000Z'

/** A GitHub double over a public repo that already holds a saved profile. */
async function publicGitHub(): Promise<FakeGitHub> {
  const github = new FakeGitHub()
  await store(github).saveProfile(profile, SAVED_AT)
  await store(github).saveSnapshot(portfolio('2026-03-01'))
  github.repoReply = { status: 200, body: { private: false } }
  github.urls.length = 0
  github.writes.length = 0
  return github
}

const saves: [string, (data: GitStore) => Promise<unknown>][] = [
  ['saveProfile', data => data.saveProfile(profile, SAVED_AT)],
  ['saveSnapshot', data => data.saveSnapshot(portfolio('2026-04-01'))],
  [
    'saveNotesSection',
    data =>
      data.saveNotesSection({
        section: 'decisions',
        text: 'Retire at 57.',
        expectedRevision: 0,
        updatedAt: SAVED_AT,
      }),
  ],
]

describe('REQ-MCP-100: the git store refuses to save into a public data repo', () => {
  it.each(saves)(
    'REQ-MCP-100 %s fails naming the repo, and writes nothing',
    async (_name, save) => {
      const github = await publicGitHub()
      const before = new Map(github.files)
      const error = await storeError(save(store(github)))
      expect(error.field).toBe('RETIRE_RUNWAY_DATA_REPO')
      expect(error.message).toContain(REPO)
      expect(error.message).toMatch(/public/)
      expect(error.message).toMatch(/private/)
      expect(github.writes).toEqual([])
      expect(github.files).toEqual(before)
    }
  )

  it('REQ-MCP-100 reads the repo with the store credential and never prints it', async () => {
    const github = await publicGitHub()
    let authorization = ''
    const fetch = async (input: string, init: RequestInit) => {
      if (input === REPO_URL) {
        authorization = new Headers(init.headers).get('authorization') ?? ''
      }
      return github.fetch(input, init)
    }
    const error = await storeError(
      new GitStore({
        repo: REPO,
        path: 'retire-runway',
        token: CREDENTIAL,
        tool: 'save_profile',
        fetch,
      }).saveProfile(profile, SAVED_AT)
    )
    expect(authorization).toBe(`Bearer ${CREDENTIAL}`)
    expect(error.message).not.toContain(CREDENTIAL)
  })

  it('REQ-MCP-100 saves into a private repo', async () => {
    const github = new FakeGitHub()
    const data = store(github)
    await data.saveProfile(profile, SAVED_AT)
    await data.saveSnapshot(portfolio('2026-03-01'))
    expect((await data.readProfile())?.profile).toEqual(profile)
    expect(github.writes).toEqual([
      'PUT retire-runway/profile.json',
      'PUT retire-runway/snapshots/2026-03-01.json',
    ])
  })

  it('REQ-MCP-100 still reads and deletes in a public repo, without reading the repo', async () => {
    const github = await publicGitHub()
    const data = store(github)
    expect((await data.readProfile())?.profile).toEqual(profile)
    expect(await data.listSnapshots()).toHaveLength(1)
    const report = await data.deleteAll()
    expect(report.removed).toEqual([
      'profile.json',
      'snapshots/2026-03-01.json',
    ])
    expect(github.files.size).toBe(0)
    expect(github.repoReads()).toBe(0)
  })

  it('REQ-MCP-100 refuses again on every save while the repo stays public', async () => {
    const github = await publicGitHub()
    const data = store(github)
    await storeError(data.saveProfile(profile, SAVED_AT))
    await storeError(data.saveSnapshot(portfolio('2026-04-01')))
    expect(github.repoReads()).toBe(2)
    expect(github.writes).toEqual([])
  })

  it('REQ-MCP-100 saves on the next call once the owner makes the repo private', async () => {
    const github = await publicGitHub()
    const data = store(github)
    await storeError(data.saveProfile(profile, SAVED_AT))
    github.repoReply = { status: 200, body: { private: true } }
    await data.saveProfile(profile, SAVED_AT)
    expect(github.writes).toEqual(['PUT retire-runway/profile.json'])
  })
})

describe('REQ-MCP-101: the repo is read once and other failures are reported', () => {
  it('REQ-MCP-101 reads a private repo once for many saves', async () => {
    const github = new FakeGitHub()
    const data = store(github)
    for (const [, save] of saves) await save(data)
    await data.saveProfile(profile, SAVED_AT)
    expect(github.repoReads()).toBe(1)
    expect(github.writes).toHaveLength(4)
  })

  it('REQ-MCP-101 shares one repo read between saves started together', async () => {
    const github = new FakeGitHub()
    const data = store(github)
    await Promise.all(
      ['01', '02', '03', '04', '05'].map(day =>
        data.saveSnapshot(portfolio(`2026-03-${day}`))
      )
    )
    expect(github.repoReads()).toBe(1)
    expect(github.writes).toHaveLength(5)
  })

  it.each([
    [401, 'Bad credentials'],
    [403, 'API rate limit exceeded'],
    [500, 'Server Error'],
  ])(
    'REQ-MCP-101 a %i on the repo read stops the save with the status and writes nothing',
    async (status, message) => {
      const github = new FakeGitHub()
      github.repoReply = { status, body: { message } }
      const error = await storeError(
        store(github).saveProfile(profile, SAVED_AT)
      )
      expect(error.field).toBe('RETIRE_RUNWAY_DATA_REPO')
      expect(error.message).toContain(REPO)
      expect(error.message).toContain(String(status))
      expect(github.writes).toEqual([])
    }
  )

  it('REQ-MCP-101 runs the repo read again after it failed', async () => {
    const github = new FakeGitHub()
    github.repoReply = { status: 500, body: { message: 'Server Error' } }
    const data = store(github)
    await storeError(data.saveProfile(profile, SAVED_AT))
    github.repoReply = { status: 200, body: { private: true } }
    await data.saveProfile(profile, SAVED_AT)
    expect(github.repoReads()).toBe(2)
    expect(github.writes).toEqual(['PUT retire-runway/profile.json'])
  })

  it('REQ-MCP-101 a network failure on the repo read names the repo, hides the credential and writes nothing', async () => {
    const github = new FakeGitHub()
    const fetch = async (input: string, init: RequestInit) => {
      if (input === REPO_URL) {
        throw new TypeError(`fetch failed (Bearer ${CREDENTIAL})`)
      }
      return github.fetch(input, init)
    }
    const error = await storeError(
      new GitStore({
        repo: REPO,
        path: 'retire-runway',
        token: CREDENTIAL,
        tool: 'save_profile',
        fetch,
      }).saveProfile(profile, SAVED_AT)
    )
    expect(error.message).toContain(REPO)
    expect(error.message).toContain('fetch failed')
    expect(error.message).not.toContain(CREDENTIAL)
    expect(github.writes).toEqual([])
  })

  it.each([
    ['a 404 (the token cannot see the repo)', 404, { message: 'Not Found' }],
    ['a reply with no private field', 200, { name: 'finance-data' }],
    ['a reply that is not an object', 200, 'ok'],
    ['a private value that is not a boolean', 200, { private: 'false' }],
  ])('REQ-MCP-101 %s is not read as public', async (_name, status, body) => {
    const github = new FakeGitHub()
    github.repoReply = { status, body }
    await store(github).saveProfile(profile, SAVED_AT)
    expect(github.writes).toEqual(['PUT retire-runway/profile.json'])
  })
})
