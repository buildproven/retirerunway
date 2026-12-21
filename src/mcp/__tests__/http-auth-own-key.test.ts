// own signing key: when the authorization server runs in the same
// deployment (the JWKS URL has the request's origin) and RETIRE_RUNWAY_OAUTH_SIGNING_KEY
// is set, the token check verifies locally and makes no call to /oauth/jwks.
import {
  SignJWT,
  calculateJwkThumbprint,
  exportJWK,
  generateKeyPair,
} from 'jose'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ISSUER_ENV,
  JWKS_URL_ENV,
  OWNER_SUBJECT_ENV,
  authorizeMcpRequest,
} from '../http-auth'

const ORIGIN = 'https://app.example.com'

afterEach(() => vi.unstubAllGlobals())

async function setup(jwksUrl = `${ORIGIN}/oauth/jwks`) {
  const { privateKey, publicKey } = await generateKeyPair('ES256', {
    extractable: true,
  })
  const kid = await calculateJwkThumbprint(await exportJWK(publicKey))
  const env = {
    [ISSUER_ENV]: ORIGIN,
    [JWKS_URL_ENV]: jwksUrl,
    [OWNER_SUBJECT_ENV]: 'owner-1',
    RETIRE_RUNWAY_OAUTH_SIGNING_KEY: JSON.stringify(
      await exportJWK(privateKey)
    ),
  }
  const token = await new SignJWT({ scope: 'mcp', client_id: 'client-1' })
    .setProtectedHeader({ alg: 'ES256', kid, typ: 'at+jwt' })
    .setIssuer(ORIGIN)
    .setAudience(`${ORIGIN}/api/mcp`)
    .setSubject('owner-1')
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey)
  return { env, token }
}

const request = (token: string) =>
  new Request(`${ORIGIN}/api/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  })

describe('own signing key', () => {
  it('accepts the owner token with no fetch of /oauth/jwks', async () => {
    const { env, token } = await setup()
    const fetchSpy = vi.fn(() => Promise.reject(new Error('no fetch expected')))
    vi.stubGlobal('fetch', fetchSpy)
    expect((await authorizeMcpRequest(request(token), env)).ok).toBe(true)
    expect(fetchSpy).not.toHaveBeenCalled()
    const forged = await authorizeMcpRequest(
      request(`${token.slice(0, -4)}AAAA`),
      env
    )
    expect(forged.ok).toBe(false)
    if (!forged.ok) expect(forged.response.status).toBe(401)
  })

  it('uses the remote key set when the JWKS URL is on another origin', async () => {
    const { env, token } = await setup(
      'https://auth.elsewhere.example/oauth/jwks'
    )
    const fetchSpy = vi.fn(() => Promise.reject(new Error('offline')))
    vi.stubGlobal('fetch', fetchSpy)
    expect((await authorizeMcpRequest(request(token), env)).ok).toBe(false)
    expect(fetchSpy).toHaveBeenCalled()
  })
})
