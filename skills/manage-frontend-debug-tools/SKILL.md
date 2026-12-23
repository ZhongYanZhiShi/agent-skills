---
name: manage-frontend-debug-tools
description: Use when choosing, installing, configuring, or updating debugging packages retained in a React or Vue project's package.json, including Next.js and Nuxt. Exclude browser extensions, global tools, and one-off runs.
---

# Manage Frontend Debug Tools

Build the smallest useful project-local debugging toolkit for the detected application. A tool is in
scope only when it is or will be declared in the target project's `dependencies` or `devDependencies`.
An initializer is eligible only when its resulting project dependency and configuration are retained.

## 1. Determine Mode and Scope

Infer one mode:

- **Advise or audit:** inspect and recommend without changing files.
- **Install or set up:** add only packages directly justified by the need and complete their minimum
  configuration.
- **Update or refresh:** update only matching packages already present or explicitly named.

If mutation intent is unclear, remain read-only and show proposed packages and commands. Permission to
install or update includes the target manifest, lockfile, and minimum project configuration. It does
not include framework upgrades, CI, Git hooks, or broad dependency updates.

Keep these outside this skill's current scope:

- browser extensions and standalone DevTools applications;
- global npm, pnpm, Yarn, or Bun installs;
- framework-bundled panels that add no project dependency, such as current Nuxt DevTools;
- transient `npx`, `pnpm dlx`, `yarn dlx`, or `bunx` runs whose package is not retained.

If an excluded tool would be the only sensible answer, report that no eligible project package is
needed. Do not install an inferior package merely to satisfy the scope.

Use the repository or path named by the user; otherwise use the current project. Before mutation, run
`git status --short` when Git is available and preserve unrelated changes.

## 2. Map the Project

Inspect the nearest `package.json`, workspace root manifest, workspace declarations, lockfiles, and
framework configuration.

1. Detect the package manager from the root `packageManager` field, then the authoritative lockfile:
   `pnpm-lock.yaml`, `yarn.lock`, `package-lock.json`, or `bun.lock`/`bun.lockb`. Never create a second
   lockfile.
2. Confirm React from dependencies such as `react`, `react-dom`, `next`, or `@remix-run/react`, plus
   config or source entry points. Confirm Vue from `vue`, `nuxt`, `@vitejs/plugin-vue`, `.vue` files,
   and config. Do not infer a framework from a directory name alone.
3. Record framework, build tool, major versions, scripts, runtime boundaries, and existing debugging,
   test, query, and state packages.
4. In a monorepo, map each frontend application and install into its owning workspace. Use the root
   only when that class of dependency is already centralized there.
5. Preserve pnpm catalogs, Yarn constraints or resolutions, npm overrides, workspace protocols, and
   the repository's exact dependency-range convention.

If no supported frontend is found, stop and report the evidence.

## 3. Match Need to Package

For a symptom or cause alone, diagnose from the code and existing tools. Recommend no install
without a stated need for tooling.

Before recommending or changing packages, read the relevant framework and need in
[the tool catalog](references/tool-catalog.md). Check current official docs, registry metadata,
peer dependencies, and engine requirements. Current evidence overrides the catalog. Reuse an
eligible package first, then recommend at most one package per unmet need.

Only for comparisons, [refresh Stars](references/tool-catalog.md#refreshing-stars) for shortlisted
repositories. Treat popularity separately from compatibility and quality.

## 4. Install or Update Safely

Before mutation, query the selected package's current registry metadata and official compatibility.
Do not upgrade React, Vue, Next.js, Nuxt, Vite, Node.js, or the package manager to accommodate it; pick
a compatible package version or report the constraint.

- Use the repository's package manager and workspace syntax.
- Add a project package with the same dependency type and version-range convention used by the project.
- For scaffolders, inspect `--help`, use a preview when available, and require the
  result to retain the intended package in `package.json`.
- For updates, name only the selected packages. Never run an unscoped `update`, `upgrade`, or dependency
  rewrite.
- Re-run an initializer only when current official docs define it as the supported update path.
- Wire only the configuration required to expose the package. Keep panels and instrumentation
  development-only.

After each package-manager or initializer command, inspect the target manifest, lockfile, and relevant
configuration diff. Stop on unexplained unrelated churn or compatibility conflicts.

## 5. Verify

Run the smallest checks that prove the change:

1. Confirm the intended package and version resolve in the target workspace and are recorded in its
   manifest.
2. Confirm no second lockfile, duplicate plugin, provider, wrapper, script, or panel was created.
3. Run the package's local `--help`, diagnostic command, or nearest affected typecheck, test, or build.
4. For panels or instrumentation, run the development command and verify the app loads and exposes
   the intended signal. Separately check the production entry or build output for disabled tooling.
   Distinguish static checks from runtime observations and flag any unverified side.
5. Inspect the final scoped diff and confirm no unrelated package or framework was upgraded.

## Output

Report the target workspace, relevant framework/version evidence, packages or configuration changed or proposed, and verification results. Include compatibility constraints or skipped work only when they affect the decision.

When comparing candidates, use a table with `Need`, `Package`, and `Decision`; include install/update commands when useful. Add GitHub Stars only for that comparison, with `Stars checked: YYYY-MM-DD`, repository links, and `†` for monorepo counts. Show only the detected framework unless a cross-framework comparison is requested or both exist.

For a direct installation or update, a concise change and verification report is sufficient. Distinguish **recommended**, **installed**, **updated**, **already current**, and **skipped** according to actual results.
