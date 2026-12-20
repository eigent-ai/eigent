<div align="center"><a name="readme-top"></a>

[![Open Source Cowork | Eigent AI Workspace][image-head]][eigent-site]

### Eigent: O desktop Cowork de código aberto para elevar sua produtividade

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

[Site Oficial][eigent-site] · [Eigent CLI](#eigent-cli) · [Demonstrações](#demonstrações) · [Documentação][docs-site] · [Feedback][github-issue-link]

[English](./README.md) · **Português** · [简体中文](./README_CN.md) · [日本語](./README_JA.md) · [Español](./README_ES.md) · [Deutsch](./README_DE.md)

</div>
<br/>

O **Eigent** é um produto Cowork de código aberto que reúne você e seus agentes de IA no mesmo espaço de trabalho. Comece com o **Single Agent** para pesquisar um tema, editar arquivos ou depurar código com um agente.

Para tarefas maiores, use a **equipe de agentes (Workforce)**. Com base no [CAMEL-AI][camel-site], o Workforce distribui a pesquisa e a análise entre agentes especializados que trabalham em paralelo e reúnem os resultados em um relatório.

### ⭐ 100% Open Source - 🥇 Implantação Local - 🏆 Integração MCP

- ✅ **Single Agent** - Trabalhe com um agente em uma tarefa específica
- ✅ **Equipe de agentes (Workforce)** - Divida o trabalho entre agentes especializados
- ✅ **Zero Configuração** - Nenhuma configuração técnica necessária
- ✅ **Implantação Local**
- ✅ **Open Source**
- ✅ **Qualquer modelo à sua escolha** - Use um modelo hospedado na nuvem, traga sua própria chave de API (BYOK) ou execute um modelo localmente
- ✅ **Integração MCP**
- ✅ **Integração de Skills**
- ✅ **Toolkits Integrados de Navegador e Terminal**
- ⏳ **Recursos para equipes** - Em breve
- ✅ **Recursos empresariais** - SSO, controle de acesso, monitoramento, avaliação e serviços de criação de ambientes personalizados

<br/>

[![Faça parte da equipe da Eigent][image-join-us]][join-us]

<details>
<summary><kbd>Sumário</kbd></summary>

#### TOC

- [🚀 Primeiros Passos com Cowork Open Source](#-primeiros-passos-com-Cowork-open-source)
  - [🏠 Implantação Local (Recomendado)](#-implanta%C3%A7%C3%A3o-local-recomendado)
  - [⚡ Início Rápido (Conectado à Nuvem)](#-in%C3%ADcio-r%C3%A1pido-conectado-%C3%A0-nuvem)
  - [🏢 Empresarial](#-empresarial)
  - [☁️ Versão em Nuvem](#%EF%B8%8F-vers%C3%A3o-em-nuvem)
- [Eigent CLI](#eigent-cli)
- [Principais recursos](#principais-recursos)
- [Demonstrações](#demonstrações)
- [🛠️ Stack Tecnológica](#-stack-tecnol%C3%B3gica)
  - [Backend](#backend)
  - [Frontend](#frontend)
- [🌟 Mantendo-se à Frente - Cowork Open Source](#-mantendo-se-%C3%A0-frente---Cowork-open-source)
- [🗺️ Roadmap - Cowork Open Source](#-roadmap---Cowork-open-source)
- [🤝 Contribuição](#-contribui%C3%A7%C3%A3o)
  - [Contribuidores](#contribuidores)
- [❤️ Patrocínio](#-patroc%C3%ADnio)
- [📄 Licença Open Source](#-licen%C3%A7a-open-source)
- [🌐 Comunidade & Contato](#-comunidade--contato)

####

<br/>

</details>

## **🚀 Primeiros Passos com Cowork Open Source**

> **🔓 Construído em Público** — Eigent é **100% open source** desde o primeiro dia. Cada funcionalidade, cada commit e cada decisão são transparentes. Acreditamos que as melhores ferramentas de IA devem ser construídas abertamente com a comunidade, e não a portas fechadas.

### 🏠 Implantação Local (Recomendado)

A forma recomendada de executar o Eigent — totalmente independente, com controle completo sobre seus dados, sem necessidade de conta em nuvem.

👉 **[Guia Completo de Implantação Local](./server/README_PT-BR.md)**

Esta configuração inclui:

- Servidor backend local com API completa
- Integração de modelos locais (vLLM, Ollama, LM Studio, etc.)
- Isolamento completo de serviços em nuvem
- Zero dependências externas

### ⚡ Início Rápido (Conectado à Nuvem)

Para uma visualização rápida usando nosso backend em nuvem — comece em segundos:

#### Pré-requisitos

- Node.js (versão 18–22) e npm

#### Passos

```bash
git clone https://github.com/eigent-ai/eigent.git
cd eigent
npm install
npm run dev
```

> Nota: Este modo se conecta aos serviços em nuvem do Eigent e requer registro de conta. Para uma experiência totalmente independente, utilize a [Implantação Local](#-implanta%C3%A7%C3%A3o-local-recomendado) em vez disso.

#### Atualizando Dependências

Após baixar novo código (`git pull`), atualize as dependências do frontend e do backend:

```bash
# 1. Atualizar dependências do frontend (no diretório raiz do projeto)
npm install

# 2. Atualizar dependências do backend/Python (no diretório backend)
cd backend
uv sync
```

### 🏢 Empresarial

Criamos ambientes personalizados para testar e avaliar agentes nos fluxos de trabalho da sua organização.

- **Recursos empresariais** - SSO, controle de acesso, monitoramento, avaliação e serviços de criação de ambientes personalizados
- **Implantação Empresarial Escalável**
- **SLAs Negociados** e serviços de implementação

📧 Para mais detalhes, [fale com nossa equipe de vendas](https://www.eigent.ai/contact-sales).

### ☁️ Versão em Nuvem

Para equipes que preferem infraestrutura gerenciada, também oferecemos uma plataforma em nuvem. A maneira mais rápida de experimentar as capacidades de IA multi-agente do Eigent sem complexidade de configuração. Nós hospedaremos os modelos, APIs e armazenamento em nuvem, garantindo que o Eigent funcione perfeitamente.

- **Acesso Instantâneo** - Comece a construir fluxos de trabalho multi-agente em minutos.
- **Infraestrutura Gerenciada** - Nós cuidamos da escalabilidade, atualizações e manutenção.
- **Suporte Premium** - Assine e obtenha assistência prioritária de nossa equipe de engenharia.

<div align="right">
<a href="https://www.eigent.ai/download">Comece em Eigent.ai →</a>
</div>

## Eigent CLI

Execute tarefas pelo terminal mesmo com o aplicativo fechado. O Eigent inicia em segundo plano e mostra o progresso no terminal.

**Configure a CLI.** Abra o [Eigent Desktop][eigent-download] uma vez. No macOS ou Linux, execute o comando abaixo e siga as instruções para configurar o PATH. Para [Windows](docs/cli.md#with-the-desktop-app) ou [instalação a partir do código-fonte](docs/cli.md#without-the-desktop-app), consulte o guia da CLI.

```bash
~/.eigent/bin/eigent install-path
```

**Execute sua primeira tarefa.** [Configure um modelo](docs/cli.md#with-no-app-open), encerre o aplicativo e abra um novo terminal no repositório.

```bash
eigent run "Liste TODOs" --space .
```

Com `--space .`, o agente trabalha na pasta atual. Adicione `--mode workforce` para dividir a tarefa entre vários agentes.

**Para usar a CLI com o aplicativo aberto**, ative **Settings → General → Command line access** e reinicie o aplicativo. Use `eigent tasks` para listar as tarefas ativas e `eigent follow TASK_ID` para acompanhar uma delas.

[Guia da CLI](docs/cli.md) · [Permissões](docs/cli.md#permissions-and-protected-files) · [Saída JSON e códigos de saída](docs/cli.md#scripts)

## Principais recursos

O Eigent é de código aberto. [Explore o código][eigent-github] ou [execute o aplicativo na sua infraestrutura](https://www.eigent.ai/docs/self-hosting).

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/single-agent"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/single-agent.webp" alt="Nova sessão com o modo Single Agent selecionado"></a>
      <p><strong><a href="https://www.eigent.ai/docs/single-agent">Single Agent</a></strong>
      <br>Peça a um agente que compare arquivos e resuma as diferenças.</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/workforce"><img src="https://www.eigent.ai/graphics/product-views/cowork.webp" alt="Relatório e planilha gerados na sessão"></a>
      <p><strong><a href="https://www.eigent.ai/docs/workforce">Equipe de agentes</a></strong>
      <br>Distribua a pesquisa e a análise entre agentes e confira os resultados em conjunto.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/scheduled"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/automation.webp" alt="Resumo semanal da concorrência e histórico de execuções"></a>
      <p><strong><a href="https://www.eigent.ai/docs/scheduled">Automações</a></strong>
      <br>Agende um relatório semanal ou inicie uma tarefa por webhook.</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/skills"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/skills.webp" alt="Skills instaladas e permissões dos agentes"></a>
      <p><strong><a href="https://www.eigent.ai/docs/skills">Skills</a></strong>
      <br>Salve um fluxo de trabalho como uma Skill e escolha quais agentes podem usá-la.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/quick-start"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/new-space.webp" alt="Criação de um espaço a partir de uma pasta local"></a>
      <p><strong><a href="https://www.eigent.ai/docs/quick-start">Espaços locais</a></strong>
      <br>Use uma pasta local como espaço de trabalho e defina o que os agentes podem alterar.</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/models"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/models.webp" alt="Provedores e configurações do modelo padrão"></a>
      <p><strong><a href="https://www.eigent.ai/docs/models">Escolha de modelos</a></strong>
      <br>Use sua chave de API para conectar um modelo na nuvem ou execute um modelo local com o Ollama.</p>
    </td>
  </tr>
</table>

## Demonstrações

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/video"><img src="https://cdn.eigent.ai/usecase/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/assets/monthly_dev_reports_automated_eigent_with_deepseek_v4_pro_via_ollama.png" alt="Gere um relatório mensal de pull requests"></a>
      <p><strong>Gere um relatório mensal de pull requests</strong>
      <br><a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/video">▶ Vídeo</a> · <a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama">Guia</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents/video"><img src="https://cdn.eigent.ai/usecase/eigent-gemini-managed-agents/assets/eigent-gemini-managed-agents.png" alt="Investigue falhas nos testes de CI"></a>
      <p><strong>Investigue falhas nos testes de CI</strong>
      <br><a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents/video">▶ Vídeo</a> · <a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents">Guia</a></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/organize-desktop-files/video"><img src="https://cdn.eigent.ai/usecase/organize-desktop-files/assets/cowork_organise_folder.png" alt="Organize a área de trabalho"></a>
      <p><strong>Organize a área de trabalho</strong>
      <br><a href="https://www.eigent.ai/use-cases/organize-desktop-files/video">▶ Vídeo</a> · <a href="https://www.eigent.ai/use-cases/organize-desktop-files">Guia</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting/video"><img src="https://cdn.eigent.ai/usecase/ticket-management-system-integration-and-reporting/assets/ticket_management_system_integration_and_reporting.png" alt="Transforme chamados em gráficos"></a>
      <p><strong>Transforme chamados em gráficos</strong>
      <br><a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting/video">▶ Vídeo</a> · <a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting">Guia</a></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games/video"><img src="https://cdn.eigent.ai/usecase/build-10-cny-horse-themed-html5-games/assets/build_10_cny_horse_themed_html5_games.png" alt="Crie 10 jogos em HTML5"></a>
      <p><strong>Crie 10 jogos em HTML5</strong>
      <br><a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games/video">▶ Vídeo</a> · <a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games">Guia</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini/video"><img src="https://cdn.eigent.ai/usecase/build-3d-snow-bros-platformer-gemini/assets/build_3d_snow_bros_platformer_gemini.png" alt="Crie um jogo de plataforma em 3D"></a>
      <p><strong>Crie um jogo de plataforma em 3D</strong>
      <br><a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini/video">▶ Vídeo</a> · <a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini">Guia</a></p>
    </td>
  </tr>
</table>

[Explore mais casos de uso →](https://www.eigent.ai/use-cases)

## 🛠️ Stack Tecnológica

### Backend

- **Execução de agentes** — Python 3.11, CAMEL
- **API** — FastAPI, Uvicorn
- **Armazenamento local** — SQLite
- **Gerenciador de pacotes Python** — uv
- **Servidor auto-hospedado** — FastAPI, SQLModel, PostgreSQL
- **Autenticação do servidor** — OAuth 2.0, PyJWT, Passlib

### Frontend

- **Aplicativo desktop** — Electron
- **Interface** — React, TypeScript, Vite
- **Componentes de UI** — Tailwind CSS, Radix UI, Lucide React
- **Animação** — Motion, Framer Motion
- **Estado do cliente** — Zustand
- **Dados e cache de automações** — TanStack Query

## 🌟 Mantendo-se à Frente - Cowork Open Source

> [!IMPORTANT]
>
> **Dê uma estrela no Eigent**, você receberá todas as notificações de lançamento do GitHub sem qualquer atraso ~ ⭐️

![][image-star-us]

## 🗺️ Roadmap - Cowork Open Source

Nosso Cowork código aberto continua a evoluir com feedback da comunidade. Aqui está o que vem a seguir:

| Tópicos                      | Issues                                                                                                                                       | Canal do Discord                                                 |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| **Engenharia de Contexto**   | - Cache de prompts<br> - Otimização de prompt do sistema<br> - Otimização de docstrings do toolkit<br> - Compressão de contexto              | [**Entrar no Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **Aprimoramento Multimodal** | - Compreensão de imagens mais precisa ao usar o navegador<br> - Geração avançada de vídeo                                                    | [**Entrar no Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **Sistema Multiagente**      | - Suporte do Workforce a fluxos fixos<br> - Suporte do Workforce a conversas em múltiplas rodadas                                            | [**Entrar no Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **Toolkit de Navegador**     | - Integração com BrowseComp<br> - Melhoria de benchmark<br> - Proibir visitas repetidas a páginas<br> - Clique automático em botões de cache | [**Entrar no Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **Toolkit de Documentos**    | - Suporte à edição dinâmica de arquivos                                                                                                      | [**Entrar no Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **Toolkit de Terminal**      | - Melhoria de benchmark<br> - Integração com Terminal-Bench                                                                                  | [**Entrar no Discord →**](https://discord.com/invite/CNcNpquyDc) |
| **Ambiente & RL**            | - Design de ambiente<br> - Geração de dados<br> - Integração de frameworks de RL (VERL, TRL, OpenRLHF)                                       | [**Entrar no Discord →**](https://discord.com/invite/CNcNpquyDc) |

## [🤝 Contribuição][contribution-link]

Acreditamos em construir confiança e abraçar todas as formas de colaboração open source. Suas contribuições criativas ajudam a impulsionar a inovação do `Eigent`. Explore as issues e projetos no GitHub para participar e mostrar do que você é capaz 🤝❤️ [Guia de Contribuição][contribution-link]

## Contribuidores

<a href="https://github.com/eigent-ai/eigent/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=eigent-ai/eigent&amp;max=200&amp;columns=15" alt="Colaboradores do Eigent" />
</a>

Feito com [contrib.rocks](https://contrib.rocks).

<br>

## [❤️ Patrocínio][sponsor-link]

O Eigent é construído sobre as pesquisas e infraestruturas da [CAMEL-AI.org][camel-ai-org-github]. [Patrocinar a CAMEL-AI.org][sponsor-link] tornará o `Eigent` ainda melhor.

## **📄 Licença Open Source**

Este repositório é licenciado sob a [Licença Apache 2.0](LICENSE).

## 🌐 Comunidade & Contato

Para mais informações, entre em contato pelo e-mail info@eigent.ai

- **GitHub Issues:** Relate bugs, solicite funcionalidades e acompanhe o desenvolvimento. [Enviar uma issue][github-issue-link]

- **Discord:** Obtenha suporte em tempo real, converse com a comunidade e fique atualizado. [Junte-se a nós](https://discord.com/invite/CNcNpquyDc)

- **X (Twitter):** Siga para atualizações, insights de IA e anúncios importantes. [Siga-nos][social-x-link]

- **Comunidade WeChat:** Escaneie o QR code abaixo para adicionar nosso assistente no WeChat e entrar no grupo da comunidade WeChat.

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
