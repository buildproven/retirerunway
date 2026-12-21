import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import nextConfig from '../../../next.config'

const root = resolve(import.meta.dirname, '../../..')
const read = (path: string) => readFileSync(resolve(root, path), 'utf8')
const text = (path: string) => read(path).replace(/\s+/g, ' ')

describe('legal pages (FR-20, NFR-04)', () => {
  it('the terms page names the publisher and carries every protective clause', () => {
    const terms = text('site/terms.html')
    for (const clause of [
      'Vibe Build Lab LLC',
      'not a registered investment adviser',
      'does not create an advisory, fiduciary or professional relationship',
      'Nothing here is an offer or a solicitation',
      'hypothetical',
      'It is not us telling you to buy or sell anything',
      'never places, approves or submits a trade',
      'past returns do not predict future ones',
      'an AI can misread or misstate a result',
      'You are responsible for the figures you enter',
      '"as is" and "as available"',
      'our total liability is limited to US$100',
      'You agree to indemnify',
      'State of Illinois',
      'licensed professional',
    ]) {
      expect(terms).toContain(clause)
    }
  })

  it('the landing page links the terms from the nav, the hero and the footer', () => {
    const index = read('site/index.html')
    expect(index.match(/href="terms"/g)?.length ?? 0).toBeGreaterThanOrEqual(3)
    expect(text('site/index.html')).toContain('Vibe Build Lab LLC')
  })

  it('the app redirects the retired legal and marketing pages to the site', async () => {
    const redirects = await nextConfig.redirects!()
    const to = Object.fromEntries(redirects.map(r => [r.source, r.destination]))
    expect(to['/terms']).toBe('https://retirerunway.buildproven.ai/terms')
    expect(to['/privacy']).toBe('https://retirerunway.buildproven.ai/#privacy')
    for (const path of ['/about', '/faq', '/features', '/pricing']) {
      expect(to[path]).toBe('https://retirerunway.buildproven.ai')
    }
  })

  it('the in-app footer names the publisher and links the terms', () => {
    const footer = text('src/components/financial-disclaimer.tsx')
    expect(footer).toContain('Vibe Build Lab LLC')
    expect(footer).toContain('https://retirerunway.buildproven.ai/terms')
    expect(footer).not.toContain('FDIC')
  })
})
