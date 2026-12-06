// @vitest-environment node
// MCP Skills extension: the server serves the plugin's own SKILL.md.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport } from '@modelcontextprotocol/server'
import { describe, expect, it, vi } from 'vitest'
import { createPlanServer } from '../server'
import { SKILL_FILE, SKILL_NAME, attachServedSkills } from '../skills'

const skillText = readFileSync(
  resolve(__dirname, '../../..', SKILL_FILE),
  'utf8'
)

async function connect() {
  const server = createPlanServer()
  await attachServedSkills(server)
  const client = new Client({ name: 'test', version: '0.0.0' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  return { client, server }
}

describe('Skills extension', () => {
  it('declares the skills capability', async () => {
    const { client } = await connect()
    const caps = client.getServerCapabilities() as {
      extensions?: Record<string, unknown>
    }
    expect(caps.extensions?.['io.modelcontextprotocol/skills']).toBeDefined()
  })

  it('serves SKILL.md byte for byte as the plugin ships it', async () => {
    const { client } = await connect()
    const uri = `skill://${SKILL_NAME}/SKILL.md`
    const result = await client.readResource({ uri })
    const first = result.contents[0] as { text?: string }
    expect(first.text).toBe(skillText)
    expect(first.text).toMatch(/^---\nname: retire-runway\n/)
  })

  it('keeps the tools beside the skill', async () => {
    const { client } = await connect()
    const { tools } = await client.listTools()
    expect(tools.map(t => t.name)).toContain('get_briefing')
  })

  it('still starts when the skill file cannot be loaded', async () => {
    vi.resetModules()
    const original = process.cwd()
    process.chdir('/')
    try {
      const { attachServedSkills: attach } = await import('../skills')
      const { createPlanServer: create } = await import('../server')
      const server = create()
      const errors: unknown[] = []
      await attach(server, e => errors.push(e))
      expect(errors).toHaveLength(1)
      const client = new Client({ name: 'test', version: '0.0.0' })
      const [a, b] = InMemoryTransport.createLinkedPair()
      await Promise.all([server.connect(a), client.connect(b)])
      expect((await client.listTools()).tools.length).toBeGreaterThan(0)
    } finally {
      process.chdir(original)
    }
  })
})
