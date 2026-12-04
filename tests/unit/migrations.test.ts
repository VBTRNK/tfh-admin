import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compareCatalogue } from "../../scripts/catalogue-parity.mjs";
import { checkMigrationNames } from "../../scripts/check-migration-names.mjs";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tfh-admin-mig-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("migration filename and catalogue parity checks (ADR-004)", () => {
  it("accepts the repository's own supabase/migrations directory", () => {
    const dir = path.resolve(import.meta.dirname, "../../supabase/migrations");
    expect(checkMigrationNames(dir)).toEqual([]);
  });

  it("rejects badly named or duplicate-version migrations", () => {
    const dir = makeTempDir();
    writeFileSync(path.join(dir, "20261203120000_wrong_prefix.sql"), "-- x\n");
    writeFileSync(path.join(dir, "20261203_tfh_admin_short.sql"), "-- x\n");
    writeFileSync(path.join(dir, "20261203120000_tfh_admin_ok.sql"), "-- x\n");
    writeFileSync(path.join(dir, "20261203120000_tfh_admin_dup.sql"), "-- x\n");

    const problems = checkMigrationNames(dir);
    expect(problems.length).toBe(3);
    expect(problems.some((p) => p.includes("wrong_prefix"))).toBe(true);
    expect(problems.some((p) => p.includes("short"))).toBe(true);
    expect(problems.some((p) => p.includes("Duplicate migration version"))).toBe(true);
  });

  it("detects missing and drifted catalogue copies", () => {
    const source = makeTempDir();
    const catalogue = makeTempDir();

    writeFileSync(path.join(source, "20261203120000_tfh_admin_foundation.sql"), "select 1;\n");
    writeFileSync(path.join(source, "20261204120000_tfh_admin_next.sql"), "select 2;\n");

    writeFileSync(path.join(catalogue, "20261203120000_tfh_admin_foundation.sql"), "select 1;\n");

    const missing = compareCatalogue(source, catalogue);
    expect(missing.problems).toEqual([
      "20261204120000_tfh_admin_next.sql is not in the catalogue. Merge its VBTRNK/supabase PR first.",
    ]);

    writeFileSync(path.join(catalogue, "20261204120000_tfh_admin_next.sql"), "select 3;\n");
    const drifted = compareCatalogue(source, catalogue);
    expect(drifted.problems).toEqual([
      "20261204120000_tfh_admin_next.sql differs from the catalogue copy. Migrations are copied unchanged.",
    ]);

    writeFileSync(path.join(catalogue, "20261204120000_tfh_admin_next.sql"), "select 2;\n");
    const clean = compareCatalogue(source, catalogue);
    expect(clean.problems).toEqual([]);
    expect(clean.count).toBe(2);
  });
});
