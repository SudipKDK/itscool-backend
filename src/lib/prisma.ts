import { PrismaPg } from "@prisma/adapter-pg";
import { setTimeout as sleep } from "node:timers/promises";
import { PrismaClient, type Prisma } from "../generated/prisma/client.js";
import { env } from "../config/env.js";
import { isSerializationFailure } from "../utils/prismaErrors.js";

const adapter = new PrismaPg({ connectionString: env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });

/** Accepts either the root client or an interactive-transaction client. */
export type Db = Prisma.TransactionClient;

/**
 * Run `fn` in a SERIALIZABLE transaction, retrying on serialization conflicts. Use it when
 * a check-then-write must not race (capacity limits, schedule overlaps, last-admin rules).
 */
export async function serializable<T>(fn: (tx: Db) => Promise<T>, attempts = 5, timeout?: number): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await prisma.$transaction(fn, { isolationLevel: "Serializable", ...(timeout && { timeout }) });
    } catch (error) {
      if (i >= attempts || !isSerializationFailure(error)) throw error;
      await sleep(10 * i + Math.random() * 20 * i); // jittered backoff
    }
  }
}

export { prisma };
