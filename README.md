# School Management API

Express 5 + TypeScript + Prisma 7 (pg adapter) + PostgreSQL. Multi-tenant (shared schema): every
tenant route takes the school from the `x-school-id` header and `authorize()` checks the caller's
role **in that school** before anything runs.

## Run it

```bash
docker compose -f ../docker-compose.dev.yml up -d   # Postgres + Redis
cp .env.example .env                                 # then set real JWT secrets
npm ci
npm run generate        # prisma generate (client is not committed)
npm run migrate         # prisma migrate deploy
npm run seed            # SUPER_ADMIN role + sync default roles into existing schools
npm run dev             # http://localhost:5005
npm run dev:worker      # background worker: outbox -> notifications, email queue
```

Dev email goes to Mailpit (from the compose file): http://localhost:8025.

| Script | What it does |
| --- | --- |
| `npm run typecheck` | `tsc --noEmit` (strict) |
| `npm test` | unit tests, no DB needed (`src/**/*.test.ts`) |
| `npm run test:integration` | full HTTP tests against a separate `<db>_test` database it creates and migrates (`src/__tests__/*.itest.ts`) |
| `npm run build` / `npm start` | compile to `dist/` and run the API |
| `npm run worker` | run the compiled background worker (run at least one in every environment) |
| `npm run migrate:dev` | create a new migration (interactive) |
| `npm run seed:demo` | dev-only demo school (`demo.admin@school.test` / `demo.teacher@school.test`, password `DemoPass2026!`) |

Docker: `docker build -t school-api .` produces a non-root production image (config via env vars).
The same image runs the worker: `docker run ... school-api node dist/worker.js`.
Run migrations from CI or a one-off job with the build stage: `docker build --target build -t school-api-build . && docker run --rm -e DATABASE_URL=... school-api-build npx prisma migrate deploy --config prisma7.config.ts`.

## Architecture

```
src/
  app.ts, server.ts          # middleware stack, graceful shutdown
  config/                    # env (zod-validated), logger, permission catalog, default roles
  lib/                       # prisma client + serializable() retry helper, request context (AsyncLocalStorage)
  middleware/                # requireAuth -> requireSchool -> authorize(perm) -> validate(schema)
  modules/<name>/            # routes -> controllers -> services -> repositories -> validators
  __tests__/                 # integration tests
```

Rules every module follows:
- **Tenant isolation**: every query, including `update`/`delete`, filters by `schoolId`; IDs sent by the
  client that point at other records are checked to belong to the same school (`utils/tenant.ts`).
- **Validation** at the edge with Zod. `validate()` replaces `req.body/query/params` with the parsed
  output, so transforms apply and unknown fields are stripped (no mass assignment).
- **Races**: check-then-write rules (section capacity, timetable overlaps, last admin) run in
  `serializable()` transactions that retry on conflicts.
- **History**: people are never hard-deleted (status / `isActive`); enrollments are never cascaded away.
  Sensitive writes are recorded in `AuditLog` in the same transaction, with actor, IP and user agent.
- **Events**: domain events (`student.absent`, `attendance.submitted`) are written to an `OutboxEvent`
  table in the same transaction as the change (`lib/events.ts`). The worker claims them with
  `FOR UPDATE SKIP LOCKED`, runs handlers (`worker/outbox.ts`) with exponential backoff, and abandons
  an event after 8 attempts (kept with `lastError`). Handlers are idempotent (`Notification.dedupeKey`).
  Emails go through a BullMQ queue (5 attempts, exponential backoff); a sweeper re-enqueues any
  email still PENDING after 2 minutes, so a Redis outage delays mail instead of losing it.
- **Errors**: `{ success: false, error: { code, message } }`. Prisma unique/FK/not-found/serialization
  errors map to 409/404 instead of 500. Success: `{ success: true, data, meta? }` (`meta` = pagination).

## Security

- Passwords: async scrypt, per-user salt, timing-safe compare; unknown emails cost the same as wrong passwords.
- Access token: 15 min HS256 JWT (`algorithms` pinned). Refresh token: 7 days, httpOnly + SameSite=Strict
  cookie scoped to `/api/v1/auth`, stored **hashed**, rotated on every use. Replaying a rotated token
  revokes all of that user's sessions. Change-password revokes all sessions.
- Rate limits: 300 req/min per IP on `/api`, 20 per 15 min on login/register/change-password.
  Set `TRUST_PROXY` to the number of proxies in front of the app **that append the client IP to
  `X-Forwarded-For`**. The frontend's `/api/v1` rewrite is not one: it adds no `X-Forwarded-For` and
  passes a client-sent one through unchanged. So run a load balancer or reverse proxy in front of the
  frontend that appends (or overwrites) `X-Forwarded-For`, and set `TRUST_PROXY=1`. Without it, all
  users share one rate-limit bucket (`0`) or clients choose their own IP (`1`).
- helmet headers, CORS allow-list, 1 MB body limit, request ids (`X-Request-Id`), and
  authorization/cookie headers redacted from logs.
- Production refuses to start with JWT secrets shorter than 32 chars or identical to each other.

## API (all under `/api/v1`)

Auth: `POST /auth/register | /auth/login | /auth/refresh | /auth/logout | /auth/logout-all | /auth/change-password`, `GET /auth/me`.

Tenant routes need `Authorization: Bearer <access token>` and `x-school-id: <schoolId>`.

| Area | Endpoints | Permission |
| --- | --- | --- |
| Schools | `POST /schools` (creator becomes SCHOOL_ADMIN), `GET /schools/my`, `GET/PATCH /schools/current` | `school.*` |
| Members | `GET/POST /members`, `DELETE /members/:userId/roles/:roleName` | `user.*` |
| Teachers | `POST /teachers` (by `email` or `userId`; grants TEACHER role), `GET /teachers`, `GET /teachers/:id`, `PATCH /teachers/:id` (`isActive:false` revokes access), `GET /teachers/me`, `GET /teachers/me/sections` | `teacher.*` |
| Students | `POST /students` (admission: student + enrollment + guardians in one transaction), `GET /students?search&status&sectionId&page`, `GET/PATCH /students/:id`, `POST/DELETE /students/:id/guardians[/:guardianId]` | `student.*` |
| Guardians | `GET/POST /guardians`, `GET/PATCH /guardians/:id` | `guardian.*` |
| Enrollments | `GET/POST /enrollments`, `GET/PATCH /enrollments/:id` (transfer within a year), `POST /enrollments/promote` | `enrollment.*` |
| Academic | `/academic/years` (+ `/current`, `/:id/set-current`, `/:yearId/terms`), `/academic/subjects` | `academicYear.*`, `subject.*` |
| Classes | `/academic/grades`, `/academic/sections` (+ `/:id/subjects`), `/academic/rooms`, `/academic/periods` | `classroom.*`, `timetable.*` |
| Timetable | `GET /academic/timetable?sectionId|teacherId|roomId&dayOfWeek`, `GET /academic/timetable/me`, `POST`, `PUT/DELETE /academic/timetable/:id` | `timetable.*` |
| Attendance | `GET/PUT /attendance/sections/:sectionId/:date` (register; `submit:true` locks it), `PATCH .../students/:studentId` (correction, `reason` required, audited), `GET /attendance/reports/daily\|absentees?date`, `GET /attendance/reports/sections/:id\|students/:id?from&to` | `attendance.*` (teachers: own sections only; `attendance.report` for school-wide) |
| Notifications | `GET /notifications?unread=true` (own inbox; `meta.unread`), `POST /notifications/:id/read`, `POST /notifications/read-all`, `GET/PATCH /notifications/preferences` (guardians: email / in-app) | any member |
| Announcements | `GET /announcements` (only those addressed to you; `meta.unread`), `POST /announcements` (`audience` SCHOOL / GRADE + `gradeId` / SECTION + `sectionId`), `GET/PATCH/DELETE /announcements/:id`, `POST /announcements/:id/read` | `announcement.*` |
| Guardian portal | `POST /guardians/:id/link-user { email }` links a registered account and grants GUARDIAN; guardians see only their own children (`GET /students/:id`) | `guardian.update` |
| Audit | `GET /audit-logs?entityType&entityId&actorId&action` | `audit.list` |

Health: `GET /health` or `/healthz` (liveness, no dependencies), `GET /ready` or `/api/v1/health` (readiness: 503 unless the DB, Redis and document storage answer).

The full Milestone 1 walkthrough (school -> year -> grade -> section -> teacher -> student -> teacher
sees their section and timetable) is executable in `src/__tests__/milestone.itest.ts`.

## RBAC

`config/permissions.config.ts` is the permission catalog, `config/roles.config.ts` the default roles
(SCHOOL_ADMIN, TEACHER, STUDENT, GUARDIAN) seeded into each new school. After changing either, run
`npm run seed` to add the new permissions to existing schools (additive; custom grants are kept).
