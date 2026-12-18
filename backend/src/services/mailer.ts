import nodemailer, { Transporter } from 'nodemailer';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

let transporter: Transporter | null = null;

function getTransporter(): Transporter | null {
  if (!env.ENABLE_EMAIL) return null;
  if (!transporter) {
    if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS) {
      transporter = nodemailer.createTransport({
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        secure: env.SMTP_PORT === 465,
        auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
      });
    } else {
      // Safe local/dev fallback transport that captures emails without failing
      transporter = nodemailer.createTransport({ jsonTransport: true });
    }
  }
  return transporter;
}

export interface EmailMessage {
  to: string | string[];
  subject: string;
  text: string;
  html?: string;
  attachments?: Array<{ filename: string; content: Buffer | string; contentType?: string }>;
}

export async function sendEmail(msg: EmailMessage): Promise<boolean> {
  const tx = getTransporter();
  if (!tx) {
    logger.info({ to: msg.to, subject: msg.subject }, 'Email disabled (ENABLE_EMAIL=false); skipped send');
    return false;
  }
  try {
    await tx.sendMail({
      from: env.SMTP_FROM,
      to: msg.to,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
      attachments: msg.attachments,
    });
    return true;
  } catch (err) {
    logger.error({ err, subject: msg.subject }, 'Failed to send email');
    return false;
  }
}

export async function sendSmsOrWhatsApp(phone: string | null | undefined, body: string): Promise<boolean> {
  if (!env.ENABLE_TWILIO || !phone || !env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN || !env.TWILIO_FROM) {
    logger.debug({ hasPhone: Boolean(phone), enabled: env.ENABLE_TWILIO }, 'Twilio hook skipped');
    return false;
  }
  try {
    const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(env.TWILIO_ACCOUNT_SID)}/Messages.json`;
    const auth = Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64');
    const params = new URLSearchParams({
      From: env.TWILIO_FROM,
      To: phone,
      Body: body,
    });
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });
    if (!res.ok) {
      logger.warn({ status: res.status }, 'Twilio API returned non-2xx');
      return false;
    }
    return true;
  } catch (err) {
    logger.error({ err }, 'Twilio notification failed');
    return false;
  }
}
