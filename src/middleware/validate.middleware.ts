import type { Request, Response, NextFunction } from 'express';
import type { ZodType } from 'zod';
import { AppError } from '../utils/AppError.js';

type Parsed = { body?: unknown; query?: unknown; params?: unknown };

/**
 * Validates body/query/params against a Zod schema and REPLACES them with the parsed
 * output, so transforms/defaults apply and unknown keys are stripped (no mass assignment).
 */
export const validate =
  (schema: ZodType) =>
  async (req: Request, _res: Response, next: NextFunction) => {
    const result = await schema.safeParseAsync({
      body: req.body,
      query: req.query,
      params: req.params,
    });

    if (!result.success) {
      const message = result.error.issues
        .map((e) => (e.path.length ? `${e.path.join('.')}: ${e.message}` : e.message))
        .join(', ');
      return next(new AppError('VALIDATION_ERROR', message, 400));
    }

    const { body, query, params } = result.data as Parsed;
    if (body !== undefined) req.body = body;
    if (params !== undefined) req.params = params as Request['params'];
    // Express 5 exposes req.query as a getter; shadow it with the parsed value.
    if (query !== undefined) {
      Object.defineProperty(req, 'query', { value: query, writable: true, configurable: true, enumerable: true });
    }
    next();
  };
