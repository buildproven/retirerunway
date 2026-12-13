// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// NFR-07 (BUI-2269): the publish job takes its runner from the repo variable
// CI_RUNS_ON, like every other workflow here, and falls back to ubuntu-latest
// when the variable is unset. A hard-coded or other-variable runner keeps the
// job on GitHub-hosted minutes after the org's Actions budget is spent.
//
// scripts/export-public.js leaves both the publish workflow and .public-export/
// out of the open-source copy, so the suite runs only where .public-export/
// exists (the private repo). There a missing workflow still fails loudly.
const root = resolve(__dirname, '..')
const isPrivateRepo = existsSync(resolve(root, '.public-export/denylist.txt'))
const workflowPath = resolve(root, '.github/workflows/publish-public.yml')
const text = isPrivateRepo ? readFileSync(workflowPath, 'utf8') : ''

function publishRunsOn() {
  const lines = text.split('\n')
  const jobStart = lines.findIndex(line => /^ {2}publish:\s*$/.test(line))
  expect(jobStart).toBeGreaterThanOrEqual(0)
  for (let i = jobStart + 1; i < lines.length; i++) {
    // The job block ends at the next line indented two spaces or less.
    if (/^ {0,2}\S/.test(lines[i])) break
    const match = lines[i].match(/^ {4}runs-on:\s*(.+?)\s*$/)
    if (match) return match[1]
  }
  throw new Error('publish job has no runs-on')
}

describe.runIf(isPrivateRepo)('NFR-07 publish-public runner selection', () => {
  it('reads the runner from vars.CI_RUNS_ON with an ubuntu-latest fallback', () => {
    expect(publishRunsOn()).toBe(
      `\${{ fromJSON(vars.CI_RUNS_ON || '"ubuntu-latest"') }}`
    )
  })

  // DEPLOY_RUNS_ON stays in use: deploy.yml still picks its runner from it.
  it('does not read the Deploy job variable DEPLOY_RUNS_ON', () => {
    expect(text).not.toMatch(/DEPLOY_RUNS_ON/)
  })

  it('has a single runs-on line, so no other job can stay hard-coded', () => {
    expect(text.match(/^\s*runs-on:/gm)).toHaveLength(1)
  })
})
