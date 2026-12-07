// services/email.ts (the direct SMTP sender) must not log the recipient: not
// on success, and not through the SMTP error, which quotes it on a rejection.
import { describe, it, expect, jest, beforeEach } from '@jest/globals';

const sendMail = jest.fn<() => Promise<unknown>>();
jest.mock('nodemailer', () => ({
  __esModule: true,
  default: { createTransport: () => ({ sendMail }) },
}));
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
jest.mock('../../utils/logger', () => ({ __esModule: true, default: logger }));

import { sendEmail } from '../../services/email';

const ADDRESS = 'bob.recipient@example.com';
const logged = () =>
  JSON.stringify(
    [logger.info, logger.warn, logger.error].flatMap((fn) => fn.mock.calls),
    (_k, v: unknown) =>
      v instanceof Error ? { ...v, message: v.message, stack: v.stack } : v
  );

describe('services/email logging', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('a sent email is logged without its address', async () => {
    sendMail.mockResolvedValueOnce({ messageId: 'm-1' });
    await sendEmail({ to: ADDRESS, subject: 'Alert', text: 'x' });
    expect(logger.info).toHaveBeenCalled();
    expect(logged()).not.toContain(ADDRESS);
  });

  it('a rejected email is logged without its address and still throws', async () => {
    const rejection = Object.assign(
      new Error(`550 5.1.1 <${ADDRESS}>: Recipient address rejected`),
      { code: 'EENVELOPE', responseCode: 550, rejected: [ADDRESS] }
    );
    sendMail.mockRejectedValueOnce(rejection);
    await expect(
      sendEmail({ to: ADDRESS, subject: 'Alert', text: 'x' })
    ).rejects.toBe(rejection);
    const out = logged();
    expect(logger.error).toHaveBeenCalled();
    expect(out).toContain('EENVELOPE');
    expect(out).not.toContain(ADDRESS);
  });
});
