// @vitest-environment node
// BUI-2542: docs/DESIGN.md describes the Claude plugin (REQ-PLUGIN-1..4), not
// the removed `npm run mcpb` desktop-extension build. The doc must not name a
// build that no longer exists, and what it names for the plugin must exist.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = resolve(__dirname, '..', '..', '..')

function read(path: string): string {
  return readFileSync(resolve(repoRoot, path), 'utf8')
}

const design = read('docs/DESIGN.md')

/** The plugin section: from its heading to the next heading of any level. */
function pluginSection(): string {
  const start = design.search(/^#{2,3} [^\n]*Claude plugin[^\n]*$/m)
  expect(
    start,
    'DESIGN.md has no plugin section heading'
  ).toBeGreaterThanOrEqual(0)
  const rest = design.slice(start)
  const afterHeading = rest.indexOf('\n') + 1
  const next = rest.slice(afterHeading).search(/^#{1,3} /m)
  return next < 0 ? rest : rest.slice(0, afterHeading + next)
}

describe('BUI-2542: DESIGN.md describes the plugin, not the removed mcpb build', () => {
  it('names no removed build step, packer, manifest or pinned dependency as current', () => {
    expect(design).not.toMatch(/npm run mcpb/)
    expect(design).not.toMatch(/pack\.mjs/)
    // REQ-AGENT-2 may appear only as the requirement REQ-PLUGIN-4 replaced.
    for (const line of design.split('\n')) {
      if (/REQ-AGENT-2/.test(line)) expect(line).toMatch(/replaces/)
    }
    expect(design).toMatch(/\.mcpb[^\n]*desktop-extension build is removed/)
    expect(design).not.toMatch(/mcpb (validate|pack)/)
    expect(design).not.toMatch(/pins zod 3/)
  })

  it('agrees with the repo: the removed build is gone from disk and package.json', () => {
    expect(existsSync(resolve(repoRoot, 'src/mcp/pack.mjs'))).toBe(false)
    expect(existsSync(resolve(repoRoot, 'manifest.json'))).toBe(false)
    const packageJson = read('package.json')
    expect(packageJson).not.toMatch(/"mcpb"/)
    expect(packageJson).not.toMatch(/@anthropic-ai\/mcpb/)
  })

  it('has a plugin section that names the manifest, the hosted server and the skill', () => {
    const section = pluginSection()
    expect(section).toMatch(/REQ-PLUGIN-1\.\.4/)
    expect(section).toContain('.claude-plugin/plugin.json')
    expect(section).toContain('.mcp.json')
    expect(section).toContain('https://retire-runway.vercel.app/api/mcp')
    expect(section).toContain('skills/plan/SKILL.md')
  })

  it('names only plugin files that exist, and the URL .mcp.json declares', () => {
    const section = pluginSection()
    for (const file of [
      '.claude-plugin/plugin.json',
      '.mcp.json',
      'skills/plan/SKILL.md',
    ]) {
      expect(section).toContain(file)
      expect(existsSync(resolve(repoRoot, file)), file).toBe(true)
    }
    const config = JSON.parse(read('.mcp.json')) as {
      mcpServers: Record<string, { type: string; url: string }>
    }
    expect(config.mcpServers['retire-runway'].url).toBe(
      'https://retire-runway.vercel.app/api/mcp'
    )
  })

  it('keeps the stdio developer path documented', () => {
    expect(design).toMatch(/`npm run mcp`/)
    expect(existsSync(resolve(repoRoot, 'src/mcp/run.mjs'))).toBe(true)
  })
})
