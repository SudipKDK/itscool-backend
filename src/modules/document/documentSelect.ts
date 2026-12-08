import type { Prisma } from "../../generated/prisma/client.js";

/** What clients get for a stored file: never the storage key. Own module so other services can embed it without import cycles. */
export const documentSelect = {
  id: true,
  name: true,
  contentType: true,
  size: true,
  category: true,
  visibleToFamily: true,
  createdAt: true,
  uploadedBy: { select: { email: true } },
} satisfies Prisma.DocumentSelect;

/** Live files only, oldest first: for embedding in assignment and submission responses. */
export const liveDocuments = { where: { deletedAt: null }, select: documentSelect, orderBy: { createdAt: "asc" as const } };
