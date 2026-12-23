---
name: frontend-file-structure
description: 用于决定 React 或 Vue 项目中的文件放置位置、评审模块边界或迁移目录结构，涵盖框架路由和导入约定。
---

# Frontend File Structure

## 工作流

只要求评审或建议时保持只读。用户明确要求实现、重构或迁移时才修改文件。

- 单个文件的放置问题只检查实际调用方、相邻文件和相关框架约定。直接给出建议路径、调用依据和何时提升为共享模块，到此结束。
- 评审模块或迁移项目时，结合 `package.json`、应用入口和目录确认框架，检查相关路由、状态、构建、导入别名、组件和测试。
- 保留可维护的现有约定。只处理难以查找、重复导入、跨层依赖、组件目录过大或违反框架要求的问题。

## 推荐结构

默认尊重项目已有应用根目录。普通 Vite、React Router 或 Vue Router 项目通常使用 `src`；Next.js App Router 可能使用根目录或 `src/app`；Nuxt 通常使用框架约定的根目录。按职责建立少量顶层目录，只创建真实需要的目录。

```text
src/
  components/
  hooks/ 或 composables/
  helpers/
  utils/
  stores/
  constants.ts
  pages/ 或 views/ 或 routes/ 或框架约定目录
```

将跨页面复用的通用 UI 放到 `components`。React 中跨多个功能复用的 Hook 放到 `hooks`；Vue 中跨多个功能复用的组合式函数放到 `composables`。将项目业务相关的纯函数放到 `helpers`。将跨项目也成立的通用函数放到 `utils`。将 Pinia、Redux、Zustand 等跨页面状态放到项目已有或约定的 `stores`、`store` 或 `state` 目录。将小型全局常量集中到 `constants.ts`；如果常量只服务于一个组件、页面或领域，优先就近放置。

不要提前创建空目录。只有当项目中已经出现对应职责的文件，或迁移步骤马上需要它时，才创建目录。

简单组件保留为单文件。拆分复杂组件时，按框架查看[组件目录示例](references/component-directories.zh-Hans.md)。
保留既有公共入口、导出方式和解析规则，只暴露调用方需要的接口。

## 就近放置与提升

先就近放置，再按真实复用提升。只被一个组件使用的逻辑留在组件目录内。被同一领域多个组件使用时，可以提升到该领域目录。被多个领域或页面使用时，再提升到顶层 `hooks`、`composables`、`helpers`、`utils`、`stores` 或 `components`。

提升前检查引用方向。底层通用模块不应依赖页面、路由或具体业务容器。若提升会引入循环依赖或让命名变得抽象，保持就近放置。

## 导入与别名

优先使用项目已经配置的导入风格。若相对路径频繁出现 `../../..`，建议配置或使用现有路径别名，例如 `@/components/Button`、`@/helpers/category`。

同时更新 TypeScript、bundler、test runner 和 lint 配置中的别名解析。不要只改 `tsconfig.json`，否则测试或运行时可能仍然失败。

谨慎使用宽泛 barrel 文件。目录级 `index.ts` 适合隐藏组件内部结构；全局聚合导出只在公共 API 边界明确时使用。避免让一个顶层 `index.ts` 导出整个应用，因为这会模糊依赖边界并增加循环依赖风险。

Vue 项目如果依赖 Nuxt、unplugin-auto-import 或 unplugin-vue-components 的自动导入，迁移时要同步检查自动导入配置和生成的类型文件。不要在不需要的地方新增手写导入，也不要让自动导入和手写 barrel 同时暴露同一批 API。

## 框架注意事项

React Router、Vue Router、Vite、Next.js、Nuxt、Remix 等框架都有自己的入口和路由约束。框架要求的文件名、默认导出、server/client 边界、自动导入和特殊目录优先于本技能的通用建议。

在 Next.js App Router 中，`app` 目录下的 `page.tsx`、`layout.tsx`、`loading.tsx`、`error.tsx` 等文件按框架约定保留。可在路由段内就近放置 `_components`、`components` 或私有模块，但不要破坏服务端组件与客户端组件边界。

在 Nuxt 中，`pages`、`layouts`、`components`、`composables`、`plugins`、`middleware`、`server` 和 `stores` 等目录有自动注册或运行时语义。不要将这些目录改成普通分层目录，也不要把只应运行在服务端的代码提升到客户端可导入的位置。

在普通 Vite React 或 Vite Vue 项目中，`src/main.tsx`、`src/main.ts`、`src/App.tsx`、`src/App.vue` 和路由入口应保持清晰。若项目使用 `views` 表示路由页面，不要强行改成 `pages`；若项目已经稳定使用 `pages`，也不要仅因 Vue Router 示例常见 `views` 而迁移。

## 评审与迁移交付

评审时用用户的语言说明具体问题、框架依据和最小调整建议。整体迁移时再给出必要的目录树，
先移动边界清晰的低风险文件，最后调整共享模块和别名。每步列出受影响的导入、验证命令和回滚办法。
实际修改后运行相关类型检查、测试或构建，说明结果和未验证项。
