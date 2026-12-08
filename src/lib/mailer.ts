import nodemailer, { type Transporter } from "nodemailer";
import { env } from "../config/env.js";
import { logger } from "../config/logger/logger.js";

let transporter: Transporter | null = null;

function getTransporter(): Transporter {
  // No SMTP configured (dev/test): render the message as JSON instead of sending it.
  transporter ??= env.SMTP_URL ? nodemailer.createTransport(env.SMTP_URL) : nodemailer.createTransport({ jsonTransport: true });
  return transporter;
}

/** Without SMTP (dev/test), the last rendered emails are kept here so tests and developers can read them. */
export const unsentMail: { to: string; subject: string; text: string }[] = [];

/** Plain-text only: user-provided names never end up in HTML, so there is nothing to inject. */
export async function sendMail(to: string, subject: string, text: string): Promise<void> {
  const info = await getTransporter().sendMail({ from: env.MAIL_FROM, to, subject, text });
  if (!env.SMTP_URL && env.NODE_ENV !== "production") {
    unsentMail.push({ to, subject, text });
    if (unsentMail.length > 50) unsentMail.shift();
  }
  if (!env.SMTP_URL) logger.info({ to, subject }, "email rendered (SMTP_URL not set, not sent)");
  else logger.debug({ to, messageId: info.messageId }, "email sent");
}
