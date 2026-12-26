import { DrizzleQueryError } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";
import {
  isCheckConstraintError,
  isForeignKeyConstraintError,
  isUniqueConstraintError,
} from "./errors.ts";

describe("SQLite error unwrapping helpers", () => {
  it("matches direct Error instances", () => {
    expect(
      isUniqueConstraintError(new Error("UNIQUE constraint failed: saved_foods.normalized_name")),
    ).toBe(true);
    expect(isForeignKeyConstraintError(new Error("FOREIGN KEY constraint failed"))).toBe(true);
    expect(isCheckConstraintError(new Error("CHECK constraint failed: saved_foods"))).toBe(true);
  });

  it("unwraps DrizzleQueryError.cause and nested cause chains", () => {
    const uniqueCause = new Error("UNIQUE constraint failed: saved_foods.normalized_name");
    const wrappedUnique = new DrizzleQueryError("UPDATE saved_foods SET ...", [], uniqueCause);
    expect(isUniqueConstraintError(wrappedUnique)).toBe(true);
    expect(isForeignKeyConstraintError(wrappedUnique)).toBe(false);
    expect(isCheckConstraintError(wrappedUnique)).toBe(false);

    const fkCause = new Error("FOREIGN KEY constraint failed");
    const midError = new Error("D1 execution error", { cause: fkCause });
    const wrappedFk = new DrizzleQueryError("INSERT INTO meal_entries ...", [], midError);
    expect(isForeignKeyConstraintError(wrappedFk)).toBe(true);

    const checkCause = new Error("CHECK constraint failed: reference_unit = 'serving'");
    const wrappedCheck = new DrizzleQueryError("UPDATE saved_foods SET ...", [], checkCause);
    expect(isCheckConstraintError(wrappedCheck)).toBe(true);
  });

  it("handles cyclic cause references safely without hanging", () => {
    const cyclic: { message: string; cause?: unknown } = {
      message: "Unrelated database error",
    };
    cyclic.cause = cyclic;

    expect(isUniqueConstraintError(cyclic)).toBe(false);
    expect(isForeignKeyConstraintError(cyclic)).toBe(false);
    expect(isCheckConstraintError(cyclic)).toBe(false);
  });

  it("returns false for non-matching errors, primitives, and deep chains past limit", () => {
    expect(isUniqueConstraintError(null)).toBe(false);
    expect(isUniqueConstraintError(undefined)).toBe(false);
    expect(isUniqueConstraintError(new Error("Database is locked"))).toBe(false);

    let deep: unknown = new Error("UNIQUE constraint failed: saved_foods.normalized_name");
    for (let i = 0; i < 10; i += 1) {
      deep = new Error(`wrapper-${i}`, { cause: deep });
    }
    expect(isUniqueConstraintError(deep)).toBe(false);
  });
});
