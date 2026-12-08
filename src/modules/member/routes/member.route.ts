import { Router } from "express";
import { requireAuth } from "../../../middleware/auth/requireAuth.js";
import { requireSchool } from "../../../middleware/auth/requireSchool.js";
import { authorize } from "../../../middleware/auth/authorize.js";
import { validate } from "../../../middleware/validate.middleware.js";
import { send } from "../../../utils/response.js";
import {
  addMemberSchema,
  listMembersSchema,
  removeMemberRoleSchema,
  type ListMembersQuery,
} from "../validators/member.validator.js";
import * as memberService from "../services/member.service.js";

const memberRouter = Router();
memberRouter.use(requireAuth, requireSchool);

// GET /api/v1/members?role=TEACHER&search=jane
memberRouter.get("/", authorize("user.list"), validate(listMembersSchema), async (req, res) => {
  const { items, meta } = await memberService.listMembers(req.schoolId!, req.query as unknown as ListMembersQuery);
  send(res, items, 200, meta);
});

// POST /api/v1/members  { email, roleName }
memberRouter.post("/", authorize("user.create"), validate(addMemberSchema), async (req, res) => {
  send(res, await memberService.addMemberToSchool(req.schoolId!, req.body), 201);
});

// DELETE /api/v1/members/:userId/roles/:roleName
memberRouter.delete(
  "/:userId/roles/:roleName",
  authorize("user.delete"),
  validate(removeMemberRoleSchema),
  async (req, res) => {
    await memberService.removeMemberRole(req.schoolId!, req.params.userId as string, req.params.roleName as string);
    res.status(204).send();
  }
);

export { memberRouter };
