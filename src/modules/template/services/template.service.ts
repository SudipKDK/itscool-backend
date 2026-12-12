/**
 * A school's wording for automatic family messages. Rows exist only for templates a school changed;
 * everything else uses the built-in wording from config/templates.config.ts.
 */
import { AppError } from "../../../utils/AppError.js";
import { prisma, type Db } from "../../../lib/prisma.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import { TEMPLATES, TEMPLATE_VARIABLES, templateDef, unknownPlaceholders, type TemplateKey } from "../../../config/templates.config.js";

export async function listTemplates(schoolId: string) {
  const [rows, school] = await Promise.all([
    prisma.messageTemplate.findMany({ where: { schoolId } }),
    prisma.school.findUnique({ where: { id: schoolId }, select: { name: true } }),
  ]);
  const saved = new Map(rows.map((r) => [r.key, r]));
  return {
    // The preview uses this school's own name; the other samples are made up.
    variables: Object.entries(TEMPLATE_VARIABLES).map(([key, v]) => ({ key, label: v.label, sample: key === "school" && school ? school.name : v.sample })),
    templates: TEMPLATES.map((t) => {
      const row = saved.get(t.key);
      return {
        key: t.key,
        name: t.name,
        channel: t.channel,
        variables: t.variables,
        subject: row ? row.subject : t.subject,
        body: row?.body ?? t.body,
        custom: !!row,
        defaults: { subject: t.subject, body: t.body },
        updatedAt: row?.updatedAt ?? null,
      };
    }),
  };
}

export async function saveTemplate(schoolId: string, key: TemplateKey, data: { subject?: string | null; body: string }) {
  const def = templateDef(key);
  const subject = def.channel === "EMAIL" ? data.subject?.trim() || null : null;
  if (def.channel === "EMAIL" && !subject) throw new AppError("BAD_REQUEST", "An email needs a subject.", 400);
  const unknown = [...new Set([...unknownPlaceholders(data.body, key), ...(subject ? unknownPlaceholders(subject, key) : [])])];
  if (unknown.length) {
    throw new AppError("BAD_REQUEST", `This message can't fill ${unknown.map((u) => `{${u}}`).join(", ")}. Use only: ${def.variables.map((v) => `{${v}}`).join(", ")}.`, 400);
  }
  await prisma.$transaction(async (tx) => {
    const before = await tx.messageTemplate.findUnique({ where: { schoolId_key: { schoolId, key } } });
    await tx.messageTemplate.upsert({
      where: { schoolId_key: { schoolId, key } },
      update: { subject, body: data.body },
      create: { schoolId, key, subject, body: data.body },
    });
    await recordAudit(
      { schoolId, action: "template.update", entityType: "MessageTemplate", entityId: key, oldValues: { subject: before?.subject ?? def.subject, body: before?.body ?? def.body }, newValues: { subject, body: data.body } },
      tx
    );
  });
  return (await listTemplates(schoolId)).templates.find((t) => t.key === key)!;
}

/** Back to the built-in wording. */
export async function resetTemplate(schoolId: string, key: TemplateKey) {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.messageTemplate.deleteMany({ where: { schoolId, key } });
    if (count) await recordAudit({ schoolId, action: "template.reset", entityType: "MessageTemplate", entityId: key }, tx);
  });
  return (await listTemplates(schoolId)).templates.find((t) => t.key === key)!;
}

/** The wording a notification handler should fill (inside its own transaction). */
export async function wordingFor(db: Db, schoolId: string, key: TemplateKey): Promise<{ subject: string | null; body: string }> {
  const row = await db.messageTemplate.findUnique({ where: { schoolId_key: { schoolId, key } }, select: { subject: true, body: true } });
  const def = templateDef(key);
  return { subject: row ? row.subject : def.subject, body: row?.body ?? def.body };
}
