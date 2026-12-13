// @vitest-environment node
// The git store lists a snapshots folder of more than 1,000 files through the
// Git Trees API (REQ-MCP-97, REQ-MCP-98, BUI-2422). The GitHub contents API
// lists at most 1,000 entries of a folder, so GitHub is faked here with that
// cap and with a trees endpoint.
import { describe, expect, it } from 'vitest'
import type { Portfolio } from '@/engine/types'
import { GitStore } from '../git-store'
import {
  UserStoreError,
  fileText,
  snapshotFile,
  snapshotPortfolio,
} from '../user-store'

const REPO = 'example-owner/finance-data'
const DATA_PATH = 'retire-runway'
const SNAPSHOTS = `${DATA_PATH}/snapshots`
const API = `https://api.github.com/repos/${REPO}`
const CONTENTS_CAP = 1000

function portfolio(asOfDate: string): Portfolio {
  return snapshotPortfolio(
    {
      name: 'Test',
      accounts: [
        {
          id: 'a',
          name: 'Brokerage',
          institution: 'Fidelity',
          accountType: 'brokerage',
          cds: [],
          cashBalance: 0,
          holdings: [],
        },
      ],
    },
    asOfDate
  )
}

/** `count` consecutive calendar days from 2020-01-01, oldest first. */
function dates(count: number): string[] {
  const start = Date.UTC(2020, 0, 1)
  return Array.from({ length: count }, (_, index) =>
    new Date(start + index * 86_400_000).toISOString().slice(0, 10)
  )
}

interface FakeFile {
  content: string
  sha: string
}

/**
 * A fake GitHub: the contents API cuts a folder listing at 1,000 entries, as
 * GitHub does; the trees API lists the whole folder unless `truncateTrees`.
 */
class FakeGitHub {
  readonly files = new Map<string, FakeFile>()
  readonly urls: string[] = []
  readonly commits: string[] = []
  /** Answers every trees request with this status. */
  treesStatus: number | undefined
  /** Marks every trees reply as cut short. */
  truncateTrees = false
  /** Replaces the `tree` array of every trees reply. */
  treeOverride: unknown
  private count = 0

  put(path: string, content: string): void {
    this.count += 1
    this.files.set(path, { content, sha: `sha-${this.count}` })
  }

  putSnapshots(days: readonly string[]): void {
    for (const day of days) {
      const { file, value } = snapshotFile(portfolio(day))
      this.put(`${DATA_PATH}/${file}`, fileText(value))
    }
  }

  treesCalls(): string[] {
    return this.urls.filter(url => url.includes('/git/trees/'))
  }

  /** Children of a folder: name, type and sha (a folder's sha names its tree). */
  private children(
    folder: string
  ): { name: string; type: 'file' | 'dir'; sha: string }[] {
    const prefix = `${folder}/`
    const found = new Map<string, { type: 'file' | 'dir'; sha: string }>()
    for (const [key, file] of this.files) {
      if (!key.startsWith(prefix)) continue
      const [name, ...rest] = key.slice(prefix.length).split('/')
      found.set(
        name,
        rest.length > 0
          ? { type: 'dir', sha: `tree:${prefix}${name}` }
          : { type: 'file', sha: file.sha }
      )
    }
    return [...found]
      .map(([name, child]) => ({ name, ...child }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }

  readonly fetch = async (
    input: string,
    init: RequestInit
  ): Promise<Response> => {
    this.urls.push(input)
    const method = init.method ?? 'GET'
    const answer = (status: number, body: unknown): Response =>
      new Response(JSON.stringify(body), { status })
    const treesPrefix = `${API}/git/trees/`
    if (input.startsWith(treesPrefix)) {
      if (this.treesStatus !== undefined) {
        return answer(this.treesStatus, { message: 'Not Found' })
      }
      const folder = decodeURIComponent(
        input.slice(treesPrefix.length)
      ).replace(/^tree:/, '')
      const children = this.children(folder.replace(/\/$/, ''))
      return answer(200, {
        sha: input.slice(treesPrefix.length),
        truncated: this.truncateTrees,
        tree:
          this.treeOverride ??
          children.map(child => ({
            path: child.name,
            mode: child.type === 'dir' ? '040000' : '100644',
            type: child.type === 'dir' ? 'tree' : 'blob',
            sha: child.sha,
          })),
      })
    }
    const contentsPrefix = `${API}/contents/`
    if (!input.startsWith(contentsPrefix)) return answer(404, {})
    const path = input
      .slice(contentsPrefix.length)
      .split('/')
      .map(decodeURIComponent)
      .join('/')
    const file = this.files.get(path)
    if (method === 'GET' && file !== undefined) {
      return answer(200, {
        type: 'file',
        sha: file.sha,
        encoding: 'base64',
        content: Buffer.from(file.content, 'utf8').toString('base64'),
      })
    }
    if (method === 'GET') {
      const children = this.children(path)
      if (children.length === 0) return answer(404, { message: 'Not Found' })
      return answer(
        200,
        children.slice(0, CONTENTS_CAP).map(child => ({
          name: child.name,
          path: `${path}/${child.name}`,
          type: child.type,
          sha: child.sha,
        }))
      )
    }
    const body = JSON.parse(String(init.body)) as {
      message: string
      sha?: string
    }
    if (method === 'DELETE' && file !== undefined && body.sha === file.sha) {
      this.files.delete(path)
      this.commits.push(body.message)
      return answer(200, { content: null })
    }
    return answer(409, { message: 'does not match' })
  }
}

function store(github: FakeGitHub, tool = 'list_snapshots'): GitStore {
  return new GitStore({
    repo: REPO,
    path: DATA_PATH,
    token: 'test-credential',
    tool,
    fetch: github.fetch,
  })
}

async function storeError(promise: Promise<unknown>): Promise<UserStoreError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown
  )
  expect(error).toBeInstanceOf(UserStoreError)
  return error as UserStoreError
}

describe('REQ-MCP-97: the git store lists a folder past the contents API limit', () => {
  it('REQ-MCP-97 lists every snapshot when the folder holds more than 1,000', async () => {
    const github = new FakeGitHub()
    const days = dates(1205)
    github.putSnapshots(days)
    const snapshots = await store(github).listSnapshots()
    expect(snapshots).toHaveLength(1205)
    expect(snapshots.map(snapshot => snapshot.asOfDate)).toEqual(
      [...days].reverse()
    )
    expect(github.treesCalls().length).toBeGreaterThan(0)
  })

  it('REQ-MCP-97 finds the newest snapshot even when it sorts after the first 1,000 names', async () => {
    const github = new FakeGitHub()
    const days = dates(1205)
    github.putSnapshots(days)
    const newest = await store(github, 'get_snapshot').newestSnapshot()
    expect(newest?.asOfDate).toBe(days[days.length - 1])
  })

  it('REQ-MCP-97 lists a folder of exactly 1,000 files through the trees API', async () => {
    const github = new FakeGitHub()
    github.putSnapshots(dates(1000))
    const snapshots = await store(github).listSnapshots()
    expect(snapshots).toHaveLength(1000)
    expect(github.treesCalls()).toHaveLength(1)
  })

  it('REQ-MCP-97 reads the folder tree by the sha the parent listing gives', async () => {
    const github = new FakeGitHub()
    github.putSnapshots(dates(1001))
    await store(github).listSnapshots()
    expect(github.treesCalls()).toEqual([
      `${API}/git/trees/${encodeURIComponent(`tree:${SNAPSHOTS}`)}`,
    ])
  })

  it('REQ-MCP-97 does not call the trees API for a folder under the limit', async () => {
    const github = new FakeGitHub()
    github.putSnapshots(dates(999))
    expect(await store(github).listSnapshots()).toHaveLength(999)
    expect(github.treesCalls()).toEqual([])
  })

  it('REQ-MCP-97 deletes every snapshot of a large folder and keeps files it does not own', async () => {
    const github = new FakeGitHub()
    github.putSnapshots(dates(1100))
    github.put(`${SNAPSHOTS}/notes.txt`, 'mine')
    github.put(`${SNAPSHOTS}/archive/2019-01-01.json`, '{}')
    const report = await store(github, 'delete_user_data').deleteAll()
    expect(report.removed).toHaveLength(1100)
    expect(report.kept).toEqual(['snapshots/archive', 'snapshots/notes.txt'])
    expect(github.commits).toHaveLength(1100)
    expect([...github.files.keys()].sort()).toEqual([
      `${SNAPSHOTS}/archive/2019-01-01.json`,
      `${SNAPSHOTS}/notes.txt`,
    ])
  })
})

describe('REQ-MCP-98: a listing the trees API cannot give in full is an error', () => {
  it('REQ-MCP-98 reports a trees reply cut short instead of a truncated list', async () => {
    const github = new FakeGitHub()
    github.putSnapshots(dates(1100))
    github.truncateTrees = true
    const error = await storeError(store(github).listSnapshots())
    expect(error.message).toContain(`${REPO}/${SNAPSHOTS}`)
    expect(error.message).toContain('1000')
    expect(error.message).toContain('incomplete')
  })

  it('REQ-MCP-98 reports a failed trees request with its status', async () => {
    const github = new FakeGitHub()
    github.putSnapshots(dates(1100))
    github.treesStatus = 403
    const error = await storeError(store(github).listSnapshots())
    expect(error.message).toContain(`${REPO}/${SNAPSHOTS}`)
    expect(error.message).toContain('403')
    expect(error.message).toContain('1000')
  })

  it('REQ-MCP-98 reports a parent folder it cannot read, with its status', async () => {
    const github = new FakeGitHub()
    github.putSnapshots(dates(1100))
    const fetch = github.fetch
    const failParent = async (input: string, init: RequestInit) =>
      input === `${API}/contents/${DATA_PATH}`
        ? new Response('{}', { status: 502 })
        : fetch(input, init)
    const error = await storeError(
      new GitStore({
        repo: REPO,
        path: DATA_PATH,
        token: 'test-credential',
        tool: 'list_snapshots',
        fetch: failParent,
      }).listSnapshots()
    )
    expect(error.message).toContain(`${REPO}/${SNAPSHOTS}`)
    expect(error.message).toContain('502')
    expect(error.message).toContain('1000')
  })

  it('REQ-MCP-98 reports a data folder at the limit, which has no parent tree to read', async () => {
    const github = new FakeGitHub()
    for (let index = 0; index < 1000; index += 1) {
      github.put(`${DATA_PATH}/other-${index}.txt`, 'x')
    }
    const error = await storeError(
      store(github, 'delete_user_data').deleteAll()
    )
    expect(error.message).toContain(`${REPO}/${DATA_PATH}`)
    expect(error.message).toContain('1000')
    expect(error.message).toContain('incomplete')
    expect(github.commits).toEqual([])
  })

  it('REQ-MCP-98 reports a tree entry in an unknown form', async () => {
    const github = new FakeGitHub()
    github.putSnapshots(dates(1100))
    github.treeOverride = [{ sha: 'x' }]
    const error = await storeError(store(github).listSnapshots())
    expect(error.message).toContain(`${REPO}/${SNAPSHOTS}`)
    expect(error.message).toContain('unknown form')
  })

  it('REQ-MCP-98 reports a trees reply with no tree list', async () => {
    const github = new FakeGitHub()
    github.putSnapshots(dates(1100))
    github.treeOverride = 'not a list'
    const error = await storeError(store(github).listSnapshots())
    expect(error.message).toContain(`${REPO}/${SNAPSHOTS}`)
  })
})
