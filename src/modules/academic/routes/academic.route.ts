import { Router } from 'express';
import { authorize } from '../../../middleware/auth/authorize.js';
import { validate } from '../../../middleware/validate.middleware.js';
import {
  createAcademicYearSchema,
  updateAcademicYearSchema,
  academicYearIdParamSchema,
  createTermSchema,
  yearIdParamSchema,
  updateTermSchema,
  termIdParamSchema,
  createSubjectSchema,
  updateSubjectSchema,
  subjectIdParamSchema,
} from '../validators/academic.validator.js';
import * as c from '../controllers/academic.controller.js';

/** Mounted under /academic, which already applies requireAuth + requireSchool. */
const academicRouter = Router();

// ─── Academic Years ──────────────────────────────────────────────────────────
academicRouter.post('/years', authorize('academicYear.create'), validate(createAcademicYearSchema), c.createAcademicYear);
academicRouter.get('/years', authorize('academicYear.list'), c.listAcademicYears);
academicRouter.get('/years/current', authorize('academicYear.read'), c.getCurrentAcademicYear);
academicRouter.get('/years/:id', authorize('academicYear.read'), validate(academicYearIdParamSchema), c.getAcademicYearById);
academicRouter.patch('/years/:id', authorize('academicYear.update'), validate(updateAcademicYearSchema), c.updateAcademicYear);
academicRouter.patch('/years/:id/set-current', authorize('academicYear.update'), validate(academicYearIdParamSchema), c.setCurrentAcademicYear);
academicRouter.delete('/years/:id', authorize('academicYear.delete'), validate(academicYearIdParamSchema), c.deleteAcademicYear);

// ─── Terms ───────────────────────────────────────────────────────────────────
academicRouter.post('/years/:yearId/terms', authorize('academicYear.update'), validate(createTermSchema), c.createTerm);
academicRouter.get('/years/:yearId/terms', authorize('academicYear.read'), validate(yearIdParamSchema), c.listTerms);
academicRouter.patch('/years/:yearId/terms/:termId', authorize('academicYear.update'), validate(updateTermSchema), c.updateTerm);
academicRouter.delete('/years/:yearId/terms/:termId', authorize('academicYear.update'), validate(termIdParamSchema), c.deleteTerm);

// ─── Subjects ─────────────────────────────────────────────────────────────────
academicRouter.post('/subjects', authorize('subject.create'), validate(createSubjectSchema), c.createSubject);
academicRouter.get('/subjects', authorize('subject.list'), c.getSubjects);
academicRouter.get('/subjects/:id', authorize('subject.read'), validate(subjectIdParamSchema), c.getSubjectById);
academicRouter.patch('/subjects/:id', authorize('subject.update'), validate(updateSubjectSchema), c.updateSubject);
academicRouter.delete('/subjects/:id', authorize('subject.delete'), validate(subjectIdParamSchema), c.deleteSubject);

export default academicRouter;
