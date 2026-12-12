import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import { id, idParams } from "../../../utils/validators.js";
import * as svc from "../services/message.service.js";

const body = z.string().trim().min(1, "Write a message").max(2000, "At most 2,000 characters");
const startSchema = z.object({ body: z.object({ studentId: id("student ID"), guardianId: id("guardian ID").optional(), body }) });
const broadcastSchema = z.object({ body: z.object({ sectionId: id("section ID"), body }) });
const replySchema = z.object({ params: z.object({ id: id("conversation ID") }), body: z.object({ body }) });

/** The signed-in user's conversations in this school; the service limits each person to their own. */
const messageRouter = Router();
messageRouter.use(requireAuth, requireSchool);

messageRouter.get("/threads", authorize("message.read"), async (req, res) => {
  const { items, unread } = await svc.listThreads(req.schoolId!, req.user!.id);
  send(res, items, 200, { unread });
});
messageRouter.post("/threads", authorize("message.send"), validate(startSchema), async (req, res) => send(res, await svc.start(req.schoolId!, req.user!.id, req.body), 201));
// One message to every family in a class (class teacher), each in its own conversation.
messageRouter.post("/broadcast", authorize("message.send"), validate(broadcastSchema), async (req, res) =>
  send(res, await svc.broadcast(req.schoolId!, req.user!.id, req.body.sectionId, req.body.body), 201));
messageRouter.get("/threads/:id", authorize("message.read"), validate(idParams), async (req, res) => send(res, await svc.getThread(req.schoolId!, req.user!.id, req.params.id as string)));
messageRouter.post("/threads/:id/messages", authorize("message.send"), validate(replySchema), async (req, res) =>
  send(res, await svc.reply(req.schoolId!, req.user!.id, req.params.id as string, req.body.body), 201));
messageRouter.post("/threads/:id/read", authorize("message.read"), validate(idParams), async (req, res) => {
  await svc.markRead(req.schoolId!, req.user!.id, req.params.id as string);
  res.status(204).send();
});

export { messageRouter };
