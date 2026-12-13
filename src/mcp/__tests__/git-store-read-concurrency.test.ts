// @vitest-environment node
// The git store reads snapshot files a few at a time, because GitHub's
// secondary rate limit allows at most 100 concurrent requests
// (REQ-MCP-99, BUI-2422).
import { describe, expect, it } from 'vitest'
import { GitStore } from '../git-store'
import { fileText, snapshotFile, snapshotPortfolio } from '../user-store'
import { UserStoreError } from '../user-store'

const REPO = 'example-owner/finance-data'
const API = `https://api.github.com/repos/${REPO}/contents/`
const GITHUB_CONCURRENCY_LIMIT = 100

function snapshotText(asOfDate: string): string {
  const portfolio = snapshotPortfolio({ name: 'Test', accounts: [] }, asOfDate)
  return fileText(snapshotFile(portfolio).value)
}

function days(count: number): string[] {
  const start = Date.UTC(2020, 0, 1)
  return Array.from({ length: count }, (_, index) =>
    new Date(start + index * 86_400_000).toISOString().slice(0, 10)
  )
}

/** A fetch double that counts requests in flight and answers after a tick. */
function tracked(names: readonly string[], failOn?: string) {
  const state = { inFlight: 0, peak: 0, fileReads: 0 }
  const fetch = async (input: string): Promise<Response> => {
    const path = decodeURIComponent(input.slice(API.length))
    if (path !== 'data/snapshots') state.fileReads += 1
    state.inFlight += 1
    state.peak = Math.max(state.peak, state.inFlight)
    await new Promise(resolve => setTimeout(resolve, 1))
    state.inFlight -= 1
    if (path === 'data/snapshots') {
      return Response.json(
        names.map(name => ({ name: `${name}.json`, type: 'file', sha: 'x' }))
      )
    }
    const name = path.slice('data/snapshots/'.length, -'.json'.length)
    if (name === failOn)
      return Response.json({ message: 'boom' }, { status: 500 })
    return Response.json({
      type: 'file',
      sha: 'x',
      encoding: 'base64',
      content: Buffer.from(snapshotText(name)).toString('base64'),
    })
  }
  return { state, fetch }
}

function store(fetch: (input: string) => Promise<Response>): GitStore {
  return new GitStore({
    repo: REPO,
    path: 'data',
    token: 'test-credential',
    tool: 'list_snapshots',
    fetch,
  })
}

describe('REQ-MCP-99: snapshot files are read with bounded concurrency', () => {
  it('REQ-MCP-99 never has more than 100 requests in flight and keeps newest-first order', async () => {
    const names = days(450)
    const { state, fetch } = tracked(names)
    const snapshots = await store(fetch).listSnapshots()
    expect(snapshots.map(snapshot => snapshot.asOfDate)).toEqual(
      [...names].reverse()
    )
    expect(state.peak).toBeLessThan(GITHUB_CONCURRENCY_LIMIT)
    expect(state.peak).toBeGreaterThan(1)
  })

  it('REQ-MCP-99 stops starting reads after one fails and reports it', async () => {
    const names = days(300)
    const { state, fetch } = tracked(names, names[299])
    const error = await store(fetch)
      .listSnapshots()
      .then(
        () => undefined,
        (thrown: unknown) => thrown
      )
    expect(error).toBeInstanceOf(UserStoreError)
    expect((error as UserStoreError).message).toContain('500')
    expect(state.fileReads).toBeLessThan(300)
  })

  it('REQ-MCP-99 returns an empty list for an empty folder', async () => {
    const { fetch } = tracked([])
    expect(await store(fetch).listSnapshots()).toEqual([])
  })
})
