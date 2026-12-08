/**
 * Grant or revoke the platform SUPER_ADMIN role. Deliberately a server-side command, never an
 * API: whoever can run this already controls the server, so no web request can escalate privileges.
 *
 *   npm run super-admin -- grant you@example.com     (the account must have registered first)
 *   npm run super-admin -- revoke you@example.com
 *   npm run super-admin -- list
 * In production images use `npm run super-admin:prod -- ...`.
 */
import { prisma } from "../lib/prisma.js";
import { seedSuperAdmin } from "./rbac.seeding.js";
import { SUPER_ADMIN } from "../middleware/auth/requireSuperAdmin.js";

async function main() {
  const [command, rawEmail] = process.argv.slice(2);
  await seedSuperAdmin(); // make sure the global role exists
  const role = await prisma.role.findFirstOrThrow({ where: { schoolId: null, name: SUPER_ADMIN }, select: { id: true } });

  if (command === "list") {
    const holders = await prisma.userRole.findMany({ where: { roleId: role.id }, select: { createdAt: true, user: { select: { email: true } } } });
    console.log(holders.length ? holders.map((h) => `${h.user.email}  (since ${h.createdAt.toISOString().slice(0, 10)})`).join("\n") : "No super admins.");
    return;
  }
  const email = rawEmail?.trim().toLowerCase();
  if ((command !== "grant" && command !== "revoke") || !email) {
    console.error("Usage: npm run super-admin -- grant|revoke <email>   or   npm run super-admin -- list");
    process.exitCode = 2;
    return;
  }
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) {
    console.error(`No account for ${email}. Register it first, then grant.`);
    process.exitCode = 1;
    return;
  }
  if (command === "grant") {
    await prisma.userRole.upsert({ where: { userId_roleId: { userId: user.id, roleId: role.id } }, update: {}, create: { userId: user.id, roleId: role.id, schoolId: null } });
    console.log(`${email} is now a super admin. They see the Platform menu after signing in again.`);
  } else {
    const { count } = await prisma.userRole.deleteMany({ where: { userId: user.id, roleId: role.id } });
    console.log(count ? `${email} is no longer a super admin.` : `${email} was not a super admin.`);
  }
}

main()
  .catch((error: unknown) => {
    console.error("super-admin failed:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
