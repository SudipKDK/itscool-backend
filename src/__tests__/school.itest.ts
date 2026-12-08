import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { api, createSchool, expectOk, registerUser, startServer, stopServer } from "./helpers.js";

describe("School profile", () => {
  before(startServer);
  after(stopServer);

  it("admins set and clear the brand color; it reaches /auth/me and is validated", async () => {
    const s = await createSchool("Brand School");
    const A = { token: s.admin.token, school: s.schoolId };

    assert.equal(expectOk(await api("PATCH", "/schools/current", { ...A, body: { brandColor: "#1D4ED8" } })).brandColor, "#1d4ed8");
    const me = expectOk(await api("GET", "/auth/me", { token: s.admin.token }));
    assert.equal(me.roles.find((r: { schoolId: string }) => r.schoolId === s.schoolId).schoolBrandColor, "#1d4ed8");

    assert.equal((await api("PATCH", "/schools/current", { ...A, body: { brandColor: "blue" } })).status, 400);
    assert.equal((await api("PATCH", "/schools/current", { ...A, body: {} })).status, 400);

    const renamed = expectOk(await api("PATCH", "/schools/current", { ...A, body: { name: "Renamed", brandColor: null } }));
    assert.deepEqual([renamed.name, renamed.brandColor], ["Renamed", null]);
  });

  it("lists roles for the matrix, stores a verified logo, and keeps a holiday calendar", async () => {
    const s = await createSchool("Settings School");
    const A = { token: s.admin.token, school: s.schoolId };

    const { roles, catalog } = expectOk(await api("GET", "/schools/current/roles", A));
    const admin = roles.find((r: any) => r.name === "SCHOOL_ADMIN");
    assert.equal(admin.members, 1);
    assert.ok(admin.permissions.includes("fee.refund") && catalog.fee.includes("refund"));
    assert.ok(!roles.find((r: any) => r.name === "TEACHER").permissions.includes("fee.refund"));

    // Logo: verified from its bytes; SVG and disguised files are refused; served publicly, versioned.
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const put = (dataUrl: string) => api("PUT", "/schools/current/logo", { ...A, body: { dataUrl } });
    assert.equal((await put(`data:image/png;base64,${Buffer.from("<html>not an image</html>").toString("base64")}`)).status, 400);
    assert.equal((await put(`data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`)).status, 400);
    expectOk(await put(`data:image/png;base64,${png}`));
    const version = expectOk(await api("GET", "/auth/me", { token: s.admin.token })).roles.find((r: any) => r.schoolId === s.schoolId).schoolLogoVersion;
    assert.equal(typeof version, "number");
    const logo = await api("GET", `/schools/${s.schoolId}/logo?v=${version}`, {});
    assert.equal(logo.status, 200);
    assert.match(logo.headers.get("cache-control") ?? "", /immutable/);
    assert.equal((await api("GET", `/schools/${s.schoolId}/logo`, {})).headers.get("cache-control"), "public, no-cache", "unversioned URLs revalidate");
    expectOk(await api("DELETE", "/schools/current/logo", A));
    assert.equal((await api("GET", `/schools/${s.schoolId}/logo`, {})).status, 404);

    // Holidays.
    const add = (body: unknown, who = A) => api("POST", "/schools/current/holidays", { ...who, body });
    const tihar = expectOk(await add({ date: "2026-11-09", name: "Tihar" }), 201);
    assert.equal((await add({ date: "2026-11-09", name: "Again" })).status, 409);
    expectOk(await add({ date: "2026-10-20", name: "Dashain" }), 201);
    const list = expectOk(await api("GET", "/schools/current/holidays?from=2026-10-01&to=2026-11-30", A));
    assert.deepEqual(list.map((h: any) => [h.date, h.name]), [["2026-10-20", "Dashain"], ["2026-11-09", "Tihar"]]);
    const teacher = await registerUser();
    expectOk(await api("POST", "/teachers", { ...A, body: { email: teacher.email } }), 201);
    assert.equal((await add({ date: "2026-12-25", name: "x" }, { token: teacher.token, school: s.schoolId })).status, 403);
    expectOk(await api("DELETE", `/schools/current/holidays/${tihar.id}`, A), 204);
    assert.equal(expectOk(await api("GET", "/schools/current/holidays?from=2026-01-01&to=2026-12-31", A)).length, 1);
  });
});
