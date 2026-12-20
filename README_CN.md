<div align="center"><a name="readme-top"></a>

[![Open Source Cowork | Eigent AI Workspace][image-head]][eigent-site]

[![][image-seperator]][eigent-site]

<!-- SHIELD GROUP -->

[![][download-shield]][eigent-download]
[![][github-star]][eigent-github]
[![][social-x-shield]][social-x-link]
[![][discord-image]][discord-url]<br>
[![Reddit][reddit-image]][reddit-url]
[![Wechat][wechat-image]][wechat-url]
[![][sponsor-shield]][sponsor-link]
[![][built-with-camel]][camel-github]
[![][join-us-image]][join-us]

</div>

<hr/>
<div align="center">

[English](./README.md) · [Português](./README_PT-BR.md) · **简体中文** · [日本語](./README_JA.md) · [官方网站][eigent-site] · [Eigent CLI](#eigent-cli) · [演示](#演示) · [文档][docs-site] · [反馈][github-issue-link]

</div>
<br/>

**Eigent** 是一款开源Cowork 产品，让你在同一个工作空间里与 AI 智能体协作。你可以先用 **单智能体（Single Agent）** 查资料、编辑文件或调试代码。

遇到更复杂的任务时，切换到 **多智能体团队（Workforce）**。基于 [CAMEL-AI][camel-site] 构建的 Workforce 可以让不同的智能体并行收集资料、分析数据，再把结果整理成一份报告。

### ⭐ 100% 开源 - 🥇 本地部署 - 🏆 MCP 集成

- ✅ **单智能体** - 与一个智能体协作完成具体任务
- ✅ **多智能体团队** - 由多个智能体分工协作
- ✅ **零配置** - 无需技术设置
- ✅ **本地部署**
- ✅ **开源**
- ✅ **模型选择** - 支持云端和本地模型
- ✅ **MCP 集成**
- ✅ **技能集成**
- ✅ **内置浏览器与终端工具包**
- ⏳ **团队功能** - 即将推出
- ✅ **企业版功能** - 单点登录（SSO）、访问控制、监控、评估和定制环境搭建服务

<br/>

[![加入 Eigent 团队][image-join-us]][join-us]

<details>
<summary><kbd>目录</kbd></summary>

#### 目录

- [🚀 快速开始 - 开源 Cowork](#-快速开始---开源 Cowork)
  - [☁️ 云版本](#%EF%B8%8F-%E4%BA%91%E7%89%88%E6%9C%AC)
  - [🏠 自托管（社区版）](#-%E8%87%AA%E6%89%98%E7%AE%A1%E7%A4%BE%E5%8C%BA%E7%89%88)
  - [🏢 企业版](#-%E4%BC%81%E4%B8%9A%E7%89%88)
- [Eigent CLI](#eigent-cli)
- [核心功能](#核心功能)
- [演示](#演示)
- [🛠️ 技术栈](#%EF%B8%8F-%E6%8A%80%E6%9C%AF%E6%A0%88)
  - [后端](#%E5%90%8E%E7%AB%AF)
  - [前端](#%E5%89%8D%E7%AB%AF)
- [🌟 保持领先 - 开源 Cowork](#保持领先---开源 Cowork)
- [🗺️ 路线图 - 开源 Cowork](#️-路线图---开源 Cowork)
- [📖 贡献](#-%E8%B4%A1%E7%8C%AE)
  - [核心贡献者](#%E6%A0%B8%E5%BF%83%E8%B4%A1%E7%8C%AE%E8%80%85)
  - [杰出大使](#%E6%9D%B0%E5%87%BA%E5%A4%A7%E4%BD%BF)
- [生态系统](#%E7%94%9F%E6%80%81%E7%B3%BB%E7%BB%9F)
- [📄 开源许可证](#-%E5%BC%80%E6%BA%90%E8%AE%B8%E5%8F%AF%E8%AF%81)
- [🌐 社区与联系](#-%E7%A4%BE%E5%8C%BA%E4%B8%8E%E8%81%94%E7%B3%BB)

####

<br/>

</details>

## **🚀 快速开始 - 开源 Cowork**

有三种方式开始使用 Eigent：

### ☁️ 云版本

最快体验 Eigent 多智能体 AI 能力的方式是通过我们的云平台，适合希望无需复杂设置即可立即使用的团队和个人。我们将托管模型、API 和云存储，确保 Eigent 流畅运行。

- **即时访问** - 几分钟内开始构建多智能体工作流。
- **托管基础设施** - 我们负责扩展、更新和维护。
- **优先支持** - 订阅后获得工程团队的优先协助。

<div align="right">
<a href="https://www.eigent.ai">Get started at Eigent.ai →</a>
</div>

### 🏠 自托管（社区版）

适合偏好本地控制、数据隐私或定制的用户，此选项适用于需要以下功能的组织：

- **数据隐私** - 敏感数据保留在您的基础设施内。
- **定制化** - 修改和扩展平台以满足需求。
- **成本控制** - 避免大规模部署的持续云费用。

#### 1. 前提条件

- Node.js (版本 18-22) 和 npm

#### 2. 快速开始

```bash
git clone https://github.com/eigent-ai/eigent.git
cd eigent
npm install
npm run dev
```

#### 3. 本地开发(使用完全和云端服务分离的版本)

[server/README_CN.md](./server/README_CN.md)

#### 4. 更新依赖

拉取新代码（`git pull`）后，需要分别更新前端和后端依赖：

```bash
# 1. 更新前端依赖（在项目根目录）
npm install

# 2. 更新后端/Python 依赖（在 backend 目录）
cd backend
uv sync
```

### 🏢 企业版

我们可以根据企业的实际工作流程搭建定制环境，用于测试和评估智能体。

- **企业版功能** - 单点登录（SSO）、访问控制、监控、评估和定制环境搭建服务
- **可扩展的企业部署**
- **协商的 SLA** 和实施服务

📧 如需了解更多详情，请[联系我们的销售团队](https://www.eigent.ai/contact-sales)。

## Eigent CLI

关掉桌面应用后，也能在终端运行任务。Eigent 会在后台启动，并在终端实时显示进度。

**安装 CLI。** 先启动一次 [Eigent 桌面应用][eigent-download]。在 macOS 或 Linux 上运行以下命令，按提示设置 PATH。使用 [Windows](docs/cli.md#with-the-desktop-app) 或想[从源码安装](docs/cli.md#without-the-desktop-app)时，请参阅 CLI 指南。

```bash
~/.eigent/bin/eigent install-path
```

**运行第一个任务。** [配置模型](docs/cli.md#with-no-app-open)后退出桌面应用，在代码仓库目录打开一个新终端。

```bash
eigent run "列出 TODO" --space .
```

`--space .` 指定当前目录为工作目录。默认由单个智能体执行任务，加上 `--mode workforce` 即可让多个智能体分工协作。

**配合桌面应用使用。** 打开**设置 → 通用 → 命令行访问**，重启应用。运行 `eigent tasks` 查看活跃任务，再用 `eigent follow TASK_ID` 跟踪其中一个任务的进度。

[CLI 指南](docs/cli.md) · [权限](docs/cli.md#permissions-and-protected-files) · [JSON 输出和退出码](docs/cli.md#scripts)

## 核心功能

Eigent 完全开源。你可以[查看源码][eigent-github]，也可以[自行部署](https://www.eigent.ai/docs/self-hosting)。

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/single-agent"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/single-agent.webp" alt="新会话中已选择单智能体模式"></a>
      <p><strong><a href="https://www.eigent.ai/docs/single-agent">单智能体</a></strong>
      <br>让一个智能体对比文件并总结改动。</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/workforce"><img src="https://www.eigent.ai/graphics/product-views/cowork.webp" alt="会话中生成的报告和电子表格"></a>
      <p><strong><a href="https://www.eigent.ai/docs/workforce">多智能体团队</a></strong>
      <br>让多个智能体分别收集资料、分析数据，再汇总结果。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/scheduled"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/automation.webp" alt="每周竞品简报及运行记录"></a>
      <p><strong><a href="https://www.eigent.ai/docs/scheduled">自动化</a></strong>
      <br>定时生成周报，或通过 Webhook 触发任务。</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/skills"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/skills.webp" alt="已安装的技能及智能体访问权限"></a>
      <p><strong><a href="https://www.eigent.ai/docs/skills">技能</a></strong>
      <br>将工作流程保存为技能，指定哪些智能体可以使用。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/quick-start"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/new-space.webp" alt="从本地文件夹创建空间"></a>
      <p><strong><a href="https://www.eigent.ai/docs/quick-start">本地工作空间</a></strong>
      <br>使用本地文件夹创建空间，设置智能体的操作权限。</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/models"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/models.webp" alt="模型提供商和默认模型设置"></a>
      <p><strong><a href="https://www.eigent.ai/docs/models">模型选择</a></strong>
      <br>使用自己的 API 密钥连接云端模型，或通过 Ollama 运行本地模型。</p>
    </td>
  </tr>
</table>

## 演示

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/video"><img src="https://cdn.eigent.ai/usecase/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/assets/monthly_dev_reports_automated_eigent_with_deepseek_v4_pro_via_ollama.png" alt="用拉取请求生成开发月报"></a>
      <p><strong>用拉取请求生成开发月报</strong>
      <br><a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/video">▶ 看视频</a> · <a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama">看教程</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents/video"><img src="https://cdn.eigent.ai/usecase/eigent-gemini-managed-agents/assets/eigent-gemini-managed-agents.png" alt="排查 CI 测试失败的原因"></a>
      <p><strong>排查 CI 测试失败的原因</strong>
      <br><a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents/video">▶ 看视频</a> · <a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents">看教程</a></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/organize-desktop-files/video"><img src="https://cdn.eigent.ai/usecase/organize-desktop-files/assets/cowork_organise_folder.png" alt="整理桌面文件"></a>
      <p><strong>整理桌面文件</strong>
      <br><a href="https://www.eigent.ai/use-cases/organize-desktop-files/video">▶ 看视频</a> · <a href="https://www.eigent.ai/use-cases/organize-desktop-files">看教程</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting/video"><img src="https://cdn.eigent.ai/usecase/ticket-management-system-integration-and-reporting/assets/ticket_management_system_integration_and_reporting.png" alt="将工单数据整理成图表"></a>
      <p><strong>将工单数据整理成图表</strong>
      <br><a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting/video">▶ 看视频</a> · <a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting">看教程</a></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games/video"><img src="https://cdn.eigent.ai/usecase/build-10-cny-horse-themed-html5-games/assets/build_10_cny_horse_themed_html5_games.png" alt="制作 10 款春节 HTML5 游戏"></a>
      <p><strong>制作 10 款春节 HTML5 游戏</strong>
      <br><a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games/video">▶ 看视频</a> · <a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games">看教程</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini/video"><img src="https://cdn.eigent.ai/usecase/build-3d-snow-bros-platformer-gemini/assets/build_3d_snow_bros_platformer_gemini.png" alt="开发 3D 平台跳跃游戏"></a>
      <p><strong>开发 3D 平台跳跃游戏</strong>
      <br><a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini/video">▶ 看视频</a> · <a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini">看教程</a></p>
    </td>
  </tr>
</table>

[探索更多使用案例 →](https://www.eigent.ai/use-cases)

## 🛠️ 技术栈

### 后端

- **智能体运行环境** — Python 3.11, CAMEL
- **API** — FastAPI, Uvicorn
- **本地存储** — SQLite
- **Python 包管理** — uv
- **自托管服务端** — FastAPI, SQLModel, PostgreSQL
- **服务端认证** — OAuth 2.0, PyJWT, Passlib

### 前端

- **桌面应用** — Electron
- **界面** — React, TypeScript, Vite
- **UI 组件** — Tailwind CSS, Radix UI, Lucide React
- **动画** — Motion, Framer Motion
- **客户端状态** — Zustand
- **自动化数据与缓存** — TanStack Query

## 🌟 保持领先 - 开源 Cowork

> [!重要]
>
> **给 Eigent 加星标**，您将通过 GitHub 及时收到所有发布通知 ⭐️

![][image-star-us]

## 🗺️ 路线图 - 开源 Cowork

我们的开源 Cowork将继续在社区的参与下发展。以下是接下来的计划：

| 主题               | 问题                                                                               | Discord 频道                                                |
| ------------------ | ---------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| **上下文工程**     | - 提示缓存<br> - 系统提示优化<br> - 工具包文档优化<br> - 上下文压缩                | [**加入 Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **多模态增强**     | - 使用浏览器时更准确的图像理解<br> - 高级视频生成                                  | [**加入 Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **多智能体系统**   | - 工作流支持固定流程<br> - 工作流支持多轮对话                                      | [**加入 Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **浏览器工具包**   | - BrowseComp 集成<br> - 基准测试改进<br> - 禁止重复访问页面<br> - 自动缓存按钮点击 | [**加入 Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **文档工具包**     | - 支持动态文件编辑                                                                 | [**加入 Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **终端工具包**     | - 基准测试改进<br> - Terminal-Bench 集成                                           | [**加入 Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **环境与强化学习** | - 环境设计<br> - 数据生成<br> - 强化学习框架集成（VERL, TRL, OpenRLHF）            | [**加入 Discord →**](https://discord.com/invite/CNcNpquyDc) |

## [🤝 贡献][contribution-link]

我们相信通过开源 Cowork建立信任。您的创意贡献将推动 `Eigent` 的创新。探索我们的 GitHub 问题与项目，加入我们 🤝❤️ [贡献指南][contribution-link]

## Contributors

<a href="https://github.com/eigent-ai/eigent/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=eigent-ai/eigent" />
</a>

Made with [contrib.rocks](https://contrib.rocks).

<br>

## [❤️ 赞助][sponsor-link]

Eigent 基于 [CAMEL-AI.org][camel-ai-org-github] 的研究和基础设施构建。[赞助 CAMEL-AI.org][sponsor-link] 将使 `Eigent` 变得更好。

## **📄 开源许可证**

本仓库采用 [**Eigent 开源许可证**](LICENSE)，基于 Apache 2.0 并附加额外条款。

## 🌐 社区与联系

更多信息请联系 info@eigent.ai

- **GitHub Issues：** 报告错误、请求功能并跟踪开发进度。[提交问题][github-issue-link]

- **Discord：** 获取实时支持、与社区交流并保持更新。[加入我们](https://discord.com/invite/CNcNpquyDc)

- **X (Twitter)：** 关注更新、AI 见解和重要公告。[关注我们][social-x-link]

- **微信社区：** 扫描下方二维码添加我们的微信助手，加入我们的微信社区群。

<div align="center">
  <img src="./src/assets/wechat_qr.jpg" width="200" style="display: inline-block; margin: 10px;">
</div>

<!-- LINK GROUP -->

<!-- Social -->

<!-- camel & eigent -->

<!-- marketing -->

<!-- feature -->

[built-with-camel]: https://img.shields.io/badge/-Built--with--CAMEL-4C19E8.svg?logo=data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMjQ4IiBoZWlnaHQ9IjI3MiIgdmlld0JveD0iMCAwIDI0OCAyNzIiIGZpbGw9Im5vbmUiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+CjxwYXRoIGQ9Ik04LjgzMTE3IDE4LjU4NjVMMCAzMC44MjY3QzUuNDY2OTIgMzUuMDQzMiAxNS4xMzkxIDM4LjgyNTggMjQuODExNCAzNi4yOTU5QzMwLjY5ODggNDAuOTM0MSAzOS42NzAyIDQwLjIzMTMgNDQuMTU1OSA0MC4wOTA4QzQzLjQ1NSA0Ny4zOTk0IDQyLjQ3MzcgNzAuOTU1OCA0NC4xNTU5IDEwNi43MTJDNDUuODM4IDE0Mi40NjggNzEuNzcwOCAxNjYuODY4IDg0LjUyNjkgMTc0LjU5OEw3Ni4wMDAyIDIyMEw4NC41MjY5IDI3MkgxMDguOTE4TDk4LjAwMDIgMjIwTDEwOC45MTggMTc0LjU5OEwxMjkuOTQ0IDI3MkgxNTQuNzU2TDEzNC4xNSAxNzQuNTk4SDE4Ny4xMzdMMTY2LjUzMSAyNzJIMTkxLjc2M0wyMTIuMzY5IDE3NC41OThMMjI2IDIyMEwyMTIuMzY5IDI3MkgyMzcuNjAxTDI0OC4wMDEgMjIwTDIzNy4xOCAxNzQuNTk4QzIzOS4yODMgMTY5LjExNyAyNDAuNDAxIDE2Ni45NzYgMjQxLjgwNiAxNjEuMTA1QzI0OS4zNzUgMTI5LjQ4MSAyMzUuMDc3IDEwMy45MDEgMjI2LjY2NyA5NC40ODRMMjA2LjQ4MSA3My44MjNDMTk3LjY1IDY0Ljk2ODMgMTgyLjUxMSA2NC41NDY3IDE3Mi44MzkgNzIuNTU4MUMxNjUuNzI4IDc4LjQ0NzcgMTYxLjcwMSA3OC43NzI3IDE1NC43NTYgNzIuNTU4MUMxNTEuODEyIDcwLjAyODEgMTQ0LjUzNSA2MS40ODg5IDEzNC45OTEgNTMuNTgzN0MxMjUuMzE5IDQ1LjU3MjMgMTA4LjQ5NyA0OC45NDU1IDEwMi4xODkgNTUuNjkxOUw3My41OTMxIDg0LjM2NDRWNy42MjM0OUw3OS4xMjczIDBDNjAuOTA0MiAzLjY1NDMzIDIzLjgwMjEgOS41NjMwOSAxOS43NjUgMTAuNTc1MUMxNS43Mjc5IDExLjU4NyAxMC43OTM3IDE2LjMzNzcgOC44MzExNyAxOC41ODY1WiIgZmlsbD0id2hpdGUiLz4KPHBhdGggZD0iTTQzLjIwMzggMTguNzE4N0w0OS4wOTEyIDEzLjA0OTNMNTQuOTc4NyAxOC43MTg3TDQ5LjA5MTIgMjQuODI0Mkw0My4yMDM4IDE4LjcxODdaIiBmaWxsPSIjNEMxOUU4Ii8+Cjwvc3ZnPgo=
[camel-ai-org-github]: https://github.com/camel-ai
[camel-github]: https://github.com/camel-ai/camel
[camel-site]: https://www.camel-ai.org
[contribution-link]: https:/github.com/eigent-ai/eigent/blob/master/CONTRIBUTING.md
[discord-image]: https://img.shields.io/discord/1082486657678311454?logo=discord&labelColor=%20%235462eb&logoColor=%20%23f5f5f5&color=%20%235462eb
[discord-url]: https://discord.com/invite/CNcNpquyDc
[docs-site]: https://www.eigent.ai/docs
[download-shield]: https://img.shields.io/badge/Download%20Eigent-363AF5?style=plastic
[eigent-download]: https://www.eigent.ai/download
[eigent-github]: https://github.com/eigent-ai/eigent
[eigent-site]: https://www.eigent.ai
[github-issue-link]: https://github.com/eigent-ai/eigent/issues
[github-star]: https://img.shields.io/github/stars/eigent-ai?color=F5F4F0&labelColor=gray&style=plastic&logo=github
[image-head]: ./docs/assets/workspace.png
[image-seperator]: https://eigent-ai.github.io/.github/assets/seperator.png
[image-join-us]: ./docs/assets/careers.webp
[image-opensource]: https://eigent-ai.github.io/.github/assets/opensource.png
[image-star-us]: https://eigent-ai.github.io/.github/assets/star-us.gif
[join-us]: https://www.eigent.ai/careers
[join-us-image]: https://img.shields.io/badge/Join%20Us-yellow?style=plastic
[reddit-image]: https://img.shields.io/reddit/subreddit-subscribers/CamelAI?style=plastic&logo=reddit&label=r%2FCAMEL&labelColor=white
[reddit-url]: https://www.reddit.com/r/CamelAI/
[social-x-link]: https://x.com/Eigent_AI
[social-x-shield]: https://img.shields.io/badge/-%40Eigent_AI-white?labelColor=gray&logo=x&logoColor=white&style=plastic
[sponsor-link]: https://github.com/sponsors/camel-ai
[sponsor-shield]: https://img.shields.io/badge/-Sponsor%20CAMEL--AI-1d1d1d?logo=github&logoColor=white&style=plastic
[wechat-image]: https://img.shields.io/badge/WeChat-CamelAIOrg-brightgreen?logo=wechat&logoColor=white
[wechat-url]: https://ghli.org/camel/wechat.png
