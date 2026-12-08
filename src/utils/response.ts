import type { Response } from "express";

/** Standard success envelope: { success: true, data, meta? }. Errors use { success: false, error }. */
export function send(res: Response, data: unknown, status = 200, meta?: Record<string, unknown>): void {
  res.status(status).json(meta ? { success: true, data, meta } : { success: true, data });
}
