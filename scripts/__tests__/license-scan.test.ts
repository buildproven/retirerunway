import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { licenseOf, scan } = require('../license-scan.js')

function writeJson(path: string, data: unknown) {
  writeFileSync(path, JSON.stringify(data))
}

describe('license scan', () => {
  it('reads string, object and array license fields', () => {
    expect(licenseOf({ license: 'MIT' })).toBe('MIT')
    expect(licenseOf({ license: { type: 'ISC' } })).toBe('ISC')
    expect(licenseOf({ licenses: [{ type: 'MIT' }, 'Apache-2.0'] })).toEqual([
      'MIT',
      'Apache-2.0',
    ])
    expect(licenseOf({})).toBe('UNKNOWN')
  })

  it('lists installed lockfile packages and skips root, links, private and missing', () => {
    const root = mkdtempSync(join(tmpdir(), 'license-scan-'))
    writeJson(join(root, 'package-lock.json'), {
      packages: {
        '': { name: 'app' },
        'node_modules/a': {},
        'node_modules/@s/b': {},
        'node_modules/missing': {},
        'node_modules/linked': { link: true },
        'node_modules/priv': {},
      },
    })
    const pkg = (dir: string, data: unknown) => {
      mkdirSync(join(root, dir), { recursive: true })
      writeJson(join(root, dir, 'package.json'), data)
    }
    pkg('node_modules/a', { name: 'a', version: '1.0.0', license: 'MIT' })
    pkg('node_modules/@s/b', {
      name: '@s/b',
      version: '2.0.0',
      license: 'GPL-3.0',
    })
    pkg('node_modules/linked', {
      name: 'linked',
      version: '1.0.0',
      license: 'MIT',
    })
    pkg('node_modules/priv', { name: 'priv', version: '1.0.0', private: true })

    expect(scan(root)).toEqual({
      'a@1.0.0': { licenses: 'MIT' },
      '@s/b@2.0.0': { licenses: 'GPL-3.0' },
    })
  })
})
