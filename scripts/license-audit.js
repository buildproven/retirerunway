#!/usr/bin/env node
'use strict'

const fs = require('node:fs')

const APPROVED_LICENSES = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'CC-BY-3.0',
  'CC-BY-4.0',
  'Unlicense',
  'Python-2.0',
  'MPL-2.0',
])

const APPROVED_SHARP_LIBVIPS =
  /^@img\/sharp-libvips-(darwin|linux|win32)-(arm64|x64)(?:-(gnu|musl))?$/
const APPROVED_SHARP_LICENSE = 'LGPL-3.0-or-later'
const APPROVED_PACKAGE_LICENSES = new Map([
  ['@csstools/color-helpers', new Set(['MIT-0'])],
  ['@csstools/css-syntax-patches-for-csstree', new Set(['MIT-0'])],
  ['@csstools/selector-specificity', new Set(['MIT-0'])],
  ['postal-mime', new Set(['MIT-0'])],
  ['json-schema', new Set(['AFL-2.1'])],
])

function packageName(packageReference) {
  const versionSeparator = packageReference.lastIndexOf('@')
  return versionSeparator > 0
    ? packageReference.slice(0, versionSeparator)
    : packageReference
}

function normalizeLicenses(value) {
  return Array.isArray(value) ? value : [value]
}

function tokenizeExpression(value) {
  return value.match(/\(|\)|[^\s()]+/g) || []
}

// Evaluates an SPDX license expression: `AND` binds tighter than `OR`,
// parentheses group. `isApproved(identifier)` decides one license. Returns
// false for a malformed expression (fail closed).
function evaluateLicenseExpression(value, isApproved) {
  if (typeof value !== 'string') return false
  const tokens = tokenizeExpression(value)
  if (tokens.length === 0) return false

  let position = 0
  const isOperator = token => token === 'OR' || token === 'AND'
  const fail = () => {
    throw new SyntaxError('malformed license expression')
  }

  function parseOr() {
    let result = parseAnd()
    while (tokens[position] === 'OR') {
      position += 1
      const right = parseAnd()
      result = result || right
    }
    return result
  }

  function parseAnd() {
    let result = parsePrimary()
    while (tokens[position] === 'AND') {
      position += 1
      const right = parsePrimary()
      result = result && right
    }
    return result
  }

  function parsePrimary() {
    const token = tokens[position]
    if (token === undefined || token === ')' || isOperator(token)) fail()
    position += 1
    if (token === '(') {
      const inner = parseOr()
      if (tokens[position] !== ')') fail()
      position += 1
      return inner
    }
    return isApproved(token)
  }

  try {
    const result = parseOr()
    if (position !== tokens.length) fail()
    return result
  } catch (error) {
    if (error instanceof SyntaxError) return false
    throw error
  }
}

function isAllowed(packageReference, licenseValue) {
  const name = packageName(packageReference)
  const licenseExpressions = normalizeLicenses(licenseValue)
  if (licenseExpressions.length === 0) return false

  const isApproved = license => {
    if (APPROVED_LICENSES.has(license)) return true
    if (APPROVED_PACKAGE_LICENSES.get(name)?.has(license)) return true
    return (
      license === APPROVED_SHARP_LICENSE && APPROVED_SHARP_LIBVIPS.test(name)
    )
  }

  return licenseExpressions.every(licenseExpression =>
    evaluateLicenseExpression(licenseExpression, isApproved)
  )
}

function validateLicenses(data) {
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    Object.keys(data).length === 0
  ) {
    throw new Error('license scan returned no package license metadata')
  }

  const violations = Object.entries(data)
    .filter(
      ([packageReference, info]) => !isAllowed(packageReference, info.licenses)
    )
    .map(([packageReference, info]) => `${packageReference} (${info.licenses})`)

  if (violations.length > 0) {
    throw new Error(`Disallowed package licenses: ${violations.join(', ')}`)
  }

  return { packageCount: Object.keys(data).length }
}

function main() {
  let data
  try {
    data = JSON.parse(fs.readFileSync(0, 'utf8'))
  } catch (error) {
    throw new Error(`license scan did not return valid JSON: ${error.message}`)
  }

  const result = validateLicenses(data)
  console.log(`License audit passed for ${result.packageCount} packages`)
}

if (require.main === module) {
  try {
    main()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

module.exports = { packageName, validateLicenses }
