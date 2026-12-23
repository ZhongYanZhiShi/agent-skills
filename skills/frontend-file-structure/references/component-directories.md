# Component Directory Examples

## React Component Directories

Simple components may remain single files. For complex components, let the directory carry the component name and use short, unambiguous local filenames:

```text
components/
  FileViewer/
    index.tsx
    helpers.ts
    types.ts
    hook.ts
```

The entry file can implement the component directly; add a separate barrel only when a real public API boundary needs one. Preserve the project's named/default export convention and expose only the intended API.

Keep private subcomponents, hooks, helpers, types, and constants local. External callers use the public entry, with an explicit filename when directory imports are unsupported. Keep necessary context in globally visible symbols such as `FileViewer` and `useFileViewer`.

## Vue Component Directories

Simple Vue components may remain single `.vue` files. A complex component can use short local filenames when the project resolver and auto-import rules support them:

```text
components/
  FileViewer/
    index.vue
    helpers.ts
    types.ts
    composable.ts
```

Use explicit `.vue` imports or the existing auto-import convention. Preserve a component-named entry such as `FileViewer.vue` when framework, tooling, or established imports require it. Add `index.ts` only when the public entry needs it, not for uniformity.

Place Vue composables inside the component directory or `composables` according to project convention. Keep a composable used by one component local; promote it only after multiple pages, components, or domains reuse it. Pinia stores usually belong in `stores`, but Nuxt auto-import and directory conventions take priority.
