// Enforces the tfh-admin migration naming contract (ADR-004, ADR-005):
// every migration in supabase/migrations/ is named `<14-digit version>_tfh_admin_<slug>.sql`.
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

export const MIGRATION_NAME_PATTERN = /^\d{14}_tfh_admin_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/;

/**
 * Checks every entry in `migrationsDir` against the tfh-admin migration naming contract.
 * Returns a list of human-readable problems (empty when valid).
 */
export function checkMigrationNames(migrationsDir) {
  if (!existsSync(migrationsDir)) {
    return [`Missing migrations directory: ${migrationsDir}`];
  }
  const entries = readdirSync(migrationsDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const problems = [];
  const versions = new Set();
  let sqlCount = 0;

  for (const entry of entries) {
    if (!entry.isFile()) {
      problems.push(`Unexpected non-file entry in supabase/migrations: ${entry.name}`);
      continue;
    }
    if (!MIGRATION_NAME_PATTERN.test(entry.name)) {
      problems.push(
        `Invalid migration filename "${entry.name}". Expected <14-digit version>_tfh_admin_<slug>.sql (lower-case ASCII letters, digits, single underscores).`,
      );
      continue;
    }
    sqlCount += 1;
    const version = entry.name.slice(0, 14);
    if (versions.has(version)) {
      problems.push(`Duplicate migration version prefix "${version}" in ${entry.name}.`);
    }
    versions.add(version);
  }

  if (sqlCount === 0) {
    problems.push("No migration files found in supabase/migrations.");
  }

  return problems;
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const migrationsDir = path.join(root, "supabase", "migrations");
  const problems = checkMigrationNames(migrationsDir);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
  console.log("Migration filename check passed.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
