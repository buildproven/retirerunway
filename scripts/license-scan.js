#!/usr/bin/env node
'use strict'

// Dependency-free replacement for license-checker: prints
// { "name@version": { licenses } } for every installed, non-private package
// listed in package-lock.json, for scripts/license-audit.js to validate.
const fs = require('node:fs')
const path = require('node:path')

function licenseOf(manifest) {
  if (typeof manifest.license === 'string') return manifest.license
  if (manifest.license && typeof manifest.license.type === 'string') {
    return manifest.license.type
  }
  if (Array.isArray(manifest.licenses)) {
    const types = manifest.licenses
      .map(entry => (typeof entry === 'string' ? entry : entry?.type))
      .filter(Boolean)
    if (types.length === 1) return types[0]
    if (types.length > 1) return types
  }
  return 'UNKNOWN'
}

function scan(root) {
  const lock = JSON.parse(
    fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')
  )
  const result = {}
  for (const [location, entry] of Object.entries(lock.packages || {})) {
    if (!location || entry.link) continue
    const manifestPath = path.join(root, location, 'package.json')
    if (!fs.existsSync(manifestPath)) continue
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    if (manifest.private || !manifest.name || !manifest.version) continue
    result[`${manifest.name}@${manifest.version}`] = {
      licenses: licenseOf(manifest),
    }
  }
  return result
}

if (require.main === module) {
  process.stdout.write(JSON.stringify(scan(process.cwd())))
}

module.exports = { licenseOf, scan }
