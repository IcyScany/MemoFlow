# MemoFlow

MemoFlow 是一款基于 Electron、React 和 TypeScript 的本地聊天记录整理桌面工具。

## 第一阶段能力

- Electron 主进程、Preload 与 React 渲染进程隔离
- JSON 聊天记录导入
- 微信导出结构的兼容解析与统一数据模型
- SQLite 本地持久化
- 联系人、群聊及时间范围筛选
- 聊天记录预览
- AI 配置页面和连通性测试入口

AI 分析、RAG、多数据源同步等功能暂未启用。

## 开发

```powershell
npm install
npm run dev
```

## 构建

```powershell
npm run build
npm run dist
```

默认内容保存在项目目录的 `data/` 中，包括 SQLite 数据库、导入副本、AI 结果、报告和日志。
可在设置页面选择自定义保存文件夹；配置保存在项目目录的 `.memoflow/settings.json` 中。
