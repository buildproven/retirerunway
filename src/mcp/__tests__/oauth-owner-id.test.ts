// @vitest-environment node
// The owner is matched by numeric GitHub user ID as well as login, so a
// renamed login that changes hands cannot sign in (BUI-2540, REQ-MCP-30).
import { exportJWK, generateKeyPair } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import type { DnsResolver } from '@/lib/ssrf-protection'
import { createOAuthServer } from '../oauth-server'
import type { OAuthServer } from '../oauth-server'

const ISSUER = 'https://rr.example.test'
const OWNER = 'Owner-Login'
const OWNER_ID = 4_815_162
const CLAUDE_REDIRECT = 'https://claude.ai/api/mcp/auth_callback'
const CHALLENGE = 'A'.repeat(43)
const NO_DNS: DnsResolver = {
  async resolve4() {
    throw new Error('ENOTFOUND')
  },
  async resolve6() {
    throw new Error('ENOTFOUND')
  },
}

let baseEnv: Record<string, string>

beforeAll(async () => {
  const pair = await generateKeyPair('ES256', { extractable: true })
  baseEnv = {
    RETIRE_RUNWAY_OAUTH_ISSUER: ISSUER,
    RETIRE_RUNWAY_OAUTH_JWKS_URL: `${ISSUER}/oauth/jwks`,
    RETIRE_RUNWAY_OWNER_SUBJECT: OWNER,
    RETIRE_RUNWAY_OAUTH_SIGNING_KEY: JSON.stringify(
      await exportJWK(pair.privateKey)
    ),
    OWNER_GITHUB_LOGIN: OWNER,
    RETIRE_RUNWAY_GITHUB_OAUTH_CLIENT_ID: 'client-id',
    RETIRE_RUNWAY_GITHUB_OAUTH_CLIENT_SECRET: ['client', 'value'].join('-'),
  }
})

// GitHub, faked: `GET /user` answers with the given profile.
function serverFor(
  profile: Record<string, unknown>,
  extraEnv: Record<string, string> = {}
): OAuthServer {
  return createOAuthServer({
    env: { ...baseEnv, ...extraEnv },
    resolver: NO_DNS,
    fetch: async (input: string) => {
      if (input === 'https://github.com/login/oauth/access_token') {
        return Response.json({ access_token: 'granted' })
      }
      if (input === 'https://api.github.com/user') {
        return Response.json(profile)
      }
      return new Response('not found', { status: 404 })
    },
  })
}

interface Outcome {
  readonly status: number
  readonly code: string | null
  readonly body: string
}

// The owner's browser: register, authorize, then the GitHub callback.
async function signIn(server: OAuthServer): Promise<Outcome> {
  const registered = await server.register(
    new Request(`${ISSUER}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        redirect_uris: [CLAUDE_REDIRECT],
        token_endpoint_auth_method: 'none',
      }),
    })
  )
  const { client_id: clientId } = (await registered.json()) as {
    client_id: string
  }
  const start = await server.authorize(
    new Request(
      `${ISSUER}/oauth/authorize?${new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: CLAUDE_REDIRECT,
        code_challenge: CHALLENGE,
        code_challenge_method: 'S256',
        state: 'client-state',
        resource: `${ISSUER}/api/mcp`,
      })}`
    )
  )
  const github = new URL(start.headers.get('location') ?? '')
  const cookie = (start.headers.get('set-cookie') ?? '').split(';')[0]
  const response = await server.githubCallback(
    new Request(
      `${ISSUER}/oauth/github/callback?${new URLSearchParams({
        code: 'gh-code',
        state: github.searchParams.get('state') ?? '',
      })}`,
      { headers: { cookie } }
    )
  )
  const location = response.headers.get('location')
  return {
    status: response.status,
    code: location === null ? null : new URL(location).searchParams.get('code'),
    body: location === null ? await response.text() : '',
  }
}

describe('REQ-MCP-30: the owner is matched by numeric ID as well as login', () => {
  it('issues a code when the login and the configured ID both match', async () => {
    const outcome = await signIn(
      serverFor(
        { login: OWNER.toLowerCase(), id: OWNER_ID },
        { OWNER_GITHUB_ID: String(OWNER_ID) }
      )
    )
    expect(outcome.status).toBe(302)
    expect(outcome.code).toBeTruthy()
  })

  it('refuses the owner login when it now belongs to another user ID', async () => {
    const outcome = await signIn(
      serverFor(
        { login: OWNER, id: OWNER_ID + 1 },
        { OWNER_GITHUB_ID: String(OWNER_ID) }
      )
    )
    expect(outcome.status).toBe(403)
    expect(outcome.code).toBeNull()
    expect(outcome.body).toContain('serves only its owner')
  })

  it('refuses a profile with no usable ID once an ID is configured', async () => {
    for (const id of [undefined, String(OWNER_ID), null, OWNER_ID + 0.5]) {
      const outcome = await signIn(
        serverFor({ login: OWNER, id }, { OWNER_GITHUB_ID: String(OWNER_ID) })
      )
      expect(outcome.status).toBe(403)
      expect(outcome.code).toBeNull()
    }
  })

  it('refuses the right ID under a different login', async () => {
    const outcome = await signIn(
      serverFor(
        { login: 'someone-else', id: OWNER_ID },
        { OWNER_GITHUB_ID: String(OWNER_ID) }
      )
    )
    expect(outcome.status).toBe(403)
    expect(outcome.code).toBeNull()
  })

  it('fails closed when the configured ID is not a positive integer', async () => {
    for (const bad of [
      'owner-login',
      '-5',
      '0',
      '12.5',
      '1e3',
      '9'.repeat(20),
    ]) {
      const outcome = await signIn(
        serverFor({ login: OWNER, id: OWNER_ID }, { OWNER_GITHUB_ID: bad })
      )
      expect(outcome.status).toBe(500)
      expect(outcome.code).toBeNull()
      expect(outcome.body).toContain('OWNER_GITHUB_ID')
    }
  })

  it('keeps matching by login alone when no ID is configured', async () => {
    const unset: Record<string, string>[] = [
      {},
      { OWNER_GITHUB_ID: '' },
      { OWNER_GITHUB_ID: ' ' },
    ]
    for (const extra of unset) {
      const withId = await signIn(
        serverFor({ login: OWNER, id: OWNER_ID }, extra)
      )
      expect(withId.status).toBe(302)
      expect(withId.code).toBeTruthy()
      const withoutId = await signIn(serverFor({ login: OWNER }, extra))
      expect(withoutId.status).toBe(302)
      expect(withoutId.code).toBeTruthy()
    }
  })

  it('still refuses another login when no ID is configured', async () => {
    const outcome = await signIn(
      serverFor({ login: 'someone-else', id: OWNER_ID })
    )
    expect(outcome.status).toBe(403)
    expect(outcome.code).toBeNull()
  })
})
