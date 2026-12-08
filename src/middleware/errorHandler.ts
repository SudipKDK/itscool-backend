import type { ErrorRequestHandler } from 'express';
import createHttpError, { type HttpError } from 'http-errors';
import { Prisma } from '../generated/prisma/client.js';
import { AppError } from '../utils/AppError.js';
import { isSerializationFailure } from '../utils/prismaErrors.js';

/** Translate known Prisma failures into client errors instead of opaque 500s. */
function fromPrisma(err: unknown): HttpError | null {
  if (isSerializationFailure(err)) {
    return createHttpError(409, 'Concurrent update detected, please retry', { details: { code: 'RETRY' } });
  }
  if (!(err instanceof Prisma.PrismaClientKnownRequestError)) return null;
  switch (err.code) {
    case 'P2002':
      return createHttpError(409, 'A record with these values already exists', { details: { code: 'CONFLICT' } });
    case 'P2025':
      return createHttpError(404, 'Record not found', { details: { code: 'NOT_FOUND' } });
    case 'P2003':
      return createHttpError(409, 'This record is referenced by, or references, data that prevents the operation', {
        details: { code: 'CONSTRAINT_VIOLATION' },
      });
    default:
      return null;
  }
}

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const resolved = err instanceof AppError ? err.httpError : (fromPrisma(err) ?? err);

  const httpError = createHttpError.isHttpError(resolved)
    ? resolved
    : createHttpError(500, resolved instanceof Error ? resolved : 'Internal Server Error');

  const status = httpError.status;

  // 5xx are logged loudly with the original error; 4xx are client mistakes, not incidents
  if (status >= 500) req.log?.error({ err }, 'request failed');
  else req.log?.warn({ err: { message: httpError.message, status } }, 'request rejected');

  // Some errors carry required response headers (401 WWW-Authenticate, 405 Allow)
  if (httpError.headers) res.set(httpError.headers);

  const details = httpError.details as { code?: string } | undefined;
  res.status(status).json({
    success: false,
    error: {
      code: details?.code ?? (status >= 500 ? 'INTERNAL_ERROR' : 'ERROR'),
      message: httpError.expose ? httpError.message : 'Internal Server Error',
    },
  });
};
