/**
 * Messages: one conversation per (child, guardian) between that family member and the school's staff.
 *
 * Who sees a conversation:
 *  - message.manage (admins): every conversation in the school
 *  - an active teacher: conversations about students in sections they teach this year
 *  - a guardian: conversations under their own guardian record
 * The school side is shared: any staff member who can see a conversation may answer in it. Read state
 * is per person. Each new message notifies the other side through the outbox (see notifyMessage).
 */
import { AppError } from "../../../utils/AppError.js";
import { isPrismaError } from "../../../utils/prismaErrors.js";
import { prisma } from "../../../lib/prisma.js";
import { publish } from "../../../lib/events.js";
import { hasPermission } from "../../../middleware/auth/authorize.js";
import type { Prisma } from "../../../generated/prisma/client.js";

// shortcut: repository layer folded in; these queries are messaging-specific.

const taught = (teacherId: string): Prisma.StudentWhereInput => ({
  enrollments: {
    some: { status: "ACTIVE", academicYear: { isCurrent: true }, section: { OR: [{ classTeacherId: teacherId }, { classSubjects: { some: { teacherId } } }] } },
  },
});

type Viewer = { userId: string; manage: boolean; teacherId: string | null; guardianId: string | null };

async function viewer(schoolId: string, userId: string): Promise<Viewer> {
  const [manage, teacher, guardian] = await Promise.all([
    hasPermission(schoolId, userId, "message.manage"),
    prisma.teacher.findFirst({ where: { schoolId, userId, isActive: true }, select: { id: true } }),
    prisma.guardian.findFirst({ where: { schoolId, userId }, select: { id: true } }),
  ]);
  return { userId, manage, teacherId: teacher?.id ?? null, guardianId: guardian?.id ?? null };
}

function visibleWhere(schoolId: string, v: Viewer): Prisma.MessageThreadWhereInput | null {
  if (v.manage) return { schoolId };
  const OR: Prisma.MessageThreadWhereInput[] = [];
  if (v.teacherId) OR.push({ student: taught(v.teacherId) });
  if (v.guardianId) OR.push({ guardianId: v.guardianId });
  return OR.length ? { schoolId, OR } : null;
}

const studentSelect = {
  id: true,
  firstName: true,
  lastName: true,
  enrollments: { where: { status: "ACTIVE" }, orderBy: { enrolledAt: "desc" }, take: 1, select: { section: { select: { name: true, grade: { select: { name: true } } } } } },
} satisfies Prisma.StudentSelect;
type StudentRow = Prisma.StudentGetPayload<{ select: typeof studentSelect }>;
const studentView = (s: StudentRow) => {
  const e = s.enrollments[0];
  return { id: s.id, name: `${s.firstName} ${s.lastName}`, className: e ? `${e.section.grade.name} – ${e.section.name}` : null };
};

const threadSelect = {
  id: true,
  lastMessageAt: true,
  student: { select: studentSelect },
  guardian: { select: { id: true, firstName: true, lastName: true, userId: true } },
} satisfies Prisma.MessageThreadSelect;
type ThreadRow = Prisma.MessageThreadGetPayload<{ select: typeof threadSelect }>;

/** Staff are known by their email (users have no names here); family members by their guardian name. */
const senderLabel = (thread: { guardian: { firstName: string; lastName: string; userId: string | null } }, sender: { id: string; email: string }) =>
  thread.guardian.userId === sender.id ? `${thread.guardian.firstName} ${thread.guardian.lastName}` : sender.email;

const threadView = (t: ThreadRow, v: Viewer) => ({
  id: t.id,
  lastMessageAt: t.lastMessageAt,
  // Which side the viewer is on: a guardian reading their own conversation, or the school.
  side: v.guardianId === t.guardian.id ? ("family" as const) : ("school" as const),
  student: studentView(t.student),
  guardian: { id: t.guardian.id, name: `${t.guardian.firstName} ${t.guardian.lastName}`, hasAccount: !!t.guardian.userId },
});

async function getVisible(schoolId: string, v: Viewer, threadId: string) {
  const where = visibleWhere(schoolId, v);
  const t = where && (await prisma.messageThread.findFirst({ where: { AND: [where, { id: threadId }] }, select: threadSelect }));
  if (!t) throw new AppError("NOT_FOUND", "Conversation not found.", 404);
  return t;
}

// ─── Reading ─────────────────────────────────────────────────────────────────

export async function listThreads(schoolId: string, userId: string) {
  const v = await viewer(schoolId, userId);
  const where = visibleWhere(schoolId, v);
  if (!where) return { items: [], unread: 0 };
  const threads = await prisma.messageThread.findMany({ where, select: threadSelect, orderBy: { lastMessageAt: "desc" }, take: 200 });
  const ids = threads.map((t) => t.id);
  const [last, unreadRows] = ids.length
    ? await Promise.all([
        prisma.message.findMany({
          where: { threadId: { in: ids } },
          distinct: ["threadId"],
          orderBy: [{ threadId: "asc" }, { createdAt: "desc" }],
          select: { threadId: true, body: true, createdAt: true, sender: { select: { id: true, email: true } } },
        }),
        prisma.$queryRaw<{ threadId: string; n: number }[]>`
          SELECT m."threadId", count(*)::int AS n
          FROM "Message" m
          LEFT JOIN "MessageThreadRead" r ON r."threadId" = m."threadId" AND r."userId" = ${userId}
          WHERE m."threadId" = ANY(${ids}) AND m."senderId" <> ${userId} AND (r."lastReadAt" IS NULL OR m."createdAt" > r."lastReadAt")
          GROUP BY 1`,
      ])
    : [[], []];
  const lastBy = new Map(last.map((m) => [m.threadId, m]));
  const unreadBy = new Map(unreadRows.map((r) => [r.threadId, r.n]));
  const items = threads.map((t) => {
    const m = lastBy.get(t.id);
    return {
      ...threadView(t, v),
      lastMessage: m ? { body: m.body.slice(0, 200), at: m.createdAt, mine: m.sender.id === userId, sender: senderLabel(t, m.sender) } : null,
      unread: unreadBy.get(t.id) ?? 0,
    };
  });
  return { items, unread: items.reduce((n, t) => n + t.unread, 0) };
}

export async function getThread(schoolId: string, userId: string, threadId: string) {
  const v = await viewer(schoolId, userId);
  const t = await getVisible(schoolId, v, threadId);
  const messages = await prisma.message.findMany({
    where: { threadId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, body: true, createdAt: true, sender: { select: { id: true, email: true } } },
    take: 500,
  });
  return {
    ...threadView(t, v),
    messages: messages.map((m) => ({ id: m.id, body: m.body, at: m.createdAt, mine: m.sender.id === userId, sender: senderLabel(t, m.sender), fromFamily: t.guardian.userId === m.sender.id })),
  };
}

export async function markRead(schoolId: string, userId: string, threadId: string) {
  await getVisible(schoolId, await viewer(schoolId, userId), threadId);
  const now = new Date();
  await prisma.messageThreadRead.upsert({ where: { threadId_userId: { threadId, userId } }, update: { lastReadAt: now }, create: { threadId, userId, lastReadAt: now } });
}

// ─── Writing ─────────────────────────────────────────────────────────────────

async function post(schoolId: string, userId: string, threadId: string, body: string) {
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const m = await tx.message.create({ data: { schoolId, threadId, senderId: userId, body, createdAt: now } });
    await tx.messageThread.update({ where: { id: threadId }, data: { lastMessageAt: now } });
    await tx.messageThreadRead.upsert({ where: { threadId_userId: { threadId, userId } }, update: { lastReadAt: now }, create: { threadId, userId, lastReadAt: now } });
    await publish(tx, "message.sent", { schoolId, messageId: m.id });
  });
}

/**
 * Write about a child. A guardian writes to the school about their own child (guardianId is theirs).
 * Staff write to one of the child's guardians, and must be able to see the child's conversations.
 */
export async function start(schoolId: string, userId: string, data: { studentId: string; guardianId?: string; body: string }) {
  const v = await viewer(schoolId, userId);
  const asFamily = v.guardianId && (!data.guardianId || data.guardianId === v.guardianId)
    ? await prisma.studentGuardian.findFirst({ where: { schoolId, studentId: data.studentId, guardianId: v.guardianId }, select: { guardianId: true } })
    : null;

  let guardianId: string;
  if (asFamily) {
    guardianId = asFamily.guardianId;
  } else {
    // Not their child and not staff who can see the child: 404, so ids can't be probed.
    const staff = v.manage || (v.teacherId && (await prisma.student.findFirst({ where: { id: data.studentId, schoolId, ...taught(v.teacherId) }, select: { id: true } })));
    if (!staff) throw new AppError("NOT_FOUND", "Student not found.", 404);
    if (!data.guardianId) throw new AppError("BAD_REQUEST", "Choose which guardian to write to.", 400);
    const link = await prisma.studentGuardian.findFirst({ where: { schoolId, studentId: data.studentId, guardianId: data.guardianId }, select: { guardianId: true, guardian: { select: { userId: true, email: true } } } });
    if (!link) throw new AppError("NOT_FOUND", "That guardian isn't linked to this student.", 404);
    if (!link.guardian.userId && !link.guardian.email) {
      throw new AppError("BAD_REQUEST", "This guardian has no email or portal account, so the message can't reach them. Add an email or link their account first.", 400);
    }
    guardianId = link.guardianId;
  }

  let thread = await prisma.messageThread.findUnique({ where: { studentId_guardianId: { studentId: data.studentId, guardianId } }, select: { id: true } });
  if (!thread) {
    thread = await prisma.messageThread
      .create({ data: { schoolId, studentId: data.studentId, guardianId }, select: { id: true } })
      .catch(async (error: unknown) => {
        // Both sides started the same conversation at once: use the one that won.
        if (!isPrismaError(error, "P2002")) throw error;
        return prisma.messageThread.findUniqueOrThrow({ where: { studentId_guardianId: { studentId: data.studentId, guardianId } }, select: { id: true } });
      });
  }
  await post(schoolId, userId, thread.id, data.body);
  return getThread(schoolId, userId, thread.id);
}

/**
 * The same message to every reachable guardian of a section's active students, each in that family's own
 * conversation (so replies stay private). Class teachers for their own section; message.manage for any.
 * Guardians with neither a portal account nor an email are skipped and counted.
 */
export async function broadcast(schoolId: string, userId: string, sectionId: string, body: string) {
  const v = await viewer(schoolId, userId);
  const section = await prisma.section.findFirst({
    where: { id: sectionId, schoolId, ...(!v.manage && { academicYear: { isCurrent: true }, classTeacher: { userId, isActive: true } }) },
    select: { id: true },
  });
  if (!section) throw new AppError("FORBIDDEN", "Only the class teacher can message all of a class's families.", 403);
  const links = await prisma.studentGuardian.findMany({
    where: { schoolId, student: { enrollments: { some: { sectionId, status: "ACTIVE" } } } },
    select: { studentId: true, guardianId: true, guardian: { select: { userId: true, email: true } } },
  });
  const reachable = links.filter((l) => l.guardian.userId || l.guardian.email);
  // shortcut: one transaction per family (post() as for a single message); a failure part-way leaves the earlier ones sent.
  // Move to one batch transaction if classes grow past a few hundred families.
  for (const l of reachable) {
    const thread = await prisma.messageThread.upsert({
      where: { studentId_guardianId: { studentId: l.studentId, guardianId: l.guardianId } },
      update: {},
      create: { schoolId, studentId: l.studentId, guardianId: l.guardianId },
      select: { id: true },
    });
    await post(schoolId, userId, thread.id, body);
  }
  return { sent: reachable.length, skipped: links.length - reachable.length };
}

export async function reply(schoolId: string, userId: string, threadId: string, body: string) {
  await getVisible(schoolId, await viewer(schoolId, userId), threadId);
  await post(schoolId, userId, threadId, body);
  return getThread(schoolId, userId, threadId);
}
