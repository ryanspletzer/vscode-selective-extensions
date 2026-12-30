/**
 * Submit the packages bun.lock resolves to GitHub's dependency graph.
 *
 * GitHub reads package.json but not bun.lock, so on its own the graph (and
 * the Dependabot alerts built on it) only sees direct dependencies. This
 * sends the full resolved tree through the dependency submission API.
 *
 * Run it with Bun. Without --apply it prints what it would submit and
 * changes nothing:
 *
 *   bun run scripts/submit-dependencies.ts            # dry run
 *   bun run scripts/submit-dependencies.ts --json     # dry run, print the manifest
 *   bun run scripts/submit-dependencies.ts --apply    # submit (in GitHub Actions)
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

// The repo has no Bun type package; this is the one Bun API used here.
declare const Bun: { JSONC: { parse(text: string): unknown } };

const DETECTOR = {
  name: "bun-lock-dependency-submission",
  version: "1.0.0",
  url: "https://github.com/ryanspletzer/vscode-selective-extensions/blob/main/scripts/submit-dependencies.ts",
};

/** The only bun.lock layout this script has been written against. */
const SUPPORTED_LOCKFILE_VERSION = 1;

type DependencyMap = Record<string, string>;

interface DependencyGroups {
  name?: string;
  dependencies?: DependencyMap;
  devDependencies?: DependencyMap;
  optionalDependencies?: DependencyMap;
  peerDependencies?: DependencyMap;
}

export interface BunLock {
  lockfileVersion: number;
  workspaces: Record<string, DependencyGroups>;
  /** Key is the install path ("a", "a/b", "@scope/a/b"); the first element is "name@version". */
  packages: Record<string, unknown[]>;
}

export interface ResolvedDependency {
  package_url: string;
  relationship: "direct" | "indirect";
  scope: "runtime" | "development";
  dependencies: string[];
}

export interface Manifest {
  /** Keyed by package URL. */
  resolved: Record<string, ResolvedDependency>;
  /** "name@spec" of each entry that is not a registry package (workspace, git, file, link). */
  skipped: string[];
}

/** Checks the parsed lockfile has the shape this script reads; throws when it does not. */
export function asBunLock(value: unknown): BunLock {
  if (typeof value !== "object" || value === null) {
    throw new Error("bun.lock did not parse to an object");
  }
  const lock = value as Partial<BunLock>;
  if (lock.lockfileVersion !== SUPPORTED_LOCKFILE_VERSION) {
    throw new Error(
      `bun.lock has lockfileVersion ${String(lock.lockfileVersion)}; this script reads version ` +
        `${SUPPORTED_LOCKFILE_VERSION}. Check the new layout and update scripts/submit-dependencies.ts.`,
    );
  }
  if (typeof lock.workspaces !== "object" || lock.workspaces === null) {
    throw new Error("bun.lock has no workspaces object");
  }
  if (typeof lock.packages !== "object" || lock.packages === null) {
    throw new Error("bun.lock has no packages object");
  }
  return lock as BunLock;
}

/** Splits "name@version" at the last "@", so a scoped name keeps its leading one. */
export function splitSpec(spec: string): { name: string; version: string } {
  const at = spec.lastIndexOf("@");
  if (at <= 0) {
    throw new Error(`bun.lock package entry is not "name@version": ${spec}`);
  }
  return { name: spec.slice(0, at), version: spec.slice(at + 1) };
}

export function packageUrl(name: string, version: string): string {
  const encodedName = name.startsWith("@") ? `%40${name.slice(1)}` : name;
  return `pkg:npm/${encodedName}@${encodeURIComponent(version)}`;
}

/** The install path one package up: "a/b" gives "a", "a/@s/b" gives "a", "@s/a" gives "". */
export function parentKey(key: string): string {
  const segments = key.split("/");
  segments.pop();
  if (segments.at(-1)?.startsWith("@")) {
    segments.pop();
  }
  return segments.join("/");
}

/**
 * Finds the entry a dependency resolves to from a given install path:
 * the copy nested deepest under that path wins, then each parent, then the root.
 */
export function resolveKey(
  packages: Record<string, unknown[]>,
  fromKey: string,
  dependencyName: string,
): string | undefined {
  let base = fromKey;
  for (;;) {
    const candidate = base === "" ? dependencyName : `${base}/${dependencyName}`;
    if (Object.hasOwn(packages, candidate)) {
      return candidate;
    }
    if (base === "") {
      return undefined;
    }
    base = parentKey(base);
  }
}

function names(...groups: (DependencyMap | undefined)[]): string[] {
  return groups.flatMap((group) => Object.keys(group ?? {}));
}

function metadata(entry: unknown[]): DependencyGroups {
  const found = entry.find(
    (part) => typeof part === "object" && part !== null && !Array.isArray(part),
  );
  return (found ?? {}) as DependencyGroups;
}

/** Turns a parsed bun.lock into the resolved-package map the submission API takes. */
export function buildManifest(lock: BunLock): Manifest {
  const { packages } = lock;

  // Registry packages get a package URL; anything else is listed as skipped.
  const urls = new Map<string, string>();
  const skipped: string[] = [];
  for (const [key, entry] of Object.entries(packages)) {
    const spec = entry[0];
    if (typeof spec !== "string") {
      throw new Error(`bun.lock package "${key}" does not start with "name@version"`);
    }
    const { name, version } = splitSpec(spec);
    if (/^\d/.test(version)) {
      urls.set(key, packageUrl(name, version));
    } else {
      skipped.push(spec);
    }
  }

  // Edges between install paths. An optional or peer dependency that was not
  // installed has no entry, so it resolves to nothing and is left out.
  const edges = new Map<string, string[]>();
  for (const key of urls.keys()) {
    const meta = metadata(packages[key]);
    const targets = names(meta.dependencies, meta.optionalDependencies, meta.peerDependencies)
      .map((name) => resolveKey(packages, key, name))
      .filter((target): target is string => target !== undefined && urls.has(target));
    edges.set(key, targets);
  }

  // What the workspaces ask for by name: these are the direct dependencies.
  const direct = new Set<string>();
  const runtimeRoots: string[] = [];
  for (const [path, workspace] of Object.entries(lock.workspaces)) {
    const from = path === "" ? "" : (workspace.name ?? "");
    const runtime = names(
      workspace.dependencies,
      workspace.optionalDependencies,
      workspace.peerDependencies,
    );
    for (const name of [...runtime, ...names(workspace.devDependencies)]) {
      const key = resolveKey(packages, from, name);
      if (key !== undefined && urls.has(key)) {
        direct.add(key);
        if (runtime.includes(name)) {
          runtimeRoots.push(key);
        }
      }
    }
  }

  // Runtime is everything reachable from a non-dev dependency; the rest is development.
  const runtime = new Set<string>();
  const queue = [...runtimeRoots];
  for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
    if (!runtime.has(key)) {
      runtime.add(key);
      queue.push(...(edges.get(key) ?? []));
    }
  }

  // The same name@version can be installed at several paths; merge those.
  const resolved: Record<string, ResolvedDependency> = {};
  for (const [key, url] of urls) {
    const entry = (resolved[url] ??= {
      package_url: url,
      relationship: "indirect",
      scope: "development",
      dependencies: [],
    });
    if (direct.has(key)) {
      entry.relationship = "direct";
    }
    if (runtime.has(key)) {
      entry.scope = "runtime";
    }
    const targets = (edges.get(key) ?? []).map((target) => urls.get(target) as string);
    entry.dependencies = [...new Set([...entry.dependencies, ...targets])].sort();
  }

  return { resolved, skipped: skipped.sort() };
}

export async function readLock(path: string): Promise<BunLock> {
  // bun.lock is JSON with trailing commas, which JSON.parse rejects.
  return asBunLock(Bun.JSONC.parse(await readFile(path, "utf8")));
}

function summary(lockfile: string, manifest: Manifest): string {
  const all = Object.values(manifest.resolved);
  const count = (test: (dependency: ResolvedDependency) => boolean): number =>
    all.filter(test).length;
  return (
    `${lockfile} resolves ${all.length} packages ` +
    `(${count((d) => d.relationship === "direct")} direct, ` +
    `${count((d) => d.relationship === "indirect")} indirect; ` +
    `${count((d) => d.scope === "runtime")} runtime, ` +
    `${count((d) => d.scope === "development")} development); ` +
    `${manifest.skipped.length} non-registry entries skipped`
  );
}

function requireEnv(...keys: string[]): Record<string, string> {
  const missing = keys.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(
      `--apply needs ${missing.join(", ")} in the environment; GitHub Actions sets these.`,
    );
  }
  return Object.fromEntries(keys.map((key) => [key, process.env[key] as string]));
}

async function submit(lockfile: string, manifest: Manifest): Promise<string> {
  const env = requireEnv("GITHUB_TOKEN", "GITHUB_REPOSITORY", "GITHUB_SHA", "GITHUB_REF");
  const apiUrl = process.env.GITHUB_API_URL ?? "https://api.github.com";
  const runId = process.env.GITHUB_RUN_ID ?? "local";
  const snapshot = {
    version: 0,
    sha: env.GITHUB_SHA,
    ref: env.GITHUB_REF,
    job: {
      // GitHub keeps the newest snapshot per correlator and detector.
      correlator: `${process.env.GITHUB_WORKFLOW ?? "local"} ${process.env.GITHUB_JOB ?? "local"}`,
      id: runId,
    },
    detector: DETECTOR,
    scanned: new Date().toISOString(),
    manifests: {
      [lockfile]: {
        name: lockfile,
        file: { source_location: lockfile },
        resolved: manifest.resolved,
      },
    },
  };

  const response = await fetch(
    `${apiUrl}/repos/${env.GITHUB_REPOSITORY}/dependency-graph/snapshots`,
    {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        "Content-Type": "application/json",
        "User-Agent": DETECTOR.name,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify(snapshot),
    },
  );
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`GitHub rejected the snapshot: HTTP ${response.status} ${body}`);
  }
  const result = JSON.parse(body) as { id?: number; result?: string };
  return `snapshot ${String(result.id)} (${String(result.result)})`;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      apply: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      lockfile: { type: "string", default: "bun.lock" },
    },
  });

  const manifest = buildManifest(await readLock(values.lockfile));
  if (values.json) {
    console.log(JSON.stringify(manifest, null, 2));
  }
  if (!values.apply) {
    console.log(`dry-run: ${summary(values.lockfile, manifest)}`);
    console.log("Nothing was submitted. Re-run with --apply to submit.");
    return;
  }
  const outcome = await submit(values.lockfile, manifest);
  console.log(`submitted: ${outcome}; ${summary(values.lockfile, manifest)}`);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(`failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
