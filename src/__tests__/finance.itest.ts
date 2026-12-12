/**
 * Phase H: price list -> bulk invoices -> adjustments -> payments/refunds -> reports, with the
 * ledger never letting money go missing (no overpaying, no double refunds, no double submits).
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { localDay } from "../utils/localDay.js";
import { api, createSchool, expectOk, registerUser, startServer, stopServer, uniqueEmail } from "./helpers.js";
import { drainOutbox } from "../worker/outbox.js";
import { closeQueues } from "../lib/queue.js";
import { invoiceSummaries } from "../modules/finance/services/finance.service.js";

const year = new Date().getUTCFullYear();
// School-local dates, as the API uses them (UTC dates would be a day behind for 5h45m of every day).
const today = localDay();
const inDays = (n: number) => localDay(new Date(Date.now() + n * 86_400_000));

describe("Finance", () => {
  before(startServer);
  after(async () => {
    await closeQueues();
    await stopServer();
  });

  it("bills, collects and reports without ever losing or double-counting money", async () => {
    const { admin, schoolId } = await createSchool("Finance");
    const A = { token: admin.token, school: schoolId };
    const post = async (path: string, body: unknown, status = 201) => expectOk(await api("POST", path, { ...A, body }), status);
    const get = async (path: string, who = A) => expectOk(await api("GET", path, who));

    const y = await post("/academic/years", { name: `${year}`, startDate: `${year - 1}-01-01`, endDate: `${year + 1}-12-31`, isCurrent: true });
    const g5 = await post("/academic/grades", { name: "Grade 5", level: 5 });
    const g6 = await post("/academic/grades", { name: "Grade 6", level: 6 });
    const s5 = await post("/academic/sections", { gradeId: g5.id, academicYearId: y.id, name: "A" });
    const s6 = await post("/academic/sections", { gradeId: g6.id, academicYearId: y.id, name: "A" });
    const parent = await registerUser(uniqueEmail("parent"));
    const asha = await post("/students", {
      firstName: "Asha",
      lastName: "Rai",
      enrollment: { sectionId: s5.id },
      guardians: [{ relationship: "Mother", guardian: { firstName: "Mina", lastName: "Rai", email: parent.email } }],
    });
    const bikash = await post("/students", { firstName: "Bikash", lastName: "Shah", enrollment: { sectionId: s5.id } });
    const chandra = await post("/students", { firstName: "Chandra", lastName: "KC", enrollment: { sectionId: s6.id } });
    expectOk(await api("POST", `/guardians/${asha.guardians[0].guardian.id}/link-user`, { ...A, body: { email: parent.email } }));
    const G = { token: parent.token, school: schoolId };

    // Price list and bulk billing (idempotent per title).
    const tuition = await post("/finance/categories", { name: "Tuition" });
    const transport = await post("/finance/categories", { name: "Transport" });
    assert.equal((await api("POST", "/finance/categories", { ...A, body: { name: "Tuition" } })).status, 409);
    await post("/finance/structures", { academicYearId: y.id, gradeId: g5.id, feeCategoryId: tuition.id, label: "Term 1 tuition", amount: 1_500_000 });
    await post("/finance/structures", { academicYearId: y.id, gradeId: g5.id, feeCategoryId: transport.id, label: "Term 1 transport", amount: 300_000 });
    await post("/finance/structures", { academicYearId: y.id, gradeId: g6.id, feeCategoryId: tuition.id, label: "Term 1 tuition", amount: 1_800_000 });
    await post("/finance/structures", { academicYearId: y.id, gradeId: g6.id, feeCategoryId: transport.id, label: "Term 2 transport", amount: 999 });
    const batch = { academicYearId: y.id, gradeIds: [g5.id], title: "Term 1 fees", dueDate: inDays(30) };
    assert.deepEqual(await post("/finance/invoices/generate", batch), { created: 2, skipped: 0 });
    assert.deepEqual(await post("/finance/invoices/generate", batch), { created: 0, skipped: 2 });
    assert.deepEqual(await post("/finance/invoices/generate", { ...batch, gradeIds: [g6.id], labels: ["Term 1 tuition"] }), { created: 1, skipped: 0 });

    const teacher = await registerUser();
    await post("/teachers", { email: teacher.email });
    assert.equal((await api("GET", "/finance/invoices", { token: teacher.token, school: schoolId })).status, 403);
    assert.equal((await api("GET", "/finance/invoices", G)).status, 403);

    const unpaid = await api("GET", `/finance/invoices?academicYearId=${y.id}&status=UNPAID`, A);
    assert.equal(unpaid.body.meta.total, 3);
    // No cap: unfiltered lists page in the database; status filters and exports read every batch.
    assert.deepEqual((await api("GET", `/finance/invoices?academicYearId=${y.id}&pageSize=2&page=2`, A)).body.meta, { page: 2, pageSize: 2, total: 3, totalPages: 2 });
    const batched: string[] = [];
    for await (const i of invoiceSummaries({ schoolId }, 2)) batched.push(i.id);
    assert.equal(new Set(batched).size, 3, "batches follow on without repeats or gaps");
    const invoiceOf = (studentId: string) => unpaid.body.data.find((i: any) => i.student.id === studentId);
    const ashaInv = invoiceOf(asha.id);
    assert.match(ashaInv.number, new RegExp(`^INV-${today.slice(0, 4)}-\\d{6}$`));
    assert.equal(ashaInv.totalDue, 1_800_000);
    assert.equal(invoiceOf(chandra.id).totalDue, 1_800_000); // only the Term 1 tuition line

    // A 10% sibling discount, then payments: idempotent, never above the balance.
    const inv = `/finance/invoices/${ashaInv.id}`;
    assert.equal((await post(`${inv}/adjustments`, { kind: "DISCOUNT", amount: 180_000, reason: "Sibling discount" })).totalDue, 1_620_000);
    const adjusted = await get(inv); // summed total and the rows must not collide under one key
    assert.deepEqual([adjusted.adjustments, adjusted.adjustmentRows.length], [-180_000, 1]);
    const pay = (amount: number, key: string, method = "CASH") => api("POST", `${inv}/payments`, { ...A, body: { amount, method, idempotencyKey: key, receivedAt: today } });
    const first = await pay(1_000_000, "key-first-0001");
    assert.equal(first.status, 201);
    assert.match(first.body.data.receiptNumber, /^RCT-\d{4}-000001$/);
    const replay = await pay(1_000_000, "key-first-0001");
    assert.deepEqual([replay.status, replay.body.data.id], [200, first.body.data.id]);
    assert.equal((await pay(5, "key-first-0001")).status, 409);
    assert.equal((await pay(700_000, "key-too-much-01")).status, 400);
    const future = await api("POST", `${inv}/payments`, { ...A, body: { amount: 100, method: "CASH", idempotencyKey: "key-future-001", receivedAt: inDays(3) } });
    assert.equal(future.status, 400, "a payment can't be dated in the future");

    // Two clerks take the remaining Rs 6,200 at the same moment: exactly one succeeds.
    const race = await Promise.all([pay(620_000, "key-race-aaaa", "BANK_TRANSFER"), pay(620_000, "key-race-bbbb", "BANK_TRANSFER")]);
    const statuses = race.map((r) => r.status).sort();
    assert.equal(statuses[0], 201);
    assert.ok([400, 409].includes(statuses[1]!), `loser got ${statuses[1]}`); // "more than the balance" or "already paid"
    let detail = await get(inv);
    assert.deepEqual([detail.netPaid, detail.balance, detail.status], [1_620_000, 0, "PAID"]);

    // Can't discount below what was paid; refunds are bounded per payment.
    assert.equal((await api("POST", `${inv}/adjustments`, { ...A, body: { kind: "WAIVER", amount: 100_000, reason: "x" } })).status, 409);
    detail = await post(`/finance/payments/${first.body.data.id}/refunds`, { amount: 100_000, reason: "Overcharged transport" });
    assert.deepEqual([detail.balance, detail.status], [100_000, "PARTIAL"]);
    assert.equal((await api("POST", `/finance/payments/${first.body.data.id}/refunds`, { ...A, body: { amount: 900_001, reason: "x" } })).status, 400);

    // Voiding: only with nothing paid; a void invoice takes no money.
    assert.equal((await api("POST", `${inv}/void`, { ...A, body: { reason: "x" } })).status, 409);
    const bikashInv = `/finance/invoices/${invoiceOf(bikash.id).id}`;
    assert.equal((await post(`${bikashInv}/void`, { reason: "Left school" }, 200)).status, "VOID");
    assert.equal((await api("POST", `${bikashInv}/payments`, { ...A, body: { amount: 100, method: "CASH", idempotencyKey: "key-void-0001" } })).status, 409);

    // Late fee raises Chandra's bill whatever sign is sent.
    assert.equal((await post(`/finance/invoices/${invoiceOf(chandra.id).id}/adjustments`, { kind: "LATE_FEE", amount: 50_000, reason: "Late" })).totalDue, 1_850_000);

    // Reports.
    const collection = await get(`/finance/reports/collection?from=${today}&to=${today}`);
    assert.deepEqual([collection.received, collection.refunded, collection.net, collection.payments], [1_620_000, 100_000, 1_520_000, 2]);
    assert.deepEqual(collection.byMethod, { CASH: 1_000_000, BANK_TRANSFER: 620_000 });
    const outstanding = await get(`/finance/reports/outstanding?academicYearId=${y.id}`);
    assert.deepEqual(outstanding.students.map((r: any) => [r.student.name, r.balance]), [["Chandra KC", 1_850_000], ["Asha Rai", 100_000]]);
    assert.equal(outstanding.outstanding, 1_950_000);

    // The family: statement, receipts, notifications; never another family's.
    const statement = await get(`/students/${asha.id}/finance`, G);
    assert.deepEqual([statement.invoices.length, statement.balance], [1, 100_000]);
    assert.equal((await api("GET", `/students/${chandra.id}/finance`, G)).status, 404);
    const receipt = await api("GET", `/finance/payments/${first.body.data.id}/receipt`, G);
    assert.equal(receipt.status, 200);
    assert.ok(receipt.body.startsWith("%PDF-"));
    await drainOutbox();
    const inbox = await get("/notifications", G);
    assert.equal(inbox.filter((n: any) => n.type === "invoice.issued").length, 1);
    assert.equal(inbox.filter((n: any) => n.type === "payment.received").length, 2);
    assert.ok((await get("/audit-logs")).some((l: any) => l.action === "payment.refund"));

    // Reminders: unpaid only (Bikash's is void), once per invoice per day, stating the balance then.
    const remind = (ids: string[]) => post("/finance/invoices/reminders", { invoiceIds: ids }, 200);
    const ids = [ashaInv.id, invoiceOf(bikash.id).id, invoiceOf(chandra.id).id];
    assert.deepEqual(await remind(ids), { sent: 2, skipped: 1 });
    for (const inv of [ashaInv.id, invoiceOf(chandra.id).id])
      assert.ok((await get(`/audit-logs?entityId=${inv}`)).some((l: any) => l.action === "invoice.remind"), "each reminded invoice's history shows it");
    assert.deepEqual(await remind(ids), { sent: 0, skipped: 3 }, "today's repeats are not counted as sent");
    await drainOutbox();
    const reminders = (await get("/notifications", G)).filter((n: any) => n.type === "invoice.reminder");
    assert.equal(reminders.length, 1, "Asha's family gets one reminder however often staff send it");
    assert.match(reminders[0].body, /Rs 1,000\.00 is outstanding/);
    assert.deepEqual(await remind([]).catch(() => "rejected"), "rejected", "an empty request is a 400");
    const byStudent = await post("/finance/invoices/reminders", { studentIds: [asha.id, bikash.id] }, 200);
    // Asha's one unpaid invoice was already reminded today; Bikash's void one is never picked up.
    assert.deepEqual(byStudent, { sent: 0, skipped: 1 }, "a student's unpaid invoices; void ones are never picked up");
    assert.equal((await api("POST", "/finance/invoices/reminders", { token: teacher.token, school: schoolId, body: { invoiceIds: ids } })).status, 403);
  });

  it("bills transport only to students who ride a route, and previews before issuing", async () => {
    const { admin, schoolId } = await createSchool("Riders");
    const A = { token: admin.token, school: schoolId };
    const post = async (path: string, body: unknown, status = 201) => expectOk(await api("POST", path, { ...A, body }), status);
    const y = await post("/academic/years", { name: `${year}`, startDate: `${year - 1}-01-01`, endDate: `${year + 1}-12-31`, isCurrent: true });
    const g = await post("/academic/grades", { name: "Grade 7", level: 7 });
    const sec = await post("/academic/sections", { gradeId: g.id, academicYearId: y.id, name: "A" });
    const rider = await post("/students", { firstName: "Ram", lastName: "Bus", enrollment: { sectionId: sec.id } });
    const walker = await post("/students", { firstName: "Sita", lastName: "Walk", enrollment: { sectionId: sec.id } });
    const tuition = await post("/finance/categories", { name: "Tuition" });
    const bus = await post("/finance/categories", { name: "Transport" });
    await post("/finance/structures", { academicYearId: y.id, gradeId: g.id, feeCategoryId: tuition.id, label: "Term 1 tuition", amount: 1_000_000 });
    await post("/finance/structures", { academicYearId: y.id, gradeId: g.id, feeCategoryId: bus.id, label: "Term 1 bus", amount: 300_000, ridersOnly: true });
    const route = await post("/transport/routes", { name: "North", vehicleNumber: "BA 1 KHA 1", capacity: 30, driverName: "Hari", stops: [{ name: "Chowk", time: "07:30" }] });
    await post(`/transport/routes/${route.id}/riders`, { studentId: rider.id, stopId: route.stops[0].id });

    const batch = { academicYearId: y.id, gradeIds: [g.id], title: "Term 1", dueDate: inDays(30) };
    assert.deepEqual(await post("/finance/invoices/generate/preview", batch, 200), { students: 2, total: 2_300_000, skipped: 0 });
    assert.equal(expectOk(await api("GET", `/finance/invoices?academicYearId=${y.id}`, A)).length, 0, "a preview issues nothing");
    assert.deepEqual(await post("/finance/invoices/generate", batch), { created: 2, skipped: 0 });
    const total = async (id: string) => expectOk(await api("GET", `/finance/invoices?studentId=${id}`, A))[0].charges;
    assert.deepEqual([await total(rider.id), await total(walker.id)], [1_300_000, 1_000_000]);
  });
});
