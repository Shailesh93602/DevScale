// The email queue's log lines must not carry the recipient's address or the
// message body (the verification email's body holds its one-time token).
import { describe, it, expect, beforeEach, jest } from '@jest/globals';

type Handler = (...args: unknown[]) => unknown;
const processors = new Map<string, Handler>();
const listeners = new Map<string, Handler>();
const dlqAdds: unknown[] = [];
const queueAdds: Array<{ data: unknown; opts: unknown }> = [];

jest.mock('bull', () =>
  jest.fn().mockImplementation((...args: unknown[]) => {
    const name = String(args[0]);
    return {
      add: async (data: unknown, opts?: unknown) => {
        if (name === 'email-dlq') dlqAdds.push(data);
        if (name === 'email-queue') queueAdds.push({ data, opts });
      },
      process: (fn: Handler) => processors.set(name, fn),
      on: (event: string, fn: Handler) => listeners.set(`${name}:${event}`, fn),
    };
  })
);

const sendMail = jest.fn<() => Promise<unknown>>();
jest.mock('nodemailer', () => ({
  __esModule: true,
  default: { createTransport: () => ({ sendMail }) },
}));

jest.mock('../../lib/prisma', () => ({
  __esModule: true,
  default: { emailLog: { create: async () => ({}) } },
}));

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
jest.mock('../../utils/logger', () => ({ __esModule: true, default: logger }));

import { sendEmail } from '../../utils/emailService';

const ADDRESS = 'alice.recipient@example.com';
const TOKEN = 'tok_8f2c1e9d';
const jobData = {
  to: ADDRESS,
  subject: 'Verify your email address',
  html: `<a href="https://eduscale.test/verify-email?token=${TOKEN}">Verify</a>`,
};
// What nodemailer raises when the server rejects the recipient.
const rejection = Object.assign(
  new Error(
    `Can't send mail - all recipients were rejected: 550 5.1.1 <${ADDRESS}>: Recipient address rejected`
  ),
  { code: 'EENVELOPE', rejected: [ADDRESS] }
);

function logged(): string {
  return JSON.stringify(
    [logger.info, logger.warn, logger.error].flatMap((fn) => fn.mock.calls),
    (_key, value: unknown) =>
      value instanceof Error
        ? { ...value, message: value.message, stack: value.stack }
        : value
  );
}

describe('email queue logging', () => {
  beforeEach(() => {
    logger.info.mockClear();
    logger.warn.mockClear();
    logger.error.mockClear();
    dlqAdds.length = 0;
  });

  it('the dead-letter processor logs ids and the error, not the address or body', async () => {
    await processors.get('email-dlq')!({
      id: 'dlq-9',
      data: {
        originalJobId: 'job-41',
        data: jobData,
        error: rejection.message,
        attemptsMade: 3,
        failedAt: new Date(0),
      },
    });

    expect(logger.error).toHaveBeenCalled();
    const out = logged();
    expect(out).toContain('job-41');
    expect(out).toContain('Recipient address rejected');
    expect(out).not.toContain(ADDRESS);
    expect(out).not.toContain(TOKEN);
  });

  it('a failed send logs neither the address nor the body', async () => {
    sendMail.mockRejectedValueOnce(rejection);
    await expect(
      processors.get('email-queue')!({ id: 'job-41', data: jobData })
    ).rejects.toBe(rejection);

    const job = {
      id: 'job-41',
      data: jobData,
      attemptsMade: 1,
      opts: { attempts: 3 },
    };
    await listeners.get('email-queue:failed')!(job, rejection);
    await listeners.get('email-queue:failed')!(
      { ...job, attemptsMade: 3 },
      rejection
    );

    expect(dlqAdds).toHaveLength(1);
    // The dead-letter job lives in Redis until someone clears it by hand; it
    // points at the failed job instead of copying the address and the body.
    const dlq = JSON.stringify(dlqAdds);
    expect(dlq).toContain('job-41');
    expect(dlq).not.toContain(ADDRESS);
    expect(dlq).not.toContain(TOKEN);
    const out = logged();
    expect(out).toContain('job-41');
    expect(out).not.toContain(ADDRESS);
    expect(out).not.toContain(TOKEN);
  });

  it('a delivered job is removed from Redis, body and all', async () => {
    queueAdds.length = 0;
    await sendEmail(jobData);
    expect(queueAdds).toHaveLength(1);
    expect(queueAdds[0].opts).toEqual(
      expect.objectContaining({ removeOnComplete: true })
    );
  });
});
