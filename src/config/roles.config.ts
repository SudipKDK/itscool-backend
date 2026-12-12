import { ALL_PERMISSIONS, type PermissionString } from "./permissions.config.js";

export const SCHOOL_ADMIN = "SCHOOL_ADMIN";
export const TEACHER = "TEACHER";
export const STUDENT = "STUDENT";

/**
 * Default role blueprint seeded into every school (single source of truth for RBAC).
 * Changing this and running `npm run seed` adds new permissions to existing schools.
 */
export const DEFAULT_ROLES: Record<string, PermissionString[]> = {
  [SCHOOL_ADMIN]: ALL_PERMISSIONS,

  [TEACHER]: [
    "school.read",
    "student.read",
    "student.list",
    "guardian.read",
    "guardian.list",
    "teacher.read",
    "teacher.list",
    "enrollment.read",
    "enrollment.list",
    "classroom.read",
    "classroom.list",
    "subject.read",
    "subject.list",
    "academicYear.read",
    "academicYear.list",
    "timetable.read",
    "timetable.list",
    "attendance.read",
    "attendance.list",
    "attendance.create",
    "attendance.update",
    "grade.read",
    "grade.list",
    "grade.create",
    "grade.update",
    "announcement.read",
    "announcement.list",
    // Class teachers post to their own class; the service limits teachers to that, and to their own notices.
    "announcement.create",
    "announcement.update",
    "announcement.delete",
    "assignment.read",
    "assignment.list",
    "assignment.create",
    "assignment.update",
    "assignment.delete",
    "message.read",
    "message.send",
  ],

  // Self-scoped data access (own records only) arrives with the student/guardian portals.
  [STUDENT]: [
    "school.read",
    "classroom.read",
    "subject.read",
    "academicYear.read",
    "timetable.read",
    "attendance.read",
    "grade.read",
    "announcement.read",
    "announcement.list",
    "assignment.read",
    "assignment.submit",
    "document.read",
  ],

  GUARDIAN: [
    "school.read",
    "student.read",
    "classroom.read",
    "subject.read",
    "academicYear.read",
    "timetable.read",
    "attendance.read",
    "grade.read",
    "fee.read",
    "announcement.read",
    "announcement.list",
    "assignment.read",
    "document.read",
    "message.read",
    "message.send",
  ],
};
