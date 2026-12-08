import { prisma } from "../lib/prisma.js";
import { seedSuperAdmin, syncRolesForSchool } from "./rbac.seeding.js";

async function main() {
  await seedSuperAdmin();

  const schools = await prisma.school.findMany({ select: { id: true } });
  for (const { id } of schools) {
    await syncRolesForSchool(id);
  }
  console.log(`Seed completed: SUPER_ADMIN ensured, roles synced for ${schools.length} school(s).`);
}

main()
  .catch((error: unknown) => {
    console.error("Seed failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
