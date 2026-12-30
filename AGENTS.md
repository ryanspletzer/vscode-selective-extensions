# Selective Extensions - VS Code Extension

A VS Code extension that lets you declare which extensions should be active
per workspace, disabling everything else via CLI relaunch.

## Tech Stack

| Component       | Technology               |
| --------------- | ------------------------ |
| Language        | TypeScript (strict mode) |
| Bundler         | esbuild                  |
| Test framework  | Mocha                    |
| Package manager | Bun (preferred) or npm   |

## Build Commands

Bun is preferred but all commands also work with `npm run`.

```bash
bun install          # Install dependencies
bun run compile      # TypeScript compilation
bun run bundle       # esbuild production bundle
bun run watch        # Watch mode for development
bun run test         # Run Mocha tests
bun run lint         # ESLint
bun run check:scripts  # Type-check and test scripts/
bun run package      # Create .vsix package
```

## Code Style

- TypeScript strict mode (`"strict": true` in tsconfig)
- Follow VS Code extension API patterns and conventions
- Use `vscode.workspace.getConfiguration()` for settings access
- Use `vscode.commands.registerCommand()` for command registration
- Activation event: `onStartupFinished`
- Prefer async/await over raw Promises
- Use `vscode.ExtensionContext` for lifecycle management

## Testing

- Unit tests with Mocha
- VS Code extension integration tests via `@vscode/test-electron`
- Test files live alongside source in `src/test/`
- Run tests: `bun run test` (or `npm run test`)
- Mocha TDD interface (`suite`/`test`, not `describe`/`it`)

## Key File Paths

| Path                    | Purpose                                     |
| ----------------------- | ------------------------------------------- |
| `spec/spec.md`          | Extension specification                     |
| `src/extension.ts`      | Main extension entry point                  |
| `src/config.ts`         | Three-level config cascade reader           |
| `src/relaunch.ts`       | CLI detection and process execution         |
| `src/commands.ts`       | All 5 command handlers                      |
| `src/statusBar.ts`      | Status bar item management                  |
| `src/loopGuard.ts`      | Env var loop prevention                     |
| `src/logger.ts`         | Output Channel wrapper                      |
| `src/test/`             | Test files                                  |
| `package.json`          | Extension manifest and contribution points  |
| `CHANGELOG.md`          | Keep a Changelog format, update per release |
| `CONTRIBUTING.md`       | Contributor guide and PR guidelines         |
| `README.md`             | User-facing documentation                   |
| `docs/`                 | Brainstorms, plans, solutions, publishing   |
| `SECURITY.md`           | Security policy (private vuln reporting)    |
| `.github/workflows/`    | CI (`ci.yml`) and CodeQL (`codeql.yml`)     |
| `scripts/`              | Repo tooling run by workflows, with tests   |
| `.github/dependabot.yml`| Dependabot config (Bun + GitHub Actions)    |
| `esbuild.mjs`           | esbuild bundler config                      |
| `eslint.config.mjs`     | ESLint flat config                          |
| `.vscodeignore`         | Files excluded from .vsix package           |
| `.markdownlint.yaml`    | markdownlint configuration                  |
| `tsconfig.json`         | TypeScript compiler config (strict mode)    |
| `.editorconfig`         | Editor formatting defaults                  |

## Architecture

The extension follows this flow on workspace open:

1. Read config from three-level cascade (user settings.json,
   workspace settings.json, .vscode/selective-extensions.json)
2. Resolve `enabled` (highest-specificity wins); stop if false
3. Merge `enabledExtensions` (union of all levels) plus implicit
   includes (self, active color theme, icon theme); stop if empty
4. Check loop guard env var (`SELECTIVE_EXTENSIONS_APPLIED`);
   stop if already relaunched
5. Compute `disableList = allInstalled - enableList`; stop if empty
6. Detect remote session; skip relaunch if remote
7. Check `autoApply`; stop if false (wait for manual Apply command)
8. Show notification with Apply Now / Skip
9. Relaunch via `code --reuse-window` with `--disable-extension` flags

## Configuration Cascade

Three levels, highest specificity wins for scalars, union for arrays:

| Priority | Source                              | Audience             |
| -------- | ----------------------------------- | -------------------- |
| 1 (low)  | User `settings.json`                | Personal global base |
| 2        | Workspace `.vscode/settings.json`   | Team / shared        |
| 3 (high) | `.vscode/selective-extensions.json` | Personal per-project |

Settings in `settings.json` use the `selectiveExtensions.*` namespace.
The dedicated file uses bare keys (no namespace).

Settings: `enabled`, `enabledExtensions`, `autoApply`, `includeBuiltins`

## Changelog

The project maintains a `CHANGELOG.md` following
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format
and [Semantic Versioning](https://semver.org/).

- Update `CHANGELOG.md` for every user-facing change
- Group entries under `Added`, `Changed`, `Deprecated`, `Removed`,
  `Fixed`, or `Security`
- Place new entries under an `[Unreleased]` heading until a version is cut

## CI and Security

GitHub Actions workflows in `.github/workflows/`:

- **`ci.yml`** — runs on push and PR: install, lint, compile, bundle, test,
  plus markdownlint, actionlint, zizmor, typos, and a betterleaks history scan
- **`codeql.yml`** — CodeQL static analysis for JavaScript/TypeScript
  (push, PR, weekly schedule)
- **`release.yml`** — publishes to VS Code Marketplace and Open VSX
  on `v*` tag push, creates GitHub Release with `.vsix` asset

- **`dependency-submission.yml`** — on pushes to `main` that change `bun.lock`,
  submits the resolved packages to GitHub's dependency graph
  (`scripts/submit-dependencies.ts`), so Dependabot alerts cover transitive packages;
  GitHub itself reads `package.json` but not `bun.lock`

Dependabot (`.github/dependabot.yml`) opens weekly PRs for Bun and
GitHub Actions dependency updates.

The same checks run locally:

```bash
uvx --exclude-newer "3 days" zizmor@1.33.1 .github/   # workflow audit (.github/zizmor.yml)
uvx --exclude-newer "3 days" typos@1.53.0             # spelling (.typos.toml)
uvx --exclude-newer "3 days" --from betterleaks-cli@2.0.3 betterleaks git . --redact --no-banner
actionlint
npx --yes markdownlint-cli2@0.24.2 "**/*.md" "#node_modules"
```

Security policy (`SECURITY.md`) directs reporters to GitHub private
vulnerability reporting.

## PR Readiness Checklist

Before opening a pull request, walk through every item below.
Skip a row only if the change genuinely does not apply
(e.g., a docs-only PR can skip "Tests pass").

### Code quality

- [ ] `bun run lint` passes with no errors or warnings
- [ ] `bun run compile` succeeds (no TypeScript errors)
- [ ] `bun run bundle` succeeds (esbuild produces output)
- [ ] `bun run test` passes (all Mocha suites green)
- [ ] `bun run check:scripts` passes if `scripts/` changed

### Tests

- [ ] New or changed behavior has corresponding tests in `src/test/`
- [ ] Tests use Mocha TDD interface (`suite`/`test`, not `describe`/`it`)

### Documentation

- [ ] `CHANGELOG.md` updated under `[Unreleased]` for user-facing changes
- [ ] `README.md` updated if commands, settings, or user-visible behavior changed
- [ ] `spec/spec.md` updated if the change alters the extension specification

### Manifest and packaging

- [ ] `package.json` updated if new commands, settings, activation events,
  or version bump are needed
- [ ] `.vscodeignore` reviewed if new top-level files or directories were added
- [ ] `bun run package` builds a valid `.vsix` (spot-check for new features)

### Markdown

- [ ] All Markdown files pass `markdownlint-cli2`
  (run the markdown linter fixer skill or `npx markdownlint-cli2`)

### Commits and branch

- [ ] Commits follow [conventional commits](https://www.conventionalcommits.org/)
- [ ] Branch is named `feature/<description>` (or `fix/`, `docs/`, etc.)
- [ ] Branch is up to date with `main` (merge, not rebase)

## Git Workflow

- Main branch: `main`
- Feature branches: `feature/<description>`
- Conventional commits preferred
- Run `bun run lint` and `bun run test` before committing
