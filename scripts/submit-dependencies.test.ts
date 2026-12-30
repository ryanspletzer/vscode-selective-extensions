import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { suite, test } from "node:test";

import {
  asBunLock,
  buildManifest,
  packageUrl,
  parentKey,
  readLock,
  resolveKey,
  splitSpec,
  type BunLock,
} from "./submit-dependencies";

const repoRoot = join(import.meta.dirname, "..");

/** A small lockfile: one runtime and one dev dependency, a nested copy, and a workspace link. */
const lock: BunLock = {
  lockfileVersion: 1,
  workspaces: {
    "": {
      name: "fixture",
      dependencies: { app: "^1.0.0" },
      devDependencies: { "@scope/tool": "^2.0.0" },
    },
  },
  packages: {
    app: ["app@1.2.0", "", { dependencies: { shared: "^1.0.0", missing: "^9.0.0" } }, "sha512-a"],
    "app/shared": ["shared@1.5.0", "", {}, "sha512-b"],
    shared: ["shared@2.0.0", "", {}, "sha512-c"],
    "@scope/tool": [
      "@scope/tool@2.3.4",
      "",
      { dependencies: { shared: "^2.0.0" }, peerDependencies: { absent: "*" } },
      "sha512-d",
    ],
    local: ["local@workspace:packages/local"],
  },
};

suite("submit-dependencies", () => {
  test("splitSpec keeps the leading @ of a scoped name", () => {
    assert.deepEqual(splitSpec("@scope/tool@2.3.4"), { name: "@scope/tool", version: "2.3.4" });
    assert.deepEqual(splitSpec("app@1.2.0"), { name: "app", version: "1.2.0" });
    assert.throws(() => splitSpec("app"), /not "name@version"/);
  });

  test("packageUrl encodes the scope and the version", () => {
    assert.equal(packageUrl("@scope/tool", "2.3.4"), "pkg:npm/%40scope/tool@2.3.4");
    assert.equal(packageUrl("app", "1.0.0+build"), "pkg:npm/app@1.0.0%2Bbuild");
  });

  test("parentKey steps up one package, scoped or not", () => {
    assert.equal(parentKey("a/b"), "a");
    assert.equal(parentKey("a/@s/b"), "a");
    assert.equal(parentKey("@s/a/b"), "@s/a");
    assert.equal(parentKey("@s/a"), "");
    assert.equal(parentKey("a"), "");
  });

  test("resolveKey prefers the nested copy, then falls back to the root", () => {
    assert.equal(resolveKey(lock.packages, "app", "shared"), "app/shared");
    assert.equal(resolveKey(lock.packages, "@scope/tool", "shared"), "shared");
    assert.equal(resolveKey(lock.packages, "app", "missing"), undefined);
  });

  test("buildManifest marks relationship, scope, and edges", () => {
    const { resolved, skipped } = buildManifest(lock);
    assert.deepEqual(resolved, {
      "pkg:npm/app@1.2.0": {
        package_url: "pkg:npm/app@1.2.0",
        relationship: "direct",
        scope: "runtime",
        dependencies: ["pkg:npm/shared@1.5.0"],
      },
      "pkg:npm/shared@1.5.0": {
        package_url: "pkg:npm/shared@1.5.0",
        relationship: "indirect",
        scope: "runtime",
        dependencies: [],
      },
      "pkg:npm/shared@2.0.0": {
        package_url: "pkg:npm/shared@2.0.0",
        relationship: "indirect",
        scope: "development",
        dependencies: [],
      },
      "pkg:npm/%40scope/tool@2.3.4": {
        package_url: "pkg:npm/%40scope/tool@2.3.4",
        relationship: "direct",
        scope: "development",
        dependencies: ["pkg:npm/shared@2.0.0"],
      },
    });
    assert.deepEqual(skipped, ["local@workspace:packages/local"]);
  });

  test("buildManifest merges one version installed at two paths", () => {
    const duplicated: BunLock = {
      lockfileVersion: 1,
      workspaces: { "": { dependencies: { a: "^1.0.0" }, devDependencies: { b: "^1.0.0" } } },
      packages: {
        a: ["a@1.0.0", "", { dependencies: { c: "^1.0.0" } }, ""],
        b: ["b@1.0.0", "", { dependencies: { c: "^2.0.0" } }, ""],
        c: ["c@1.0.0", "", {}, ""],
        "b/c": ["c@2.0.0", "", { dependencies: { d: "^1.0.0" } }, ""],
        "b/c/d": ["d@1.0.0", "", {}, ""],
        d: ["d@1.0.0", "", {}, ""],
      },
    };
    const { resolved } = buildManifest(duplicated);
    assert.equal(Object.keys(resolved).length, 5);
    assert.equal(resolved["pkg:npm/d@1.0.0"].scope, "development");
    assert.deepEqual(resolved["pkg:npm/c@2.0.0"].dependencies, ["pkg:npm/d@1.0.0"]);
  });

  test("asBunLock rejects a lockfile version it was not written for", () => {
    assert.throws(() => asBunLock({ ...lock, lockfileVersion: 2 }), /lockfileVersion 2/);
    assert.throws(() => asBunLock(null), /did not parse/);
  });

  test("the repo's own bun.lock is read in full", async () => {
    const manifest = buildManifest(await readLock(join(repoRoot, "bun.lock")));
    const packageJson = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const declared = [
      ...Object.keys(packageJson.dependencies ?? {}),
      ...Object.keys(packageJson.devDependencies ?? {}),
    ];
    const all = Object.values(manifest.resolved);
    const direct = all.filter((dependency) => dependency.relationship === "direct");

    assert.equal(direct.length, declared.length);
    assert.ok(all.length > direct.length, "expected transitive packages");
    assert.deepEqual(manifest.skipped, []);
    // Every edge points at a package that is itself in the manifest.
    for (const dependency of all) {
      for (const target of dependency.dependencies) {
        assert.ok(Object.hasOwn(manifest.resolved, target), `${target} is missing`);
      }
    }
  });
});
