import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function resolveImport(fromFile: string, spec: string): { kind: "server-only" } | { kind: "external" } | { kind: "file"; file: string } | { kind: "missing"; spec: string } {
  if (spec === "server-only") return { kind: "server-only" };
  if (!spec.startsWith(".") && !spec.startsWith("@/")) return { kind: "external" };

  const target = spec.startsWith("@/")
    ? path.join(root, spec.slice(2))
    : path.resolve(path.dirname(fromFile), spec);

  for (const candidate of [
    target,
    `${target}.ts`,
    `${target}.tsx`,
    `${target}.js`,
    path.join(target, "index.ts"),
    path.join(target, "index.js"),
  ]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return { kind: "file", file: candidate };
    }
  }

  return { kind: "missing", spec };
}

function collectImportGraph(entry: string) {
  const visited = new Set<string>();
  const serverOnlyImporters: string[] = [];
  const missing: string[] = [];

  const walk = (file: string) => {
    const abs = path.resolve(file);
    if (visited.has(abs)) return;
    visited.add(abs);

    const source = fs.readFileSync(abs, "utf8");
    const re = /(?:import|export)\s+(?:[^'"\n]*from\s+)?["']([^"']+)["']/g;
    for (const match of source.matchAll(re)) {
      const resolved = resolveImport(abs, match[1]!);
      if (resolved.kind === "server-only") {
        serverOnlyImporters.push(path.relative(root, abs));
      } else if (resolved.kind === "file") {
        walk(resolved.file);
      } else if (resolved.kind === "missing") {
        missing.push(`${path.relative(root, abs)} -> ${resolved.spec}`);
      }
    }
  };

  walk(entry);
  return {
    filesVisited: [...visited].map((file) => path.relative(root, file)).sort(),
    serverOnlyImporters,
    missing,
  };
}

describe("capture-snapshots Netlify import graph", () => {
  it("does not pull server-only into the standalone function runtime", () => {
    const graph = collectImportGraph(path.join(root, "netlify/functions/capture-snapshots.ts"));

    expect(graph.missing).toEqual([]);
    expect(graph.serverOnlyImporters).toEqual([]);
    expect(graph.filesVisited).toEqual([
      "lib/db/connection.ts",
      "lib/lmsr/index.ts",
      "lib/research/snapshots.ts",
      "netlify/functions/capture-snapshots.ts",
    ]);
  });

  it("keeps Next.js database access behind the server-only client wrapper", () => {
    const client = fs.readFileSync(path.join(root, "lib/db/client.ts"), "utf8");
    expect(client).toMatch(/import\s+["']server-only["']/);
    expect(client).toMatch(/from\s+["']\.\/connection["']/);
  });
});
