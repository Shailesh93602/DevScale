import { describe, it, expect, jest } from '@jest/globals';

// A rejected Judge0 key must not answer 401: the frontend reads any 401 as an expired session.
type Fn = (...args: unknown[]) => Promise<unknown>;
const post = jest.fn<Fn>(async () => {
  throw Object.assign(new Error('Request failed with status code 401'), {
    isAxiosError: true,
    response: { status: 401, data: { message: 'Invalid API key' } },
  });
});
jest.mock('axios', () => ({
  __esModule: true,
  default: {
    post: (...a: unknown[]) => post(...a),
    get: jest.fn(),
    isAxiosError: (e: { isAxiosError?: boolean }) => e?.isAxiosError === true,
  },
}));

import { executeCode } from '../../utils/codeExecutor';

describe('executeCode when the Judge0 key is rejected', () => {
  it('answers 503 with a user-facing message, never 401', async () => {
    const err = (await executeCode({
      code: 'x',
      language: 'python',
      input: '',
    }).catch((e: unknown) => e)) as {
      statusCode?: number;
      status?: number;
      message: string;
    };
    expect(err.statusCode ?? err.status).toBe(503);
    expect(err.message).not.toMatch(/\.env/);
  });
});
