# 组件目录示例

## React 组件目录

简单组件可以保留为单文件。复杂组件让目录表达组件名，局部文件使用最短且无歧义的名称：

```text
components/
  FileViewer/
    index.tsx
    helpers.ts
    types.ts
    hook.ts
```

入口文件可直接实现组件；只有真实公共接口边界需要时才增加单独的 barrel。保留项目的命名或默认导出惯例，只暴露预期接口。

私有子组件、hook、helper、类型和常量就近放置。外部调用者使用公共入口；不支持目录导入时写明文件名。全局可见符号仍保留必要上下文，例如 `FileViewer` 和 `useFileViewer`。

## Vue 组件目录

简单 Vue 组件可以保留为单个 `.vue` 文件。项目解析和自动导入规则支持时，复杂组件可使用简短的局部文件名：

```text
components/
  FileViewer/
    index.vue
    helpers.ts
    types.ts
    composable.ts
```

使用显式 `.vue` 导入或现有自动导入约定。框架、工具或既有导入要求组件同名入口时，保留 `FileViewer.vue` 等名称。只有公共入口确实需要时才增加 `index.ts`，不为统一形式而添加。

Vue 的组合式函数按项目约定放在组件目录内或 `composables`。只服务于一个组件的组合式函数留在组件目录内；被多个页面、组件或领域复用时再提升。Pinia store 通常放在 `stores`，但 Nuxt 项目要优先尊重 Nuxt 自动导入和目录约定。
