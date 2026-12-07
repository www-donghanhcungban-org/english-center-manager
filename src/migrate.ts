// Migration có thứ tự cố định (danh sách tĩnh, không quét thư mục). CLI: `node src/migrate.ts up|down|reset`.
import type { Kysely } from "kysely";
import { type Migration, Migrator, NO_MIGRATIONS } from "kysely/migration";
import { createDb } from "./db.ts";
import * as m0001 from "./migrations/0001_tenancy.ts";
import * as m0002 from "./migrations/0002_notes.ts";
import * as m0003 from "./migrations/0003_jobs.ts";
import * as m0004 from "./migrations/0004_job_lease_token.ts";
import * as m0005 from "./migrations/0005_sessions_expiry.ts";
import * as m0006 from "./migrations/0006_catalog.ts";
import * as m0007 from "./migrations/0007_roles.ts";
import * as m0008 from "./migrations/0008_consent.ts";
import * as m0009 from "./migrations/0009_ledger.ts";
import * as m0010 from "./migrations/0010_invoices.ts";
import * as m0011 from "./migrations/0011_bank_tx.ts";
import * as m0012 from "./migrations/0012_matching.ts";
import * as m0013 from "./migrations/0013_reconciliation.ts";
import * as m0014 from "./migrations/0014_attendance.ts";
import * as m0015 from "./migrations/0015_bank_account_details.ts";
import * as m0016 from "./migrations/0016_timesheet.ts";
import * as m0017 from "./migrations/0017_payroll.ts";
import * as m0018 from "./migrations/0018_payroll_hardening.ts";
import * as m0019 from "./migrations/0019_bank_account_verify.ts";

export const MIGRATIONS: Record<string, Migration> = {
  "0001_tenancy": m0001,
  "0002_notes": m0002,
  "0003_jobs": m0003,
  "0004_job_lease_token": m0004,
  "0005_sessions_expiry": m0005,
  "0006_catalog": m0006,
  "0007_roles": m0007,
  "0008_consent": m0008,
  "0009_ledger": m0009,
  "0010_invoices": m0010,
  "0011_bank_tx": m0011,
  "0012_matching": m0012,
  "0013_reconciliation": m0013,
  "0014_attendance": m0014,
  "0015_bank_account_details": m0015,
  "0016_timesheet": m0016,
  "0017_payroll": m0017,
  "0018_payroll_hardening": m0018,
  "0019_bank_account_verify": m0019,
};

function migrator(db: Kysely<unknown>): Migrator {
  return new Migrator({ db, provider: { getMigrations: async () => MIGRATIONS } });
}

export type Direction = "up" | "down" | "reset";

export async function migrate(db: Kysely<unknown>, direction: Direction): Promise<string[]> {
  const m = migrator(db);
  const run = {
    up: () => m.migrateToLatest(),
    down: () => m.migrateDown(),
    reset: () => m.migrateTo(NO_MIGRATIONS),
  };
  const { error, results } = await run[direction]();
  if (error) {
    throw error instanceof Error ? error : new Error(String(error));
  }
  return (results ?? []).map((r) => `${r.direction} ${r.migrationName} ${r.status}`);
}

async function main(argv: string[]): Promise<number> {
  const direction = argv[0] ?? "up";
  const url = process.env.DATABASE_URL;
  if (!url || !["up", "down", "reset"].includes(direction)) {
    console.error("dùng: DATABASE_URL=… node src/migrate.ts up|down|reset");
    return 2;
  }
  const db = createDb(url, 1);
  try {
    for (const line of await migrate(db as unknown as Kysely<unknown>, direction as Direction)) {
      console.log(line);
    }
    return 0;
  } finally {
    await db.destroy();
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
