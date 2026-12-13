// @vitest-environment node
// The hosted entry never falls back to the local folder store (REQ-MCP-103,
// BUI-2424): on Vercel a function has no disk that outlives its request, so
// saved data in ~/.retire-runway would be lost without a word.
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport } from '@modelcontextprotocol/server'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDataStore } from '../git-store'
import { createPlanServer } from '../server'
import { UserStore, UserStoreError } from '../user-store'

const GIT_NAMES = [
  'RETIRE_RUNWAY_DATA_REPO',
  'RETIRE_RUNWAY_DATA_PATH',
  'RETIRE_RUNWAY_GITHUB_APP_ID',
  'RETIRE_RUNWAY_GITHUB_APP_PRIVATE_KEY',
]

function refusal(env: Record<string, string | undefined>): UserStoreError {
  try {
    openDataStore('save_profile', env)
  } catch (error) {
    if (error instanceof UserStoreError) return error
    throw error
  }
  throw new Error('openDataStore returned a store')
}

describe('REQ-MCP-103: openDataStore on a hosted runtime', () => {
  it('REQ-MCP-103 refuses the folder store on Vercel when no data repo variable is set', () => {
    const error = refusal({ VERCEL: '1' })
    expect(error.field).toBe('RETIRE_RUNWAY_DATA_REPO')
    for (const name of GIT_NAMES) expect(error.message).toContain(name)
    expect(error.message).toMatch(/Vercel/)
    expect(error.message).toMatch(/nothing was read or saved/)
  })

  it('REQ-MCP-103 refuses the folder store on Vercel even when a data directory is set', () => {
    const error = refusal({ VERCEL: '1', RETIRE_RUNWAY_DATA_DIR: '/tmp/rr' })
    expect(error.field).toBe('RETIRE_RUNWAY_DATA_REPO')
  })

  it('REQ-MCP-103 still opens the folder store off Vercel, and an empty VERCEL does not count', () => {
    expect(openDataStore('save_profile', {})).toBeInstanceOf(UserStore)
    expect(openDataStore('save_profile', { VERCEL: '' })).toBeInstanceOf(
      UserStore
    )
    expect(openDataStore('save_profile', { VERCEL: undefined })).toBeInstanceOf(
      UserStore
    )
  })

  it('REQ-MCP-103 still opens the repo store on Vercel when every variable is set', () => {
    const store = openDataStore('save_profile', {
      VERCEL: '1',
      RETIRE_RUNWAY_DATA_REPO: 'example-owner/finance-data',
      RETIRE_RUNWAY_DATA_PATH: 'retire-runway',
      RETIRE_RUNWAY_GITHUB_APP_ID: '123',
      RETIRE_RUNWAY_GITHUB_APP_PRIVATE_KEY: 'not-a-real-key',
    })
    expect(store.location).toMatchObject({
      dataRepo: 'example-owner/finance-data',
    })
  })

  it('REQ-MCP-103 keeps the partial-configuration error on Vercel without offering the folder', () => {
    const hosted = refusal({
      VERCEL: '1',
      RETIRE_RUNWAY_DATA_REPO: 'example-owner/finance-data',
    })
    expect(hosted.field).toBe('RETIRE_RUNWAY_DATA_PATH')
    expect(hosted.message).not.toMatch(/local folder/)
    const local = refusal({ RETIRE_RUNWAY_DATA_REPO: 'example-owner/x' })
    expect(local.message).toMatch(/local folder/)
  })
})

describe('REQ-MCP-103: tools on a hosted runtime', () => {
  let root: string
  let client: Client

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'rr-hosted-'))
    vi.stubEnv('VERCEL', '1')
    vi.stubEnv('RETIRE_RUNWAY_DATA_DIR', join(root, 'data'))
    for (const name of GIT_NAMES) vi.stubEnv(name, '')
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair()
    await createPlanServer().connect(serverTransport)
    client = new Client({ name: 'hosted-test', version: '0.0.0' })
    await client.connect(clientTransport)
  })

  afterEach(async () => {
    await client.close()
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  it('REQ-MCP-103 save_profile reports the missing data repo and writes no local file', async () => {
    const result = (await client.callTool({
      name: 'save_profile',
      arguments: {
        profile: {
          currentAge: 56,
          targetRetirementAge: 57,
          annualExpenses: 80_000,
          socialSecurityAge: 67,
          socialSecurityMonthly: 2_500,
          stateTaxRate: 0.05,
          federalTaxBracket: 0.22,
        },
      },
    })) as CallToolResult
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.structuredContent)).toMatch(
      /RETIRE_RUNWAY_DATA_REPO/
    )
    expect(readdirSync(root)).toEqual([])
  })

  it('REQ-MCP-103 get_briefing reports the missing data repo instead of an empty briefing', async () => {
    const result = (await client.callTool({
      name: 'get_briefing',
      arguments: {},
    })) as CallToolResult
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.structuredContent)).toMatch(
      /RETIRE_RUNWAY_DATA_REPO/
    )
  })
})
