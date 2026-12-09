export const PERMISSION_CATALOG = {
  school: ["read", "update"],
  user: ["read", "list", "create", "update", "delete"], // school membership
  student: ["read", "list", "create", "update", "delete"],
  // list: see the applications pipeline (admins; teachers hold student.list for rosters, not this).
  // Changing applications needs student.create.
  admission: ["list"],
  teacher: ["read", "list", "create", "update", "delete"],
  guardian: ["read", "list", "create", "update", "delete"],
  enrollment: ["read", "list", "create", "update"],
  attendance: ["read", "list", "create", "update", "report"], // report: school-wide summaries (admins)
  grade: ["read", "list", "create", "update", "publish"], // exam marks/results; publish: exams, scale, publishing (admins)
  // read: a student's statement (guardians, own children). list: invoices and reports. create: categories,
  // price lists, invoices. update: adjustments, voiding. collect: record payments. refund: refunds.
  fee: ["read", "list", "create", "update", "collect", "refund"],
  announcement: ["read", "list", "create", "update", "delete"],
  // create/update/delete: own class subjects only, unless manage (admins). submit: students, own work.
  assignment: ["read", "list", "create", "update", "delete", "submit", "manage"],
  classroom: ["read", "list", "create", "update", "delete"], // grade levels, sections, rooms, periods, class subjects
  subject: ["read", "list", "create", "update", "delete"],
  academicYear: ["read", "list", "create", "update", "delete"],
  timetable: ["read", "list", "create", "update", "delete"],
  audit: ["read", "list"],
  // Student records (certificates, medical, ID). Homework files follow assignment permissions instead.
  // read: families see only files staff marked visible, for their own children.
  document: ["read", "list", "create", "update", "delete"],
  // School-wide analytics and bulk CSV exports (personal data in bulk): admins only by default.
  report: ["read", "export"],
  // read: catalogue and loans. manage: books, issuing and returns.
  library: ["read", "manage"],
  // read: routes and riders. manage: routes, stops and who rides where.
  transport: ["read", "manage"],
  // read/send: your own conversations (teachers: families of the classes they teach; guardians: their
  // children). manage: every conversation in the school (admins).
  message: ["read", "send", "manage"],
  // The wording of automatic family messages (absence alerts, fee reminders, results).
  template: ["read", "update"],
} as const satisfies Record<string, readonly string[]>;

type PermissionResource = keyof typeof PERMISSION_CATALOG;
export type PermissionString = {
  [K in PermissionResource]: `${K}.${typeof PERMISSION_CATALOG[K][number]}`;
}[PermissionResource];

export const ALL_PERMISSIONS: PermissionString[] = Object.entries(PERMISSION_CATALOG).flatMap(
  ([resource, actions]) => actions.map((action) => `${resource}.${action}` as PermissionString)
);
