import { Router } from 'express';
import { requireAuth } from '../../../middleware/auth/requireAuth.js';
import { requireSchool } from '../../../middleware/auth/requireSchool.js';
import { authorize } from '../../../middleware/auth/authorize.js';
import { validate } from '../../../middleware/validate.middleware.js';
import { idParams } from '../../../utils/validators.js';
import { createTeacherSchema, listTeachersSchema, updateTeacherSchema, updateMeSchema } from '../validators/teacher.validator.js';
import { listSectionsSchema } from '../../classes/validators/classes.validator.js';
import * as c from '../controllers/teacher.controller.js';

const teacherRouter = Router();
teacherRouter.use(requireAuth, requireSchool);

teacherRouter.post('/', authorize('teacher.create'), validate(createTeacherSchema), c.createTeacher);
teacherRouter.get('/', authorize('teacher.list'), validate(listTeachersSchema), c.getTeachers);

// Self-service for the signed-in teacher (declared before /:id so "me" isn't parsed as an id)
teacherRouter.get('/me', authorize('school.read'), c.getMe);
teacherRouter.patch('/me', authorize('school.read'), validate(updateMeSchema), c.updateMe); // own name, phone, qualifications
teacherRouter.get('/me/sections', authorize('classroom.read'), validate(listSectionsSchema), c.getMySections);

teacherRouter.get('/:id', authorize('teacher.read'), validate(idParams), c.getTeacherById);
// Deactivate with { isActive: false }; people are never hard-deleted.
teacherRouter.patch('/:id', authorize('teacher.update'), validate(updateTeacherSchema), c.updateTeacher);

export default teacherRouter;
