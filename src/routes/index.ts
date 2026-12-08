import { Router } from 'express';
import { requireAuth } from '../middleware/auth/requireAuth.js';
import { requireSchool } from '../middleware/auth/requireSchool.js';
import { authRouter } from '../modules/auth/routes/auth.route.js';
import { schoolRouter } from '../modules/school/routes/school.route.js';
import { studentRouter } from '../modules/student/routes/student.route.js';
import { memberRouter } from '../modules/member/routes/member.route.js';
import { guardianRouter } from '../modules/guardian/routes/guardian.route.js';
import { enrollmentRouter } from '../modules/enrollment/routes/enrollment.route.js';
import { auditRouter } from '../modules/audit/routes/audit.route.js';
import { attendanceRouter } from '../modules/attendance/routes/attendance.route.js';
import { notificationRouter } from '../modules/notification/routes/notification.route.js';
import { announcementRouter } from '../modules/announcement/routes/announcement.route.js';
import academicRouter from '../modules/academic/routes/academic.route.js';
import classesRouter from '../modules/classes/routes/classes.route.js';
import timetableRouter from '../modules/timetable/routes/timetable.route.js';
import teacherRouter from '../modules/teacher/routes/teacher.route.js';
import { examRouter } from '../modules/exam/routes/exam.route.js';
import { assignmentRouter } from '../modules/assignment/routes/assignment.route.js';
import { financeRouter } from '../modules/finance/routes/finance.route.js';
import { documentRouter } from '../modules/document/routes/document.route.js';
import { reportRouter } from '../modules/report/routes/report.route.js';
import { opsRouter } from './ops.js';
import { platformRouter } from '../modules/platform/routes/platform.route.js';
import { admissionRouter } from '../modules/admission/routes/admission.route.js';
import { libraryRouter } from '../modules/library/routes/library.route.js';
import { transportRouter } from '../modules/transport/routes/transport.route.js';
import { messageRouter } from '../modules/message/routes/message.route.js';
import { templateRouter } from '../modules/template/routes/template.route.js';

const apiRouter = Router();

// /health (readiness: db, redis, storage) and /metrics.
apiRouter.use(opsRouter);

apiRouter.use('/auth', authRouter);
apiRouter.use('/schools', schoolRouter);
apiRouter.use('/members', memberRouter);
apiRouter.use('/teachers', teacherRouter);
apiRouter.use('/students', studentRouter);
apiRouter.use('/admissions', admissionRouter);
apiRouter.use('/guardians', guardianRouter);
apiRouter.use('/enrollments', enrollmentRouter);
apiRouter.use('/audit-logs', auditRouter);
apiRouter.use('/attendance', attendanceRouter);
apiRouter.use('/notifications', notificationRouter);
apiRouter.use('/announcements', announcementRouter);
apiRouter.use('/exams', examRouter);
apiRouter.use('/assignments', assignmentRouter);
apiRouter.use('/finance', financeRouter);
apiRouter.use('/documents', documentRouter);
apiRouter.use('/reports', reportRouter);
apiRouter.use('/platform', platformRouter);
apiRouter.use('/library', libraryRouter);
apiRouter.use('/transport', transportRouter);
apiRouter.use('/messages', messageRouter);
apiRouter.use('/templates', templateRouter);

// Academic structure: years/terms/subjects, grades/sections/rooms/periods, timetable.
const academic = Router();
academic.use(requireAuth, requireSchool);
academic.use('/timetable', timetableRouter);
academic.use(academicRouter);
academic.use(classesRouter);
apiRouter.use('/academic', academic);

export default apiRouter;
