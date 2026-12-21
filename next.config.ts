import type { NextConfig } from 'next'

const ContentSecurityPolicy = `
  default-src 'self';
  script-src 'self';
  style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob: https:;
  font-src 'self' data:;
  connect-src 'self';
  frame-src 'none';
  frame-ancestors 'none';
  form-action 'self';
  base-uri 'self';
  object-src 'none';
  upgrade-insecure-requests;
`
  .replace(/\n/g, ' ')
  .trim()

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // The MCP route serves the plugin's SKILL.md at runtime (Skills extension).
  outputFileTracingIncludes: {
    '/api/mcp': ['./skills/plan/SKILL.md'],
  },
  // The old browser app and its marketing and legal pages are retired: this
  // deployment serves only the MCP endpoint and its OAuth routes. The landing
  // page, terms and privacy notice live on the static site (site/, FR-20,
  // NFR-04), so old links land on the current text.
  async redirects() {
    const site = 'https://retirerunway.buildproven.ai'
    return [
      { source: '/', destination: site, permanent: true },
      { source: '/terms', destination: `${site}/terms`, permanent: true },
      { source: '/privacy', destination: `${site}/#privacy`, permanent: true },
      ...['/about', '/faq', '/features', '/pricing'].map(source => ({
        source,
        destination: site,
        permanent: true,
      })),
    ]
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=31536000; includeSubDomains; preload',
          },
          {
            key: 'Content-Security-Policy',
            value: ContentSecurityPolicy,
          },
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
        ],
      },
    ]
  },
}

export default nextConfig
