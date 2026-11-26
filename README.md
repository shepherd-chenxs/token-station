<div align="center">
  <img src="icon.svg" alt="Our Free Model — 本地模型控制台" width="120">

# Our Free Model

**简体中文** | [English](README_EN.md)

  <img alt="许可证" src="https://img.shields.io/badge/license-MIT-263146?style=flat-square">
  <img alt="状态" src="https://img.shields.io/badge/status-beta-f0a441?style=flat-square">

</div>

<div align="center">

> 本地模型控制台：把匿名免费池与账号渠道汇入同一份模型清单，
> 并提供 OpenAI 兼容的本地网关。
>
> 模型清单跟随上游刷新，可用性由**你自己这台机器的网络出口**实测得出。

</div>

---

## 快速开始

源码运行：

```powershell
npm ci
npm --prefix packages/standalone ci
node scripts/build-standalone-ui.mjs
npm run start:standalone
```

独立服务默认使用 `~/.our-free-model` 与端口 `18900`，拥有自己的管理密钥与 API Key。
启动后打开终端打印的一次性管理链接即可进入控制台。端口被占用时会自动选择其他可用端口。

桌面安装包与打包步骤见 [PACKAGING.md](PACKAGING.md)，服务参数与验证见
[独立服务说明](packages/standalone/README.md)。

## 功能

- **免费车道**——匿名 Zen 公共免费池，开箱即用，无需账号或 Key。
- **免费账号渠道**——在控制台「免费账号渠道」页面登录厂商账号，管理账号池、模型开关与每日积分。
  实际可用的渠道以页面列表为准；本项目不提供 WorkBuddy / CodeBuddy 与华为云 MaaS。
- **模型清单**——左侧渠道、右侧模型列表；支持搜索、能力与可用状态筛选、虚拟滚动、
  可用性探测与单模型测试。
- **供应商**——内置 70+ 家自带 Key 的提供商，可单独启停、测试、发现模型并覆盖 Base URL。
- **路由组**——把同名模型跨渠道聚合，或配置命名降级链。
- **客户端接入**——一键把本机网关写入 Codex CLI、Claude Code 的配置，并支持漂移检测与断开还原。
- **本地网关**——Chat Completions、Responses 与 Anthropic Messages；支持流式输出、工具调用与思考档位。
- **用量与运行日志**——Token 统计、速度与首字延迟采样，全部数据留在本机。
- **安全边界**——服务只监听回环地址；管理接口使用本机密钥；厂商凭据只保存在数据目录。

## 控制台页面

概览、客户端、模型清单、用量统计、供应商、免费账号渠道、路由组、网关、服务设置。

桌面壳复用同一套独立服务与管理 API，只是把浏览器换成 Tauri 窗口。

## 开发与验证

```powershell
npm run typecheck:standalone
node scripts/build-standalone-ui.mjs --check
node scripts/build-standalone-channels.mjs
npm run test            # 离线套件
npm run test:standalone # 独立服务端到端
npm run test:package    # 打包清单校验
npm run channel-pack    # 重新生成渠道包
```

## 上游来源

- 匿名免费模型来自 [OpenCode Zen](https://opencode.ai)。
- 账号渠道沿用原项目 [Ebony-Vinyl/dsh-our-free-model](https://github.com/Ebony-Vinyl/dsh-our-free-model)
  及其上游渠道包，完整来源与许可见 `vendor/channel-pack/NOTICE.md`。
- 本仓库的独立服务、控制台与管理界面基于同一套服务内核实现。

## 已知边界

- 清单收录不代表实时可用；可用性以本机探测与真实调用结果为准。
- 厂商登录要求、免费额度与服务资格由各厂商决定，可能随时变化。
- 本项目不提供绕过厂商授权或伪造客户端身份的能力。

## 免责声明

本项目仅用于个人学习与研究。使用免费模型与厂商账号时请遵守对应服务条款；
因使用本项目产生的账号风险、数据合规与费用问题由使用者自行承担。

## 安全与隐私

- 管理服务仅监听环回地址，局域网访问需显式开启并单独鉴权。
- 设置、账号凭据、统计与日志保存在本机数据目录，不上传第三方。
- 仓库不包含任何厂商密钥；运行时下载的组件会校验固定大小与 SHA-256。

## 许可证

MIT，见 [LICENSE](LICENSE)。第三方组件许可见 `NOTICE.md` 与 `vendor/` 内随包文件。

## 致谢

感谢 [Ebony-Vinyl/dsh-our-free-model](https://github.com/Ebony-Vinyl/dsh-our-free-model) 原作者与上游贡献者，
以及各渠道包、免费模型网关的维护者。