<div align="center">
  <img src="icon.svg" alt="词元驿站" width="120">

# 词元驿站

**简体中文** | [English](README_EN.md)

本地模型控制台：统一接入匿名免费池与账号渠道，提供模型清单、可用性探测、用量统计与 OpenAI 兼容本地网关。

</div>

## 功能

- **免费车道**：匿名免费池，开箱即用，无需账号或 Key。
- **免费账号渠道**：登录厂商账号，管理账号池、模型开关与每日积分。
- **模型清单**：按渠道浏览模型，支持搜索、筛选与可用性探测。
- **供应商**：内置 70+ 家自带 Key 的提供商，可单独启停与配置。
- **路由组**：把同名模型跨渠道聚合，或配置命名降级链。
- **客户端接入**：一键把本机网关写入 Codex CLI、Claude Code 配置。
- **本地网关**：Chat Completions、Responses 与 Anthropic Messages，支持流式输出与工具调用。
- **用量统计**：Token、速度与首字延迟采样，数据全部留在本机。

## 安装

桌面安装包从 [Releases](https://github.com/shepherd-chenxs/token-station/releases) 下载
`token-station_*_x64-setup.exe`。源码运行：

```powershell
npm ci
npm --prefix packages/standalone ci
node scripts/build-standalone-ui.mjs
npm run start:standalone
```

构建与验证细节见 [PACKAGING.md](PACKAGING.md)。

## 许可证

MIT，见 [LICENSE](LICENSE)。第三方组件许可见
[vendor/channel-pack/NOTICE.md](vendor/channel-pack/NOTICE.md) 与 `vendor/` 内随包文件。