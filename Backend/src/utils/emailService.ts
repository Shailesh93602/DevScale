import nodemailer from 'nodemailer';
import Queue from 'bull';
import { MAIL_ADDRESS, MAIL_PASSWORD, REDIS_URL } from '../config/index.js';
import logger from './logger.js';
import {
  SMTP_CONNECTION_TIMEOUT_MS,
  SMTP_GREETING_TIMEOUT_MS,
  SMTP_SOCKET_TIMEOUT_MS,
} from './deadlines.js';
import prisma from '../lib/prisma.js';

interface EmailData {
  to: string;
  subject: string;
  html: string;
  attachments?: Array<{
    filename: string;
    path: string;
  }>;
}

// Create email queue and dead-letter queue
const emailQueue = new Queue('email-queue', REDIS_URL);
const emailDLQ = new Queue('email-dlq', REDIS_URL);

// Log lines carry job ids and the error text only: job.data holds the
// recipient and the body (a verification link's token), and an SMTP rejection
// quotes the recipient in its message.
const redactAddresses = (text: string): string =>
  text.replace(/[^\s<>"'@]+@[^\s<>"'@]+/g, '[address]');

// Bounded because this runs inside a Bull processor and holds the worker's
// concurrency slot while it waits: one slow mail server stalls the entire email
// queue behind a single message, and `attempts: 3` makes it do so three times.
// nodemailer sets none of these by default.
const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: MAIL_ADDRESS,
    pass: MAIL_PASSWORD,
  },
  connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
  greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
  socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
});

export const sendEmail = async (data: EmailData): Promise<void> => {
  // Add email to queue
  await emailQueue.add(data, {
    // Bull keeps completed jobs, data included, until told otherwise: every
    // delivered message (address, and a verification link's token) stayed in
    // Redis indefinitely. A failed job is kept for the DLQ review below.
    removeOnComplete: true,
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 1000,
    },
  });
};

// Process email queue
emailQueue.process(async (job) => {
  const { to, subject, html, attachments } = job.data;

  try {
    const info = await transporter.sendMail({
      from: MAIL_ADDRESS,
      to,
      subject,
      html,
      attachments,
    });

    logger.info(`Email sent: ${info.messageId}`);
    await trackEmailDelivery(to, subject, 'delivered');
  } catch (error) {
    logger.error(
      `Error sending email (Job ${job.id}): ${redactAddresses(String((error as Error)?.message ?? error))}`
    );
    await trackEmailDelivery(to, subject, 'failed');
    throw error;
  }
});

// Handle failed jobs and move to DLQ
emailQueue.on('failed', async (job, error) => {
  if (job.attemptsMade >= (job.opts.attempts || 1)) {
    logger.error(
      `Job ${job.id} definitively failed. Moving to DLQ. Error: ${redactAddresses(error.message)}`
    );
    // A pointer to the failed job (still in this queue's failed set), not a
    // second copy of its address and body.
    await emailDLQ.add({
      originalJobId: job.id,
      error: redactAddresses(error.message),
      attemptsMade: job.attemptsMade,
      failedAt: new Date(),
    });
  } else {
    logger.warn(
      `Job ${job.id} failed (${job.attemptsMade} attempts). Retrying... Error: ${redactAddresses(error.message)}`
    );
  }
});

// Process DLQ (just for logging/alerting — manual intervention required)
emailDLQ.process(async (job) => {
  const { originalJobId, error, attemptsMade, failedAt } = job.data;
  logger.error('CRITICAL: Email in Dead-Letter Queue requires review', {
    dlqJobId: job.id,
    originalJobId,
    attemptsMade,
    failedAt,
    error: redactAddresses(String(error)),
  });
  // Optional: Send alert to admin
});

// Track email delivery status
const trackEmailDelivery = async (
  to: string,
  subject: string,
  status: 'delivered' | 'failed'
) => {
  try {
    await prisma.emailLog.create({
      data: {
        recipient: to,
        subject,
        status,
        sent_at: new Date(),
      },
    });
  } catch (error) {
    logger.error('Error tracking email delivery:', error);
  }
};

export const sendVerificationEmail = async (
  to: string,
  token: string
): Promise<void> => {
  const verificationUrl = `${process.env.FRONTEND_URL}/verify-email?token=${token}`;

  const mailOptions: EmailData = {
    to,
    subject: 'Verify your email address',
    html: `
      <h1>Email Verification</h1>
      <p>Please click the link below to verify your email address:</p>
      <a href="${verificationUrl}">Verify Email</a>
      <p>This link will expire in 24 hours.</p>
    `,
  };

  await sendEmail(mailOptions);
};
