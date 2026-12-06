import { describe, it, expect } from '@jest/globals';
import { AxiosError, AxiosHeaders } from 'axios';

import logger, { safeLogJson } from '../../utils/logger';

// The QA run (2026-12) saw "Run Code" print "Converting circular structure to JSON":
// codeExecutor logged its AxiosError, the format threw, and that TypeError became the response.
function judge0Failure(): AxiosError {
  const config = {
    headers: new AxiosHeaders({ 'X-RapidAPI-Key': 'secret-rapidapi-key' }),
  };
  const request: Record<string, unknown> = { method: 'POST' };
  const response = {
    status: 401,
    data: { message: 'Invalid API key' },
    request,
    headers: {},
    statusText: 'Unauthorized',
    config,
  };
  request.res = response; // ClientRequest ↔ IncomingMessage, as in Node
  return new AxiosError(
    'Request failed with status code 401',
    'ERR_BAD_REQUEST',
    config as never,
    request,
    response as never
  );
}

describe('logger meta serialisation', () => {
  it('logging an AxiosError does not throw', () => {
    expect(() =>
      logger.error('Code execution error:', judge0Failure())
    ).not.toThrow();
  });

  it('keeps the status and body, drops request config (API keys) and the socket', () => {
    const out = safeLogJson({ ...judge0Failure() });
    expect(out).toContain('"status":401');
    expect(out).toContain('Invalid API key');
    expect(out).not.toContain('secret-rapidapi-key');
    expect(out).not.toContain('"request"');
  });

  it('marks a plain circular reference instead of throwing', () => {
    const a: Record<string, unknown> = { name: 'a' };
    a.self = a;
    expect(safeLogJson(a)).toBe('{"name":"a","self":"[Circular]"}');
  });
});
