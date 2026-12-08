import { z } from "zod";
import { id, name, time } from "../../../utils/validators.js";

const stop = z.object({ name: name(80), time });
const capacity = z.number().int("Whole seats only").min(1, "At least 1 seat").max(120, "At most 120 seats");
const phone = z.string().trim().max(30).regex(/^[+\d][\d\s-]*$/, "Digits, spaces, + and - only").nullable().optional();

export const createRouteSchema = z.object({
  body: z.object({
    name: name(80),
    vehicleNumber: name(30),
    capacity,
    driverName: name(80),
    driverPhone: phone,
    stops: z
      .array(stop)
      .min(1, "Add at least one stop")
      .max(40)
      .refine((s) => new Set(s.map((x) => x.name.toLowerCase())).size === s.length, "Each stop needs its own name"),
  }),
});

export const updateRouteSchema = z.object({
  params: z.object({ id: id("route ID") }),
  body: z
    .object({ name: name(80).optional(), vehicleNumber: name(30).optional(), capacity: capacity.optional(), driverName: name(80).optional(), driverPhone: phone })
    .refine((b) => Object.values(b).some((v) => v !== undefined), "Nothing to update"),
});

export const addStopSchema = z.object({ params: z.object({ id: id("route ID") }), body: stop });
export const stopParams = z.object({ params: z.object({ id: id("route ID"), stopId: id("stop ID") }) });
export const addRiderSchema = z.object({ params: z.object({ id: id("route ID") }), body: z.object({ studentId: id("student ID"), stopId: id("stop ID") }) });

export type CreateRouteInput = z.infer<typeof createRouteSchema>["body"];
export type UpdateRouteInput = z.infer<typeof updateRouteSchema>["body"];
