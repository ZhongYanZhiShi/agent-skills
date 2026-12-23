---
name: frontend-file-structure
description: Use when deciding where frontend files belong, reviewing module boundaries, or migrating a React or Vue app's directory structure, including framework routing and import conventions.
---

# Frontend File Structure

## Workflow

Keep reviews and recommendations read-only. Edit only for explicit implementation, refactoring, or migration requests.

- For a placement question about one file, inspect its callers, neighboring files, and relevant framework conventions. Give the suggested path, the callers that justify it, and when to promote it to shared code. Stop there.
- For module reviews or migrations, cross-check `package.json`, entry points, and directories. Inspect affected routes, state, build settings, import aliases, components, and tests.
- Preserve maintainable local conventions. Address concrete navigation, duplication, dependency, component size, or framework problems.

## Recommended Structure

Respect the project's current application root. Typical Vite, React Router, and Vue Router projects use `src`; Next.js App Router may use root-level `app` or `src/app`; Nuxt normally uses its framework-defined root. Create only the few top-level directories that current responsibilities require.

```text
src/
  components/
  hooks/ or composables/
  helpers/
  utils/
  stores/
  constants.ts
  pages/ or views/ or routes/ or framework-defined directories
```

Put general UI reused across pages in `components`. Put React hooks shared by multiple features in `hooks`, and Vue composables shared by multiple features in `composables`. Put project-specific pure business functions in `helpers`; put truly project-independent utilities in `utils`. Keep cross-page Pinia, Redux, or Zustand state in the project's existing `stores`, `store`, or `state` directory. Small global constants may live in `constants.ts`; constants used by only one component, page, or domain should stay colocated.

Do not create empty directories in advance. Create a directory only when matching files already exist or an immediate migration step needs it.

Keep simple components in one file. When splitting a complex component, consult the matching
[React](references/component-directories.md#react-component-directories) or [Vue](references/component-directories.md#vue-component-directories) example.
Preserve public entries, exports, and resolver conventions. Expose only what callers need.

## Colocation and Promotion

Colocate first and promote only after real reuse appears. Logic used by one component stays in its directory. Logic shared by several components in one domain may move to the domain directory. Promote to top-level `hooks`, `composables`, `helpers`, `utils`, `stores`, or `components` only when multiple domains or pages share it.

Check dependency direction before promotion. Low-level shared modules must not depend on pages, routes, or concrete business containers. Keep code colocated if promotion would introduce a cycle or require vague naming.

## Imports and Aliases

Prefer the project's configured import style. When relative imports repeatedly contain `../../..`, recommend an existing or new path alias such as `@/components/Button` or `@/helpers/category`.

Update alias resolution in TypeScript, the bundler, test runner, and lint configuration together. Updating only `tsconfig.json` may leave tests or runtime resolution broken.

Use broad barrel files carefully. Directory-level `index.ts` files are useful for hiding component internals; global aggregate exports are appropriate only at a clear public API boundary. Avoid a top-level `index.ts` that exports the entire application because it obscures dependencies and increases cycle risk.

For Vue projects using Nuxt, `unplugin-auto-import`, or `unplugin-vue-components`, inspect auto-import configuration and generated type files during migration. Do not add unnecessary manual imports or expose the same APIs through both auto-imports and handwritten barrels.

## Framework Considerations

React Router, Vue Router, Vite, Next.js, Nuxt, Remix, and similar frameworks define their own entry-point and routing constraints. Required filenames, default exports, server/client boundaries, auto-imports, and special directories take priority over this skill's general guidance.

In Next.js App Router, preserve conventional files such as `page.tsx`, `layout.tsx`, `loading.tsx`, and `error.tsx` under `app`. Route segments may contain colocated `_components`, `components`, or private modules, but must preserve server and client component boundaries.

In Nuxt, directories such as `pages`, `layouts`, `components`, `composables`, `plugins`, `middleware`, `server`, and `stores` have auto-registration or runtime semantics. Do not turn them into generic layer directories or promote server-only code into a client-importable location.

In standard Vite React or Vite Vue projects, keep `src/main.tsx`, `src/main.ts`, `src/App.tsx`, `src/App.vue`, and routing entry points clear. Do not rename stable `views` conventions to `pages`, or vice versa, merely because examples for another project use the other name.

## Reviews and Migrations

Report concrete problems, framework evidence, and minimal recommendations in the user's language.
For a full migration, include the necessary target tree. Move low-risk files with clear boundaries first,
then shared modules and aliases. Identify affected imports, checks, and rollback for each step.
After edits, run relevant typechecks, tests, or builds and report results and gaps.
