import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Next.js imports route modules in parallel while building. Give each build worker its own database.
const databasePath = process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD
  ? ":memory:"
  : join(process.cwd(), "data", "carely.sqlite");
if (databasePath !== ":memory:") mkdirSync(dirname(databasePath), { recursive: true });

const globalDatabase = globalThis as typeof globalThis & { carelyDatabase?: DatabaseSync };

export const database =
  globalDatabase.carelyDatabase ?? new DatabaseSync(databasePath);

globalDatabase.carelyDatabase = database;
database.exec("PRAGMA foreign_keys = ON");
