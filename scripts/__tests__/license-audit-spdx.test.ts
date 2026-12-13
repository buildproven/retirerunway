import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

// NFR-07: the license audit reads an SPDX expression with its real meaning.
// "A OR B" passes when either side is approved; "A AND B" needs both.
const script = 'scripts/license-audit.js'

function runAudit(data: Record<string, unknown>) {
  return spawnSync(process.execPath, [script], {
    cwd: process.cwd(),
    encoding: 'utf8',
    input: JSON.stringify(data),
  })
}

function auditOne(licenses: unknown) {
  return runAudit({ 'some-package@1.0.0': { licenses } })
}

describe('license audit SPDX expressions (NFR-07)', () => {
  it('allows an OR expression when one side is approved', () => {
    const result = runAudit({
      'node-forge@1.4.2': { licenses: '(BSD-3-Clause OR GPL-2.0)' },
    })

    expect(result.status).toBe(0)
  })

  it('allows an OR expression without parentheses', () => {
    expect(auditOne('GPL-2.0 OR MIT').status).toBe(0)
  })

  it('rejects an OR expression when no side is approved', () => {
    const result = auditOne('(GPL-2.0 OR GPL-3.0-only)')

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('some-package@1.0.0')
  })

  it('rejects an AND expression when one side is not approved', () => {
    expect(auditOne('(MIT AND GPL-3.0-only)').status).toBe(1)
  })

  it('allows an AND expression when both sides are approved', () => {
    expect(auditOne('(MIT AND BSD-3-Clause)').status).toBe(0)
  })

  it('binds AND tighter than OR', () => {
    // MIT OR (GPL AND GPL): the OR side MIT is approved.
    expect(auditOne('MIT OR GPL-2.0 AND GPL-3.0-only').status).toBe(0)
    // (GPL OR GPL) AND MIT is not the same as GPL OR (GPL AND MIT).
    expect(auditOne('(GPL-2.0 OR GPL-3.0-only) AND MIT').status).toBe(1)
    // GPL OR (MIT AND GPL): neither OR side passes.
    expect(auditOne('GPL-2.0 OR MIT AND GPL-3.0-only').status).toBe(1)
  })

  it('handles nested parentheses', () => {
    expect(
      auditOne('((GPL-2.0 OR MIT) AND (ISC OR GPL-3.0-only))').status
    ).toBe(0)
    expect(
      auditOne('((GPL-2.0 OR GPL-3.0-only) AND (ISC OR MIT))').status
    ).toBe(1)
  })

  it('still applies a package-specific exception inside an OR', () => {
    const result = runAudit({
      'json-schema@0.4.0': { licenses: '(AFL-2.1 OR GPL-3.0-only)' },
      'other-package@1.0.0': { licenses: '(AFL-2.1 OR GPL-3.0-only)' },
    })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('other-package@1.0.0')
    expect(result.stderr).not.toContain('json-schema@0.4.0')
  })

  it('requires every entry when the scanner returns an array', () => {
    expect(auditOne(['MIT', 'ISC']).status).toBe(0)
    expect(auditOne(['MIT', 'GPL-3.0-only']).status).toBe(1)
  })

  it.each([
    ['trailing operator', 'MIT OR'],
    ['leading operator', 'OR MIT'],
    ['doubled operator', 'MIT OR OR ISC'],
    ['unclosed parenthesis', '(MIT OR ISC'],
    ['unopened parenthesis', 'MIT OR ISC)'],
    ['empty parentheses', '()'],
    ['missing operator', 'MIT ISC'],
  ])('rejects a malformed expression: %s', (_description, licenses) => {
    const result = auditOne(licenses)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('some-package@1.0.0')
  })
})
