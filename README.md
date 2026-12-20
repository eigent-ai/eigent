<div align="center"><a name="readme-top"></a>

[![Open Source Cowork | Eigent AI Workspace][image-head]][eigent-site]

### Eigent: The Open Source Cowork Desktop to Unlock Your Exceptional Productivity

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

[Official Site][eigent-site] · [Eigent CLI](#eigent-cli) · [Demos](#demos) · [Documents][docs-site] · [Feedback][github-issue-link]

**English** · [Português](./README_PT-BR.md) · [简体中文](./README_CN.md) · [日本語](./README_JA.md) · [Español](./README_ES.md) · [Deutsch](./README_DE.md)

</div>
<br/>

**Eigent** is an open-source AI workspace. Start with **Single Agent** to research a topic, edit files, or debug code.

Switch to **Multi-Agent Workforce** when you want to divide the work. Built on [CAMEL-AI][camel-site], Workforce lets one agent gather sources while another analyzes data, then brings their findings together in a report.

### ⭐ 100% Open Source - 🥇 Local Deployment - 🏆 MCP Integration

- ✅ **Single Agent** - Work with one agent on a focused task
- ✅ **Multi-Agent Workforce** - Split work across specialized agents
- ✅ **Zero Setup** - No technical configuration required
- ✅ **Local Deployment**
- ✅ **Open Source**
- ✅ **Any Model of Your Choice** - Use cloud-hosted models, bring your own key (BYOK), or run models locally
- ✅ **MCP Integration**
- ✅ **Skill Integration**
- ✅ **Built-in Browser & Terminal Toolkits**
- ⏳ **Teams Features** - Coming soon
- ✅ **Enterprise Features** - SSO, access control, monitoring, evaluation, and custom environment building services

<br/>

[![Join the Eigent team][image-join-us]][join-us]

<details>
<summary><kbd>Table of contents</kbd></summary>

#### TOC

- [🚀 Getting Started with Open Source Cowork](#-getting-started-with-open-source-Cowork)
  - [🏠 Local Deployment (Recommended)](#-local-deployment-recommended)
  - [⚡ Quick Start (Cloud-Connected)](#-quick-start-cloud-connected)
  - [🏢 Enterprise](#-enterprise)
  - [☁️ Cloud Version](#%EF%B8%8F-cloud-version)
- [Eigent CLI](#eigent-cli)
- [Key features](#key-features)
- [Demos](#demos)
- [🛠️ Tech Stack](#-tech-stack)
  - [Backend](#backend)
  - [Frontend](#frontend)
- [🌟 Staying ahead - Open Source Cowork](#-staying-ahead---open-source-Cowork)
- [🗺️ Roadmap - Open Source Cowork](#%EF%B8%8F-roadmap---open-source-Cowork)
- [📖 Contributing](#-contributing)
  - [Contributors](#contributors)
  - [Distinguished ambassador](#distinguished-ambassador)
- [Ecosystem](#ecosystem)
- [📄 Open Source License](#-open-source-license)
- [🌐 Community & contact](#-community--contact)

####

<br/>

</details>

## **🚀 Getting Started with Open Source Cowork**

> **🔓 Build in Public** — Eigent is **100% open source** from day one. Every feature, every commit, every decision is transparent. We believe the best AI tools should be built openly with the community, not behind closed doors.

### 🏠 Local Deployment (Recommended)

The recommended way to run Eigent — fully standalone with complete control over your data, no cloud account required.

👉 **[Full Local Deployment Guide](./server/README_EN.md)**

This setup includes:

- Local backend server with full API
- Local model integration (vLLM, Ollama, LM Studio, etc.)
- Complete isolation from cloud services
- Zero external dependencies

### ⚡ Quick Start (Cloud-Connected)

For a quick preview using our cloud backend — get started in seconds:

#### Prerequisites

- Node.js (version 18-22) and npm

#### Steps

```bash
git clone https://github.com/eigent-ai/eigent.git
cd eigent
npm install
npm run dev
```

> Note: This mode connects to Eigent cloud services and requires account registration. For a fully standalone experience, use [Local Deployment](#-local-deployment-recommended) instead.

#### Updating Dependencies

After pulling new code (`git pull`), update both frontend and backend dependencies:

```bash
# 1. Update frontend dependencies (in project root)
npm install

# 2. Update backend/Python dependencies (in backend directory)
cd backend
uv sync
```

### 🏢 Enterprise

Test agents in environments built around your team’s workflows.

- **Identity and access** - SSO and access control
- **Agent operations** - Monitoring, evaluation, and custom environment building services
- **Scalable Enterprise Deployment**
- **Negotiated SLAs** & implementation services

📧 For further details, [contact our sales team](https://www.eigent.ai/contact-sales).

### ☁️ Cloud Version

For teams who prefer managed infrastructure, we also offer a cloud platform. The fastest way to experience Eigent's multi-agent AI capabilities without setup complexity. We'll host the models, APIs, and cloud storage, ensuring Eigent runs flawlessly.

- **Instant Access** - Start building multi-agent workflows in minutes.
- **Managed Infrastructure** - We handle scaling, updates, and maintenance.
- **Premium Support** - Subscribe and get priority assistance from our engineering team.

<div align="right">
<a href="https://www.eigent.ai/download">Get started at Eigent.ai →</a>
</div>

## Eigent CLI

Run Tasks from your terminal, even when the desktop app is closed. Eigent starts in the background and streams progress to the terminal.

**Install the CLI.** Open [Eigent Desktop][eigent-download] once. On macOS or Linux, run the command below and follow any PATH instructions. For [Windows](docs/cli.md#with-the-desktop-app) or [installation from source](docs/cli.md#without-the-desktop-app), see the CLI guide.

```bash
~/.eigent/bin/eigent install-path
```

**Run your first Task.** [Configure a model](docs/cli.md#with-no-app-open), quit Desktop, then open a new terminal in a repository.

```bash
eigent run "List TODOs" --space .
```

`--space .` tells the agent to work in the current folder. Add `--mode workforce` to split the Task across multiple agents.

**Follow a desktop Task from the terminal.** Enable **Settings → General → Command line access** and restart the app. Run `eigent tasks` to list active Tasks, then `eigent follow TASK_ID` to watch one.

[CLI guide](docs/cli.md) · [Permissions](docs/cli.md#permissions-and-protected-files) · [JSON output and exit codes](docs/cli.md#scripts)

## Key features

Eigent is open source. [Explore the code][eigent-github] or [run it on your own infrastructure](https://www.eigent.ai/docs/self-hosting).

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/single-agent"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/single-agent.webp" alt="New Session with Single Agent selected"></a>
      <p><strong><a href="https://www.eigent.ai/docs/single-agent">Single Agent</a></strong>
      <br>Ask one agent to compare files and summarize what changed.</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/workforce"><img src="https://www.eigent.ai/graphics/product-views/cowork.webp" alt="Completed Session with a report and spreadsheet"></a>
      <p><strong><a href="https://www.eigent.ai/docs/workforce">Multi-Agent Workforce</a></strong>
      <br>Assign research and analysis to different agents and review their combined results.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/scheduled"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/automation.webp" alt="Weekly competitor digest and run history"></a>
      <p><strong><a href="https://www.eigent.ai/docs/scheduled">Automations</a></strong>
      <br>Schedule a weekly report or start a Task from a webhook.</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/skills"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/skills.webp" alt="Installed Skills and agent access settings"></a>
      <p><strong><a href="https://www.eigent.ai/docs/skills">Skills</a></strong>
      <br>Save a workflow as a Skill and choose which agents can use it.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/quick-start"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/new-space.webp" alt="Create a Space from a local folder"></a>
      <p><strong><a href="https://www.eigent.ai/docs/quick-start">Local workspaces</a></strong>
      <br>Use a local folder as a Space and choose what agents can change.</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/models"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/models.webp" alt="Model providers and default model settings"></a>
      <p><strong><a href="https://www.eigent.ai/docs/models">Model choice</a></strong>
      <br>Connect a hosted model with your API key or run a local model with Ollama.</p>
    </td>
  </tr>
</table>

## Demos

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/video"><img src="https://cdn.eigent.ai/usecase/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/assets/monthly_dev_reports_automated_eigent_with_deepseek_v4_pro_via_ollama.png" alt="Summarize a month of PRs"></a>
      <p><strong>Summarize a month of PRs</strong>
      <br><a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/video">▶ Watch</a> · <a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama">Guide</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents/video"><img src="https://cdn.eigent.ai/usecase/eigent-gemini-managed-agents/assets/eigent-gemini-managed-agents.png" alt="Investigate CI failures"></a>
      <p><strong>Investigate CI failures</strong>
      <br><a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents/video">▶ Watch</a> · <a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents">Guide</a></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/organize-desktop-files/video"><img src="https://cdn.eigent.ai/usecase/organize-desktop-files/assets/cowork_organise_folder.png" alt="Organize desktop files"></a>
      <p><strong>Organize desktop files</strong>
      <br><a href="https://www.eigent.ai/use-cases/organize-desktop-files/video">▶ Watch</a> · <a href="https://www.eigent.ai/use-cases/organize-desktop-files">Guide</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting/video"><img src="https://cdn.eigent.ai/usecase/ticket-management-system-integration-and-reporting/assets/ticket_management_system_integration_and_reporting.png" alt="Chart ticket data"></a>
      <p><strong>Chart ticket data</strong>
      <br><a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting/video">▶ Watch</a> · <a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting">Guide</a></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games/video"><img src="https://cdn.eigent.ai/usecase/build-10-cny-horse-themed-html5-games/assets/build_10_cny_horse_themed_html5_games.png" alt="Build 10 HTML5 games"></a>
      <p><strong>Build 10 HTML5 games</strong>
      <br><a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games/video">▶ Watch</a> · <a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games">Guide</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini/video"><img src="https://cdn.eigent.ai/usecase/build-3d-snow-bros-platformer-gemini/assets/build_3d_snow_bros_platformer_gemini.png" alt="Build a 3D platformer"></a>
      <p><strong>Build a 3D platformer</strong>
      <br><a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini/video">▶ Watch</a> · <a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini">Guide</a></p>
    </td>
  </tr>
</table>

[Explore more use cases →](https://www.eigent.ai/use-cases)

## 🛠️ Tech Stack

### Backend

- **Agent runtime** — Python 3.11, CAMEL
- **API** — FastAPI, Uvicorn
- **Local storage** — SQLite
- **Python package manager** — uv
- **Self-hosted server** — FastAPI, SQLModel, PostgreSQL
- **Server authentication** — OAuth 2.0, PyJWT, Passlib

### Frontend

- **Desktop app** — Electron
- **Interface** — React, TypeScript, Vite
- **UI components** — Tailwind CSS, Radix UI, Lucide React
- **Animation** — Motion, Framer Motion
- **Client state** — Zustand
- **Automation data and caching** — TanStack Query

## 🌟 Staying ahead - Open Source Cowork

> [!IMPORTANT]
>
> **Star Eigent**, You will receive all release notifications from GitHub without any delay ~ ⭐️

![][image-star-us]

## 🗺️ Roadmap - Open Source Cowork

Our open-source Cowork continues to evolve with input from the community. Here's what's coming next:

| Topics                      | Issues                                                                                                                         | Discord Channel                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| **Context Engineering**     | - Prompt caching<br> - System prompt optimize<br> - Toolkit docstring optimize<br> - Context compression                       | [**Join Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **Multi-modal Enhancement** | - More accurate image understanding when using browser<br> - Advanced video generation                                         | [**Join Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **Multi-agent system**      | - Workforce support fixed workflow<br> - Workforce support multi-round conversion                                              | [**Join Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **Browser Toolkit**         | - BrowseComp integration<br> - Benchmark improvement<br> - Forbid repeated page visiting<br> - Automatic cache button clicking | [**Join Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **Document Toolkit**        | - Support dynamic file editing                                                                                                 | [**Join Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **Terminal Toolkit**        | - Benchmark improvement<br> - Terminal-Bench integration                                                                       | [**Join Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **Environment & RL**        | - Environment design<br> - Data-generation<br> - RL framework integration (VERL, TRL, OpenRLHF)                                | [**Join Discord →**](https://discord.com/invite/CNcNpquyDc) |

## [🤝 Contributing][contribution-link]

We believe in building trust and embracing all forms of open-source collaborations. Your creative contributions help drive the innovation of `Eigent`. Explore our GitHub issues and projects to dive in and show us what you’ve got 🤝❤️ [Contribution Guideline][contribution-link]

## Contributors

<a href="https://github.com/eigent-ai/eigent/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=eigent-ai/eigent&amp;max=200&amp;columns=15" alt="Eigent contributors" />
</a>

Made with [contrib.rocks](https://contrib.rocks).

<br>

## [❤️ Sponsor][sponsor-link]

Eigent is built on top of [CAMEL-AI.org][camel-ai-org-github]'s research and infrastructures. [Sponsoring CAMEL-AI.org][sponsor-link] will make `Eigent` better.

## **📄 Open Source License**

This repository is licensed under the [Apache License 2.0](LICENSE).

## 🌐 Community & Contact

For more information please contact info@eigent.ai

- **GitHub Issues:** Report bugs, request features, and track development. [Submit an issue][github-issue-link]

- **Discord:** Get real-time support, chat with the community, and stay updated. [Join us](https://discord.com/invite/CNcNpquyDc)

- **X (Twitter):** Follow for updates, AI insights, and key announcements. [Follow us][social-x-link]

- **WeChat Community:** Scan the QR code below to add our WeChat assistant, and join our WeChat community group.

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
[contribution-link]: https://github.com/eigent-ai/eigent/blob/main/CONTRIBUTING.md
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
