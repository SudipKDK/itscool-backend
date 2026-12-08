/**
 * Transport: routes with their vehicle, morning stops (read in time order) and riders. Seats are
 * never stored: riders are counted inside the serializable transaction that adds one, so a full bus
 * can't be overbooked. A student rides at most one route (unique on the rider).
 */
import { AppError } from "../../../utils/AppError.js";
import { isPrismaError } from "../../../utils/prismaErrors.js";
import { prisma, serializable } from "../../../lib/prisma.js";
import { recordAudit } from "../../audit/services/audit.service.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type { CreateRouteInput, UpdateRouteInput } from "../validators/transport.validator.js";

// shortcut: repository layer folded in; these queries are transport-specific.

const nameTaken = (what: string) => (error: unknown): never => {
  if (isPrismaError(error, "P2002")) throw new AppError("CONFLICT", `${what} already exists.`, 409);
  throw error;
};

const routeSelect = {
  id: true,
  name: true,
  vehicleNumber: true,
  capacity: true,
  driverName: true,
  driverPhone: true,
  stops: { select: { id: true, name: true, time: true }, orderBy: [{ time: "asc" }, { name: "asc" }] },
  riders: {
    select: {
      id: true,
      stopId: true,
      student: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          enrollments: { where: { status: "ACTIVE" }, orderBy: { enrolledAt: "desc" }, take: 1, select: { section: { select: { name: true, grade: { select: { name: true } } } } } },
        },
      },
    },
    orderBy: [{ student: { lastName: "asc" } }, { student: { firstName: "asc" } }],
  },
} satisfies Prisma.TransportRouteSelect;

type RouteRow = Prisma.TransportRouteGetPayload<{ select: typeof routeSelect }>;
const routeView = ({ riders, ...r }: RouteRow) => ({
  ...r,
  riders: riders.map((x) => {
    const e = x.student.enrollments[0];
    return { id: x.id, stopId: x.stopId, student: { id: x.student.id, name: `${x.student.firstName} ${x.student.lastName}`, className: e ? `${e.section.grade.name} – ${e.section.name}` : null } };
  }),
});

async function getRoute(schoolId: string, id: string) {
  const r = await prisma.transportRoute.findFirst({ where: { id, schoolId }, select: routeSelect });
  if (!r) throw new AppError("NOT_FOUND", "Route not found.", 404);
  return routeView(r);
}

export async function listRoutes(schoolId: string) {
  return (await prisma.transportRoute.findMany({ where: { schoolId }, select: routeSelect, orderBy: { name: "asc" } })).map(routeView);
}

export async function createRoute(schoolId: string, data: CreateRouteInput) {
  const { stops, ...route } = data;
  const id = await prisma
    .$transaction(async (tx) => {
      const r = await tx.transportRoute.create({
        data: { schoolId, ...route, driverPhone: route.driverPhone ?? null, stops: { create: stops.map((s) => ({ schoolId, name: s.name, time: s.time })) } },
      });
      await recordAudit({ schoolId, action: "transport_route.create", entityType: "TransportRoute", entityId: r.id, newValues: data }, tx);
      return r.id;
    })
    .catch(nameTaken("A route with this name"));
  return getRoute(schoolId, id);
}

export async function updateRoute(schoolId: string, id: string, data: UpdateRouteInput) {
  await serializable(async (tx) => {
    const before = await tx.transportRoute.findFirst({ where: { id, schoolId }, select: { name: true, vehicleNumber: true, capacity: true, driverName: true, driverPhone: true, _count: { select: { riders: true } } } });
    if (!before) throw new AppError("NOT_FOUND", "Route not found.", 404);
    if (data.capacity !== undefined && data.capacity < before._count.riders) {
      throw new AppError("CONFLICT", `${before._count.riders} students ride this route; move some first.`, 409);
    }
    await tx.transportRoute.update({ where: { id, schoolId }, data });
    const { _count, ...old } = before;
    await recordAudit({ schoolId, action: "transport_route.update", entityType: "TransportRoute", entityId: id, oldValues: old, newValues: data }, tx);
  }).catch(nameTaken("A route with this name"));
  return getRoute(schoolId, id);
}

/** A route with riders can't be removed: move or remove the students first. */
export async function deleteRoute(schoolId: string, id: string) {
  await prisma.$transaction(async (tx) => {
    const r = await tx.transportRoute.findFirst({ where: { id, schoolId }, select: { name: true, _count: { select: { riders: true } } } });
    if (!r) throw new AppError("NOT_FOUND", "Route not found.", 404);
    if (r._count.riders) throw new AppError("CONFLICT", `${r._count.riders} students ride this route; remove them first.`, 409);
    await tx.transportRoute.delete({ where: { id, schoolId } });
    await recordAudit({ schoolId, action: "transport_route.delete", entityType: "TransportRoute", entityId: id, oldValues: { name: r.name } }, tx);
  });
}

export async function addStop(schoolId: string, routeId: string, stop: { name: string; time: string }) {
  await prisma
    .$transaction(async (tx) => {
      const r = await tx.transportRoute.findFirst({ where: { id: routeId, schoolId }, select: { id: true } });
      if (!r) throw new AppError("NOT_FOUND", "Route not found.", 404);
      const s = await tx.transportStop.create({ data: { schoolId, routeId, name: stop.name, time: stop.time } });
      await recordAudit({ schoolId, action: "transport_stop.create", entityType: "TransportRoute", entityId: routeId, newValues: { stopId: s.id, ...stop } }, tx);
    })
    .catch(nameTaken("A stop with this name on this route"));
  return getRoute(schoolId, routeId);
}

export async function removeStop(schoolId: string, routeId: string, stopId: string) {
  await prisma.$transaction(async (tx) => {
    const s = await tx.transportStop.findFirst({ where: { id: stopId, routeId, schoolId }, select: { name: true, _count: { select: { riders: true } } } });
    if (!s) throw new AppError("NOT_FOUND", "Stop not found.", 404);
    if (s._count.riders) throw new AppError("CONFLICT", `${s._count.riders} students are picked up here; move them to another stop first.`, 409);
    await tx.transportStop.delete({ where: { id: stopId } });
    await recordAudit({ schoolId, action: "transport_stop.delete", entityType: "TransportRoute", entityId: routeId, oldValues: { stopId, name: s.name } }, tx);
  });
  return getRoute(schoolId, routeId);
}

/** Seat a current student on a route from one of its stops. Serializable: capacity can't be raced past. */
export async function addRider(schoolId: string, routeId: string, data: { studentId: string; stopId: string }) {
  await serializable(async (tx) => {
    const r = await tx.transportRoute.findFirst({ where: { id: routeId, schoolId }, select: { name: true, capacity: true, _count: { select: { riders: true } } } });
    if (!r) throw new AppError("NOT_FOUND", "Route not found.", 404);
    const stop = await tx.transportStop.findFirst({ where: { id: data.stopId, routeId, schoolId }, select: { id: true } });
    if (!stop) throw new AppError("NOT_FOUND", "That stop isn't on this route.", 404);
    const student = await tx.student.findFirst({ where: { id: data.studentId, schoolId }, select: { status: true, transport: { select: { route: { select: { name: true } } } } } });
    if (!student) throw new AppError("NOT_FOUND", "Student not found.", 404);
    if (student.status !== "ACTIVE") throw new AppError("BAD_REQUEST", "Only current students can ride.", 400);
    if (student.transport) throw new AppError("CONFLICT", `This student already rides ${student.transport.route.name}.`, 409);
    if (r._count.riders >= r.capacity) throw new AppError("CONFLICT", `${r.name} is full (${r.capacity} seats).`, 409);
    const rider = await tx.transportRider.create({ data: { schoolId, routeId, stopId: data.stopId, studentId: data.studentId } });
    await recordAudit({ schoolId, action: "transport_rider.add", entityType: "TransportRoute", entityId: routeId, newValues: { riderId: rider.id, ...data } }, tx);
  }).catch(nameTaken("A seat for this student"));
  return getRoute(schoolId, routeId);
}

export async function removeRider(schoolId: string, riderId: string) {
  const routeId = await prisma.$transaction(async (tx) => {
    const rider = await tx.transportRider.findFirst({ where: { id: riderId, schoolId }, select: { routeId: true, studentId: true } });
    if (!rider) throw new AppError("NOT_FOUND", "Rider not found.", 404);
    await tx.transportRider.delete({ where: { id: riderId } });
    await recordAudit({ schoolId, action: "transport_rider.remove", entityType: "TransportRoute", entityId: rider.routeId, oldValues: { studentId: rider.studentId } }, tx);
    return rider.routeId;
  });
  return getRoute(schoolId, routeId);
}
