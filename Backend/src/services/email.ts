import nodemailer from 'nodemailer';
import logger from '../utils/logger';

interface EmailOptions {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT),
  secure: process.env.SMTP_SECURE === 'true',
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

export async function sendEmail(options: EmailOptions): Promise<void> {
  try {
    await transporter.sendMail({
      from: process.env.SMTP_FROM,
      ...options,
    });
    // No address in the logs: not here, and not via the SMTP error, whose
    // message quotes the recipient on a rejection. The code says what failed.
    logger.info('Email sent successfully', { subject: options.subject });
  } catch (error) {
    const { code, responseCode } = error as {
      code?: string;
      responseCode?: number;
    };
    logger.error('Failed to send email', { code, responseCode });
    throw error;
  }
}
