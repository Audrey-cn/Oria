# Resources

本目录存放应用运行时需要的二进制资源和静态文件。

## 目录结构

```
resources/
├── README.md
└── binaries/
    └── (可执行文件将放在这里)
```

## 资源列表

| 资源   | 说明                           | 平台    |
| ------ | ------------------------------ | ------- |
| rg.exe | ripgrep 搜索工具（Codex 同款） | Windows |

## 使用方式

Electron 主进程通过 `app.getAppPath()` 或 `app.getAppPath()` 访问此目录。
