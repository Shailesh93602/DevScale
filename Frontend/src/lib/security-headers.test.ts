import { describe, it, expect } from 'vitest';
import { securityHeaders } from './security-headers.mjs';

// Asserts on the config Next loads: a list nobody wires into headers() protects nothing.
describe('frontend security headers', () => {
  const byKey = Object.fromEntries(
    securityHeaders.map((h) => [h.key.toLowerCase(), h.value]),
  );

  it('forbids framing, sniffing and full-URL referrers', () => {
    expect(byKey['x-content-type-options']).toBe('nosniff');
    expect(byKey['x-frame-options']).toBe('DENY');
    expect(byKey['content-security-policy']).toMatch(/frame-ancestors 'none'/);
    expect(byKey['referrer-policy']).toBe('strict-origin-when-cross-origin');
  });

  it('carries no CSP directive that governs loading', () => {
    expect(byKey['content-security-policy']).not.toMatch(
      /(default|script|style|connect|img|font|form-action)(-src)?\s/,
    );
  });

  it('is served on every path by the loaded next.config', async () => {
    const configPath: string = '../../next.config.mjs';
    const config = (await import(configPath)).default as {
      headers?: () => Promise<
        { source: string; headers: { key: string; value: string }[] }[]
      >;
    };
    expect(typeof config.headers).toBe('function');
    const routes = await config.headers!();
    const all = routes.find((r) => r.source === '/:path*');
    expect(all, 'no catch-all headers route').toBeDefined();
    const served = all!.headers.map((h) => h.key.toLowerCase());
    for (const key of Object.keys(byKey)) expect(served).toContain(key);
  });
});
