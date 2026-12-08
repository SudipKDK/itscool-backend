/**
 * Integration-test bootstrap (loaded with --import before any test file):
 * points the app at a dedicated `<db>_test` database, creates it if needed and applies migrations.
 * Never touches the development database.
 */
import { execFileSync } from "node:child_process";
import pg from "pg";

const devUrl = process.env.DATABASE_URL;
if (!devUrl) throw new Error("DATABASE_URL must be set (see .env)");

const url = new URL(devUrl);
const testDb = `${url.pathname.slice(1)}_test`;
const testUrl = new URL(devUrl);
testUrl.pathname = `/${testDb}`;

const admin = new pg.Client({ connectionString: devUrl });
await admin.connect();
const { rowCount } = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [testDb]);
if (!rowCount) await admin.query(`CREATE DATABASE "${testDb.replace(/"/g, "")}"`);
await admin.end();

process.env.DATABASE_URL = testUrl.toString();
process.env.NODE_ENV = "test";
process.env.QUEUE_PREFIX = "test"; // never touch the dev queues
process.env.S3_BUCKET = `${process.env.S3_BUCKET ?? "school-documents"}-test`; // never touch dev documents
process.env.METRICS_TOKEN = "test-metrics-token-0123456789";
delete process.env.SMTP_URL; // render emails as JSON instead of sending

execFileSync("npx", ["prisma", "migrate", "deploy", "--config", "prisma7.config.ts"], {
  env: process.env,
  stdio: "ignore",
});
