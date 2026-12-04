// Catalogue parity (ADR-004, after VBTRNK/cnc ADR-010 and VBTRNK/kut ADR-144):
// every migration in this repo must exist, byte-identical, in the `VBTRNK/supabase`
// catalogue's `main`, from where `apply-migrations` applies it.
// CI checks out the catalogue's main; locally, pass a sibling checkout:
//   node scripts/catalogue-parity.mjs --catalogue ..\supabase
// A new migration stays red here until its catalogue PR merges.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIGRATION_NAME_PATTERN } from "./check-migration-names.mjs";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Compares this repo's migrations with the catalogue's copies. */
export function compareCatalogue(sourceDir, catalogueDir) {
  const problems = [];
  const records = [];
  const names = readdirSync(sourceDir)
    .filter((name) => name.endsWith(".sql"))
    .sort();

  for (const name of names) {
    if (!MIGRATION_NAME_PATTERN.test(name)) {
      problems.push(`${name} does not match <14-digit version>_tfh_admin_<slug>.sql.`);
      continue;
    }
    const central = path.join(catalogueDir, name);
    if (!existsSync(central)) {
      problems.push(`${name} is not in the catalogue. Merge its VBTRNK/supabase PR first.`);
      continue;
    }
    const sourceHash = sha256(readFileSync(path.join(sourceDir, name)));
    if (sha256(readFileSync(central)) !== sourceHash) {
      problems.push(`${name} differs from the catalogue copy. Migrations are copied unchanged.`);
      continue;
    }
    records.push(`${name}:${sourceHash}`);
  }
  return { problems, count: names.length, aggregate: sha256(records.join("\n")) };
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const flag = process.argv.indexOf("--catalogue");
  const checkout = flag === -1 ? undefined : process.argv[flag + 1];
  if (!checkout) {
    console.error(
      "Usage: node scripts/catalogue-parity.mjs --catalogue <VBTRNK/supabase checkout>",
    );
    process.exit(2);
  }
  const catalogueDir = path.resolve(checkout, "supabase", "migrations");
  if (!existsSync(catalogueDir)) {
    console.error(`No supabase/migrations directory under ${checkout}.`);
    process.exit(2);
  }
  const { problems, count, aggregate } = compareCatalogue(
    path.join(root, "supabase", "migrations"),
    catalogueDir,
  );
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
  console.log(`Catalogue parity passed: ${count} migrations, aggregate sha256 ${aggregate}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
