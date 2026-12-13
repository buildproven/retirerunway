// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// NFR-07 (BUI-2417): knip reports a package that a file imports but package.json
// does not list. js-yaml (CI workflow tests) and @next/env (production-readiness
// script) were only present as transitive packages, so a change in their parent
// could remove them without any check failing.
const root = resolve(__dirname, '../../..')
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8')

type Manifest = {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  overrides?: Record<string, string>
}

const pkg = JSON.parse(read('package.json')) as Manifest
const lock = JSON.parse(read('package-lock.json')) as {
  packages: Record<string, Manifest & { dev?: boolean; version?: string }>
}

const ciTests = [
  'tests/unit/ci/summary-gate.test.ts',
  'tests/unit/ci/install-budget-message.test.ts',
  'tests/unit/ci/security-no-install.test.ts',
  'tests/unit/ci/audit-report-no-install.test.ts',
  'tests/unit/ci/workflow-actionlint.test.ts',
]

describe('NFR-07 direct devDependencies for imported tooling packages', () => {
  it.each(['js-yaml', '@next/env'])(
    'declares %s as a direct devDependency',
    name => {
      expect(pkg.devDependencies?.[name]).toMatch(/^\^\d+\.\d+\.\d+$/)
    }
  )

  it('keeps js-yaml on the same range as its override', () => {
    // npm refuses an install when a direct range conflicts with an override.
    expect(pkg.devDependencies?.['js-yaml']).toBe(pkg.overrides?.['js-yaml'])
  })

  it('keeps @next/env on the range that next depends on', () => {
    const nextRange = pkg.dependencies?.next
    const envRange = pkg.devDependencies?.['@next/env']
    expect(nextRange).toBeDefined()
    expect(envRange).toBe(nextRange)
  })

  it('records both packages in the lockfile root devDependencies', () => {
    const rootEntry = lock.packages['']
    expect(rootEntry.devDependencies?.['js-yaml']).toBe(
      pkg.devDependencies?.['js-yaml']
    )
    expect(rootEntry.devDependencies?.['@next/env']).toBe(
      pkg.devDependencies?.['@next/env']
    )
  })

  it('has a lockfile package entry for each, at a version its range allows', () => {
    const versionOf = (name: string): string | undefined =>
      lock.packages[`node_modules/${name}`]?.version
    const jsYaml = versionOf('js-yaml')
    const nextEnv = versionOf('@next/env')
    expect(jsYaml).toMatch(/^5\./)
    expect(nextEnv).toMatch(/^16\./)
  })

  it('does not mark @next/env dev-only, because next needs it at runtime', () => {
    expect(lock.packages['node_modules/@next/env']?.dev).toBeUndefined()
  })

  it('lists every package the importing files require', () => {
    const declared = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ])
    for (const file of ciTests) {
      expect(read(file), file).toContain("from 'js-yaml'")
    }
    expect(read('scripts/production-readiness.js')).toContain(
      "require('@next/env')"
    )
    expect(declared.has('js-yaml')).toBe(true)
    expect(declared.has('@next/env')).toBe(true)
  })
})
