// @vitest-environment node
// The hosted MCP endpoint caps requests per client address before it checks
// the token, so a flood of bad tokens cannot cost a JWKS-backed verify per
// request (REQ-MCP-102, BUI-2425).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DELETE, GET, POST } from '@/app/api/mcp/route'
import { clearRateLimits, RATE_LIMIT_CONFIGS } from '@/lib/rate-limiter'

const authorizeMcpRequest = vi.hoisted(() => vi.fn())

vi.mock('@/mcp/http-auth', () => ({ authorizeMcpRequest }))

const MCP_URL = 'https://rr.example.test/api/mcp'
const LIMIT = RATE_LIMIT_CONFIGS.api.maxRequests

function call(method: 'GET' | 'POST' | 'DELETE', address: string): Request {
  return new Request(MCP_URL, {
    method,
    headers: { 'x-forwarded-for': address },
  })
}

function handlerFor(method: 'GET' | 'POST' | 'DELETE') {
  return { GET, POST, DELETE }[method]
}

beforeEach(() => {
  clearRateLimits()
  authorizeMcpRequest.mockReset()
  authorizeMcpRequest.mockResolvedValue({
    ok: false,
    response: new Response('no token', { status: 401 }),
  })
})

afterEach(() => {
  clearRateLimits()
})

describe('hosted MCP endpoint rate limit', () => {
  it('REQ-MCP-102: requests within the limit still reach the token check and keep its answer', async () => {
    const response = await POST(call('POST', '203.0.113.1'))
    expect(authorizeMcpRequest).toHaveBeenCalledTimes(1)
    expect(response.status).toBe(401)
    expect(await response.text()).toBe('no token')
    expect(response.headers.get('X-RateLimit-Remaining')).toBe(
      String(LIMIT - 1)
    )
  })

  it('REQ-MCP-102: past the limit the endpoint answers 429 with Retry-After and runs no token check', async () => {
    for (let i = 0; i < LIMIT; i++) {
      const response = await POST(call('POST', '203.0.113.2'))
      expect(response.status).toBe(401)
    }
    expect(authorizeMcpRequest).toHaveBeenCalledTimes(LIMIT)

    const limited = await POST(call('POST', '203.0.113.2'))
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(authorizeMcpRequest).toHaveBeenCalledTimes(LIMIT)
  })

  it.each(['GET', 'POST', 'DELETE'] as const)(
    'REQ-MCP-102: %s is limited too, and all methods share one budget',
    async method => {
      for (let i = 0; i < LIMIT - 1; i++) {
        await POST(call('POST', '203.0.113.3'))
      }
      expect(
        (await handlerFor(method)(call(method, '203.0.113.3'))).status
      ).toBe(401)
      expect(
        (await handlerFor(method)(call(method, '203.0.113.3'))).status
      ).toBe(429)
    }
  )

  it('REQ-MCP-102: one address over the limit does not block another address', async () => {
    for (let i = 0; i <= LIMIT; i++) {
      await POST(call('POST', '203.0.113.4'))
    }
    expect((await POST(call('POST', '203.0.113.4'))).status).toBe(429)
    expect((await POST(call('POST', '203.0.113.5'))).status).toBe(401)
  })

  it('REQ-MCP-102: the window slides, so the endpoint serves again after it passes', async () => {
    vi.useFakeTimers()
    try {
      for (let i = 0; i < LIMIT; i++) {
        await POST(call('POST', '203.0.113.7'))
      }
      expect((await POST(call('POST', '203.0.113.7'))).status).toBe(429)

      vi.advanceTimersByTime(RATE_LIMIT_CONFIGS.api.windowMs + 1)
      expect((await POST(call('POST', '203.0.113.7'))).status).toBe(401)
    } finally {
      vi.useRealTimers()
    }
  })
})
