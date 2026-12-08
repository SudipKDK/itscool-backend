import { AsyncLocalStorage } from "node:async_hooks";
import type { RequestHandler } from "express";

/** Per-request data that services need without receiving `req` (e.g. the audit actor). */
export type RequestContext = {
  userId?: string;
  ipAddress?: string;
  userAgent?: string;
};

const storage = new AsyncLocalStorage<RequestContext>();

export const requestContext: RequestHandler = (req, _res, next) => {
  storage.run(
    { ipAddress: req.ip, userAgent: req.get("user-agent")?.slice(0, 512) },
    next
  );
};

export function getRequestContext(): RequestContext {
  return storage.getStore() ?? {};
}

/** Called by requireAuth once the user is known. */
export function setContextUser(userId: string): void {
  const store = storage.getStore();
  if (store) store.userId = userId;
}
