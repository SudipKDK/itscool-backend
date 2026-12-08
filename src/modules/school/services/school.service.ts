import { AppError } from "../../../utils/AppError.js";
import { prisma } from "../../../lib/prisma.js";
import { isPrismaError } from "../../../utils/prismaErrors.js";
import { detectFileType } from "../../../utils/fileType.js";
import { PERMISSION_CATALOG } from "../../../config/permissions.config.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import * as schoolRepo from "../repositories/school.repository.js";

import type { UpdateSchoolInput } from "../validators/school.validator.js";

export type SchoolResponse = { id: string; name: string; brandColor: string | null; logoUpdatedAt: Date | null; createdAt: Date };

const toResponse = (s: SchoolResponse): SchoolResponse => ({ id: s.id, name: s.name, brandColor: s.brandColor, logoUpdatedAt: s.logoUpdatedAt, createdAt: s.createdAt });

/** Any authenticated user can create a school and becomes its SCHOOL_ADMIN. */
export async function createSchool(name: string, creatorUserId: string): Promise<SchoolResponse> {
  return toResponse(await schoolRepo.createSchoolWithAdmin({ name, creatorUserId }));
}

export async function getSchoolById(schoolId: string): Promise<SchoolResponse> {
  const school = await schoolRepo.findSchoolById(schoolId);
  if (!school) throw new AppError("NOT_FOUND", "School not found", 404);
  return toResponse(school);
}

export async function updateSchool(schoolId: string, data: UpdateSchoolInput): Promise<SchoolResponse> {
  return toResponse(await schoolRepo.updateSchool(schoolId, data));
}

export async function getMySchools(userId: string): Promise<SchoolResponse[]> {
  return (await schoolRepo.findSchoolsByUserId(userId)).map(toResponse);
}

// ─── Roles (read-only matrix) ────────────────────────────────────────────────

/** Every role in this school with its permissions, plus the full catalogue to lay out the matrix. */
export async function listRoles(schoolId: string) {
  const roles = await prisma.role.findMany({ where: { schoolId }, select: { name: true, permissions: { select: { permission: true } }, _count: { select: { users: true } } }, orderBy: { name: "asc" } });
  return {
    catalog: PERMISSION_CATALOG,
    roles: roles.map((r) => ({ name: r.name, members: r._count.users, permissions: r.permissions.map((p) => p.permission).sort() })),
  };
}

// ─── Logo ────────────────────────────────────────────────────────────────────

export const MAX_LOGO_BYTES = 200 * 1024;
const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"];

/** A data URL in, verified by its bytes (never the claimed type). SVG is refused: it can carry script. */
export async function setLogo(schoolId: string, dataUrl: string) {
  const m = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+=*)$/.exec(dataUrl);
  if (!m) throw new AppError("BAD_REQUEST", "Upload a PNG, JPEG or WebP image.", 400);
  const buf = Buffer.from(m[1]!, "base64");
  if (buf.length > MAX_LOGO_BYTES) throw new AppError("BAD_REQUEST", "The logo must be 200 KB or smaller.", 400);
  const kind = detectFileType(buf, "logo");
  if (!kind || !LOGO_TYPES.includes(kind.contentType)) throw new AppError("BAD_REQUEST", "That file isn't a PNG, JPEG or WebP image.", 400);
  return prisma.$transaction(async (tx) => {
    const s = await tx.school.update({ where: { id: schoolId }, data: { logo: buf, logoType: kind.contentType, logoUpdatedAt: new Date() }, omit: { logo: true } });
    await recordAudit({ schoolId, action: "school.logo", entityType: "School", entityId: schoolId, newValues: { type: kind.contentType, bytes: buf.length } }, tx);
    return toResponse(s);
  });
}

export async function removeLogo(schoolId: string) {
  return prisma.$transaction(async (tx) => {
    const s = await tx.school.update({ where: { id: schoolId }, data: { logo: null, logoType: null, logoUpdatedAt: null }, omit: { logo: true } });
    await recordAudit({ schoolId, action: "school.logo.remove", entityType: "School", entityId: schoolId }, tx);
    return toResponse(s);
  });
}

export async function getLogo(schoolId: string) {
  const s = await prisma.school.findUnique({ where: { id: schoolId }, select: { logo: true, logoType: true, logoUpdatedAt: true } });
  if (!s?.logo || !s.logoType) throw new AppError("NOT_FOUND", "No logo.", 404);
  return { bytes: Buffer.from(s.logo), type: s.logoType, version: s.logoUpdatedAt?.getTime() ?? null };
}

// ─── Holidays ────────────────────────────────────────────────────────────────

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

export async function listHolidays(schoolId: string, from: string, to: string) {
  const rows = await prisma.holiday.findMany({ where: { schoolId, date: { gte: day(from), lte: day(to) } }, orderBy: { date: "asc" }, select: { id: true, date: true, name: true } });
  return rows.map((h) => ({ ...h, date: h.date.toISOString().slice(0, 10) }));
}

export async function addHoliday(schoolId: string, data: { date: string; name: string }) {
  try {
    return await prisma.$transaction(async (tx) => {
      const h = await tx.holiday.create({ data: { schoolId, date: day(data.date), name: data.name }, select: { id: true, date: true, name: true } });
      await recordAudit({ schoolId, action: "holiday.create", entityType: "Holiday", entityId: h.id, newValues: data }, tx);
      return { ...h, date: h.date.toISOString().slice(0, 10) };
    });
  } catch (error) {
    if (isPrismaError(error, "P2002")) throw new AppError("CONFLICT", "There's already a holiday on that date.", 409);
    throw error;
  }
}

export async function removeHoliday(schoolId: string, id: string) {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.holiday.deleteMany({ where: { id, schoolId } });
    if (!count) throw new AppError("NOT_FOUND", "Holiday not found.", 404);
    await recordAudit({ schoolId, action: "holiday.delete", entityType: "Holiday", entityId: id }, tx);
  });
}
