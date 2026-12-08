/**
 * Platform plans and the modules a school can have. The catalogue lives here; which plan and modules a
 * school has is a SchoolSubscription row, set by super admins. A school without one has every module.
 */

/** Monthly price in paisa, like every amount in the app. */
export const PLANS = [
  { id: "starter", name: "Starter", pricePerMonth: 0, studentLimit: 150, blurb: "Attendance, students and notices for small schools" },
  { id: "standard", name: "Standard", pricePerMonth: 500_000, studentLimit: 1000, blurb: "Adds exams, report cards, homework and fees" },
  { id: "premium", name: "Premium", pricePerMonth: 1_500_000, studentLimit: null, blurb: "Everything, with no student limit and priority support" },
] as const;
export type PlanId = (typeof PLANS)[number]["id"];
export const PLAN_IDS = PLANS.map((p) => p.id) as [PlanId, ...PlanId[]];

/** Core modules are always on; the rest can be switched off per school. */
export const MODULES = [
  { id: "attendance", name: "Attendance", core: true },
  { id: "students", name: "Students and guardians", core: true },
  { id: "exams", name: "Exams and report cards", core: false },
  { id: "homework", name: "Homework", core: false },
  { id: "fees", name: "Fees", core: false },
  { id: "library", name: "Library", core: false },
  { id: "transport", name: "Transport", core: false },
] as const;
export type ModuleId = (typeof MODULES)[number]["id"];
export const MODULE_IDS = MODULES.map((m) => m.id) as [ModuleId, ...ModuleId[]];
export const CORE_MODULES: ModuleId[] = MODULES.filter((m) => m.core).map((m) => m.id);
export const ALL_MODULES: ModuleId[] = [...MODULE_IDS];

/** Modules suggested when a super admin first puts a school on a plan. */
export const DEFAULT_MODULES: ModuleId[] = ["attendance", "students", "exams", "homework", "fees"];
