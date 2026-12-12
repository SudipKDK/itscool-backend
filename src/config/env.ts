import { z } from 'zod';

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(5005),
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']).default('info'),
    CORS_ORIGIN: z
      .string()
      .default('http://localhost:5173')
      .transform((v) => v.split(',').map((o) => o.trim()).filter(Boolean)),
    JWT_SECRET: z.string().min(1, 'JWT_SECRET is required'),
    JWT_REFRESH_SECRET: z.string().min(1, 'JWT_REFRESH_SECRET is required'),
    REDIS_URL: z.string().default('redis://localhost:6379'),
    // Key prefix for BullMQ so environments/test runs sharing one Redis don't collide.
    QUEUE_PREFIX: z.string().regex(/^[\w-]+$/).default('school'),
    // smtp://user:pass@host:port. Unset = emails are rendered but not sent (logged as JSON).
    SMTP_URL: z.string().optional(),
    MAIL_FROM: z.string().default('School Management <no-reply@school.localhost>'),
    // Public origin of the web app, for links in emails (password reset, email verification).
    APP_URL: z.url().default('http://localhost:3000'),
    // Bearer token for GET /api/v1/metrics (Prometheus text). Unset = the endpoint is disabled (404).
    METRICS_TOKEN: z.string().min(24, 'METRICS_TOKEN must be at least 24 characters').optional(),
    // IANA timezone that decides "today" (payments, refunds, reminders, library, attendance).
    SCHOOL_TZ: z
      .string()
      .default('Asia/Kathmandu')
      .refine((tz) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: tz });
          return true;
        } catch {
          return false;
        }
      }, 'SCHOOL_TZ must be an IANA timezone like Asia/Kathmandu'),
    // Number of reverse proxies in front of the app. 0 = trust none, so X-Forwarded-For can't spoof the client IP.
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),
    // S3-compatible document storage. Unset S3_ENDPOINT = AWS S3 itself (credentials from the default chain if keys are unset).
    S3_ENDPOINT: z.url().optional(),
    // Origin browsers use for signed download links, when it differs from S3_ENDPOINT (e.g. an internal Docker hostname).
    S3_PUBLIC_ENDPOINT: z.url().optional(),
    S3_REGION: z.string().default('us-east-1'),
    S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'Invalid bucket name').default('school-documents'),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.NODE_ENV !== 'production') return;
    for (const key of ['JWT_SECRET', 'JWT_REFRESH_SECRET'] as const) {
      if (v[key].length < 32) {
        ctx.addIssue({ code: 'custom', path: [key], message: `${key} must be at least 32 characters in production` });
      }
    }
    // Links in reset/verify emails must reach users, so no silent localhost default in production.
    if (!process.env.APP_URL || !v.APP_URL.startsWith('https://')) {
      ctx.addIssue({ code: 'custom', path: ['APP_URL'], message: 'APP_URL must be set to the https origin of the web app in production' });
    }
    // Providers (SES, SendGrid, Postmark) reject the localhost default sender, and invites need confirmed emails.
    if (!process.env.MAIL_FROM) {
      ctx.addIssue({ code: 'custom', path: ['MAIL_FROM'], message: 'MAIL_FROM must be set to a verified sender address in production' });
    }
    // The API sends reset/verify emails itself and the worker sends notifications: both need SMTP,
    // or emails would be silently dropped.
    if (!v.SMTP_URL) {
      ctx.addIssue({ code: 'custom', path: ['SMTP_URL'], message: 'SMTP_URL must be set in production (API and worker both send email)' });
    }
    if (v.JWT_SECRET === v.JWT_REFRESH_SECRET) {
      ctx.addIssue({ code: 'custom', path: ['JWT_REFRESH_SECRET'], message: 'JWT secrets must differ' });
    }
  });

export type Env = z.infer<typeof schema>;

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment:\n' + z.prettifyError(parsed.error));
  process.exit(1);
}

export const env: Env = parsed.data;
