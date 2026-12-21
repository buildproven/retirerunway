// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// NFR-07 (BUI-2417): knip reports a package that a file imports but package.json
// does not list. js-yaml (CI workflow tests) was only present as a transitive
// package, so a change in its parent could remove it without any check failing.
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
  it('declares js-yaml as a direct devDependency', () => {
    expect(pkg.devDependencies?.['js-yaml']).toMatch(/^\^\d+\.\d+\.\d+$/)
  })

  it('keeps js-yaml on the same range as its override', () => {
    // npm refuses an install when a direct range conflicts with an override.
    expect(pkg.devDependencies?.['js-yaml']).toBe(pkg.overrides?.['js-yaml'])
  })

  it('records js-yaml in the lockfile root devDependencies', () => {
    expect(lock.packages[''].devDependencies?.['js-yaml']).toBe(
      pkg.devDependencies?.['js-yaml']
    )
  })

  it('has a lockfile entry for js-yaml at a version its range allows', () => {
    expect(lock.packages['node_modules/js-yaml']?.version).toMatch(/^5\./)
  })

  it('lists every package the importing files require', () => {
    for (const file of ciTests) {
      expect(read(file), file).toContain("from 'js-yaml'")
    }
    expect(Object.keys(pkg.devDependencies ?? {})).toContain('js-yaml')
  })
})
