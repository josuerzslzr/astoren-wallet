// Every contract schema carries a unique `.meta({ id })`, which becomes its
// OpenAPI component name. zod's registry silently overwrites a duplicate id,
// so this walks the exports (and the schemas nested in them) itself.
import { describe, expect, test } from "vitest";
import { z } from "zod";
import * as contracts from "../src/index.ts";

/** Every distinct schema instance reachable from `roots`, nested ones included. */
function collectSchemas(roots: readonly unknown[]): Set<z.ZodType> {
  const seen = new Set<z.ZodType>();
  const visitValue = (value: unknown, depth: number): void => {
    if (depth > 50 || value === null || typeof value !== "object") return;
    if (value instanceof z.ZodType) {
      if (seen.has(value)) return;
      seen.add(value);
      for (const child of Object.values(value._zod.def)) {
        visitValue(child, 0);
      }
      return;
    }
    // Plain containers inside a def: an object's shape, a union's options, …
    if (
      Array.isArray(value) ||
      Object.getPrototypeOf(value) === Object.prototype
    ) {
      for (const child of Object.values(value)) visitValue(child, depth + 1);
    }
  };
  roots.forEach((root) => visitValue(root, 0));
  return seen;
}

/** Ids carried by more than one distinct schema instance. */
function duplicateIds(schemas: Iterable<z.ZodType>): string[] {
  const owners = new Map<string, number>();
  for (const schema of schemas) {
    const id = schema.meta()?.id;
    if (typeof id === "string") owners.set(id, (owners.get(id) ?? 0) + 1);
  }
  return [...owners].filter(([, count]) => count > 1).map(([id]) => id);
}

const exportedSchemas = Object.entries(
  contracts as Record<string, unknown>,
).filter(
  (entry): entry is [string, z.ZodType] => entry[1] instanceof z.ZodType,
);

describe("contract schema ids", () => {
  test("the walk finds the exported schemas", () => {
    expect(exportedSchemas.length).toBeGreaterThan(0);
  });

  test("every exported schema has an id", () => {
    const missing = exportedSchemas
      .filter(([, schema]) => typeof schema.meta()?.id !== "string")
      .map(([name]) => name);
    expect(missing).toEqual([]);
  });

  test("no two contract schemas share an id", () => {
    const schemas = collectSchemas(exportedSchemas.map(([, s]) => s));
    expect(duplicateIds(schemas)).toEqual([]);
  });

  test("the check catches a duplicate, nested ones included", () => {
    const a = z.object({ x: z.string() }).meta({ id: "DupProbe" });
    const b = z.object({ y: z.number() }).meta({ id: "DupProbe" });
    const wrapper = z.object({ inner: z.array(b).optional() });
    expect(duplicateIds(collectSchemas([a, wrapper]))).toEqual(["DupProbe"]);
  });
});
