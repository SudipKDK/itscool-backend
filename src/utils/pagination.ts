import { z } from "zod";

export const paginationQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type Pagination = z.infer<typeof paginationQuery>;

export const pageArgs = ({ page, pageSize }: Pagination) => ({ skip: (page - 1) * pageSize, take: pageSize });

export const pageMeta = (total: number, { page, pageSize }: Pagination) => ({
  page,
  pageSize,
  total,
  totalPages: Math.ceil(total / pageSize),
});

export type Paginated<T> = { items: T[]; meta: ReturnType<typeof pageMeta> };
