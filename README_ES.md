<!-- markdownlint-disable-next-line MD041 -->
<div align="center"><a name="readme-top"></a>

[![Open Source Cowork | Eigent AI Workspace][image-head]][eigent-site]

### Eigent: La aplicación de escritorio Cowork de código abierto para trabajar mejor

<!-- SHIELD GROUP -->

[![Descargar Eigent][download-shield]][eigent-download]
[![Estrellas en GitHub][github-star]][eigent-github]
[![Eigent en X][social-x-shield]][social-x-link]
[![Discord][discord-image]][discord-url]<br>
[![Reddit][reddit-image]][reddit-url]
[![Wechat][wechat-image]][wechat-url]
[![Patrocina CAMEL-AI][sponsor-shield]][sponsor-link]
[![Basado en CAMEL][built-with-camel]][camel-github]
[![Trabaja con nosotros][join-us-image]][join-us]

</div>

<hr/>
<div align="center">

[Sitio oficial][eigent-site] · [Eigent CLI](#eigent-cli) · [Demos](#demos) · [Documentación][docs-site] · [Comentarios][github-issue-link]

[English](./README.md) · [Português](./README_PT-BR.md) · [简体中文](./README_CN.md) · [日本語](./README_JA.md) · **Español** · [Deutsch](./README_DE.md)

</div>
<br/>

**Eigent** es un producto Cowork de código abierto que te permite trabajar con agentes de IA en un mismo espacio. Empieza con **Single Agent** para investigar un tema, editar archivos o depurar código.

Si quieres repartir el trabajo, cambia a **Multi-Agent Workforce**. Gracias a [CAMEL-AI][camel-site], un agente puede recopilar fuentes mientras otro analiza los datos. Workforce reúne los resultados en un informe.

### ⭐ 100 % de código abierto · 🥇 Despliegue local · 🏆 Integración con MCP

- ✅ **Single Agent** — Trabaja con un agente en una tarea concreta.
- ✅ **Multi-Agent Workforce** — Reparte el trabajo entre agentes especializados.
- ✅ **Sin configuración previa** — Empieza sin ajustes técnicos.
- ✅ **Despliegue local**
- ✅ **Código abierto**
- ✅ **El modelo que prefieras** — Usa un modelo alojado en la nube, aporta tu propia clave de API (BYOK) o ejecuta un modelo en local.
- ✅ **Integración con MCP**
- ✅ **Integración de Skills**
- ✅ **Herramientas integradas de navegación web y terminal**
- ⏳ **Funciones para equipos** — Próximamente
- ✅ **Funciones empresariales** — Inicio de sesión único (SSO), control de acceso, supervisión, evaluación y creación de entornos a medida.

<br/>

[![Únete al equipo de Eigent][image-join-us]][join-us]

<details>
<summary><kbd>Índice</kbd></summary>

- [🚀 Primeros pasos con Cowork de código abierto](#-primeros-pasos-con-cowork-de-código-abierto)
  - [🏠 Despliegue local (recomendado)](#-despliegue-local-recomendado)
  - [⚡ Inicio rápido con conexión a la nube](#-inicio-rápido-con-conexión-a-la-nube)
  - [🏢 Empresas](#-empresas)
  - [☁️ Versión en la nube](#%EF%B8%8F-versi%C3%B3n-en-la-nube)
- [Eigent CLI](#eigent-cli)
- [Funciones principales](#funciones-principales)
- [Demos](#demos)
- [🛠️ Tecnologías](#%EF%B8%8F-tecnolog%C3%ADas)
  - [Backend](#backend)
  - [Frontend](#frontend)
- [🌟 Novedades de Eigent](#-novedades-de-eigent)
- [🗺️ Hoja de ruta](#%EF%B8%8F-hoja-de-ruta)
- [🤝 Cómo contribuir](#-cómo-contribuir)
- [Colaboradores](#colaboradores)
- [❤️ Patrocinio](#%EF%B8%8F-patrocinio)
- [📄 Licencia de código abierto](#-licencia-de-código-abierto)
- [🌐 Comunidad y contacto](#-comunidad-y-contacto)

</details>

## 🚀 Primeros pasos con Cowork de código abierto

> **🔓 Desarrollo abierto** — Eigent es **100 % de código abierto** desde el primer día. Puedes consultar cada función, cambio y decisión. Creemos que las mejores herramientas de IA se crean en colaboración con la comunidad.

### 🏠 Despliegue local (recomendado)

Te recomendamos ejecutar Eigent en tu equipo. Funciona de forma autónoma, te da pleno control sobre tus datos y no requiere una cuenta en la nube.

👉 **[Guía completa de despliegue local](./server/README_EN.md)**

Con el despliegue local obtienes estas ventajas.

- Un servidor local con la API completa
- Integración con modelos locales mediante vLLM, Ollama, LM Studio y otras herramientas
- Aislamiento total de los servicios en la nube
- Funcionamiento sin dependencias externas

### ⚡ Inicio rápido con conexión a la nube

Sigue estos pasos para probar Eigent con nuestro servidor en la nube.

#### Requisitos previos

- Node.js (versiones 18 a 22) y npm

#### Pasos

```bash
git clone https://github.com/eigent-ai/eigent.git
cd eigent
npm install
npm run dev
```

> Este modo se conecta a los servicios en la nube de Eigent y requiere una cuenta. Para usar Eigent de forma autónoma, sigue la guía de [despliegue local](#-despliegue-local-recomendado).

#### Actualizar las dependencias

Después de descargar los últimos cambios con `git pull`, actualiza las dependencias del frontend y del backend.

```bash
# 1. Actualiza las dependencias del frontend en la raíz del proyecto
npm install

# 2. Actualiza las dependencias de Python en el directorio backend
cd backend
uv sync
```

### 🏢 Empresas

Prueba los agentes en entornos adaptados a los flujos de trabajo de tu equipo.

- **Identidad y acceso** — Inicio de sesión único (SSO) y control de acceso
- **Gestión de agentes** — Supervisión, evaluación y creación de entornos a medida
- **Despliegue empresarial escalable**
- **Acuerdos de nivel de servicio (SLA) negociados** y asistencia en la implementación

📧 Para más información, [contacta con nuestro equipo de ventas](https://www.eigent.ai/contact-sales).

### ☁️ Versión en la nube

Si tu equipo prefiere una infraestructura gestionada, puedes probar el trabajo con varios agentes en nuestra plataforma en la nube. Nos encargamos de alojar los modelos, las API y el almacenamiento.

- **Acceso inmediato** — Crea flujos de trabajo con varios agentes en cuestión de minutos.
- **Infraestructura gestionada** — Nos ocupamos de la capacidad, las actualizaciones y el mantenimiento.
- **Soporte prémium** — Con una suscripción, recibes atención prioritaria de nuestro equipo de ingeniería.

<div align="right">
<a href="https://www.eigent.ai/download">Empieza en Eigent.ai →</a>
</div>

## Eigent CLI

Ejecuta tareas desde la terminal incluso con la aplicación de escritorio cerrada. Eigent se inicia en segundo plano y muestra el progreso en la terminal.

**Instala la CLI.** Abre [Eigent Desktop][eigent-download] una vez. En macOS o Linux, ejecuta el siguiente comando y sigue las indicaciones para configurar `PATH`. Para [Windows](docs/cli.md#with-the-desktop-app) o para [instalar desde el código fuente](docs/cli.md#without-the-desktop-app), consulta la guía de la CLI.

```bash
~/.eigent/bin/eigent install-path
```

**Ejecuta tu primera tarea.** [Configura un modelo](docs/cli.md#with-no-app-open), cierra la aplicación de escritorio y abre una nueva terminal en un repositorio.

```bash
eigent run "Lista los TODO" --space .
```

Con `--space .`, el agente trabaja en la carpeta actual. Añade `--mode workforce` para repartir la tarea entre varios agentes.

**Sigue una tarea de la aplicación desde la terminal.** Activa **Ajustes → Generales → Acceso desde la línea de comandos** y reinicia la aplicación. Ejecuta `eigent tasks` para ver las tareas activas y `eigent follow TASK_ID` para seguir una de ellas.

[Guía de la CLI](docs/cli.md) · [Permisos](docs/cli.md#permissions-and-protected-files) · [Salida JSON y códigos de salida](docs/cli.md#scripts)

## Funciones principales

Eigent es de código abierto. [Explora el código][eigent-github] o [ejecuta Eigent en tu propia infraestructura](https://www.eigent.ai/docs/self-hosting).

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/single-agent"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/single-agent.webp" alt="Nueva sesión con Single Agent seleccionado"></a>
      <p><strong><a href="https://www.eigent.ai/docs/single-agent">Single Agent</a></strong>
      <br>Pide a un agente que compare archivos y resuma los cambios.</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/workforce"><img src="https://www.eigent.ai/graphics/product-views/cowork.webp" alt="Sesión finalizada con un informe y una hoja de cálculo"></a>
      <p><strong><a href="https://www.eigent.ai/docs/workforce">Multi-Agent Workforce</a></strong>
      <br>Encarga la investigación y el análisis a distintos agentes y revisa los resultados en conjunto.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/scheduled"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/automation.webp" alt="Resumen semanal de la competencia e historial de ejecuciones"></a>
      <p><strong><a href="https://www.eigent.ai/docs/scheduled">Automatizaciones</a></strong>
      <br>Programa un informe semanal o inicia una tarea mediante un webhook.</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/skills"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/skills.webp" alt="Skills instaladas y permisos de los agentes"></a>
      <p><strong><a href="https://www.eigent.ai/docs/skills">Skills</a></strong>
      <br>Guarda un flujo de trabajo como Skill y elige qué agentes pueden usarlo.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/quick-start"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/new-space.webp" alt="Creación de un espacio a partir de una carpeta local"></a>
      <p><strong><a href="https://www.eigent.ai/docs/quick-start">Espacios de trabajo locales</a></strong>
      <br>Usa una carpeta local como espacio de trabajo y decide qué pueden modificar los agentes.</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/models"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/models.webp" alt="Proveedores de modelos y configuración del modelo predeterminado"></a>
      <p><strong><a href="https://www.eigent.ai/docs/models">Elección del modelo</a></strong>
      <br>Conecta un modelo en la nube con tu clave de API o ejecuta uno local con Ollama.</p>
    </td>
  </tr>
</table>

## Demos

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/video"><img src="https://cdn.eigent.ai/usecase/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/assets/monthly_dev_reports_automated_eigent_with_deepseek_v4_pro_via_ollama.png" alt="Resumir los pull requests de un mes"></a>
      <p><strong>Resumir los pull requests de un mes</strong>
      <br><a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/video">▶ Ver vídeo</a> · <a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama">Guía</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents/video"><img src="https://cdn.eigent.ai/usecase/eigent-gemini-managed-agents/assets/eigent-gemini-managed-agents.png" alt="Investigar fallos de integración continua"></a>
      <p><strong>Investigar fallos de integración continua</strong>
      <br><a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents/video">▶ Ver vídeo</a> · <a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents">Guía</a></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/organize-desktop-files/video"><img src="https://cdn.eigent.ai/usecase/organize-desktop-files/assets/cowork_organise_folder.png" alt="Organizar los archivos del escritorio"></a>
      <p><strong>Organizar los archivos del escritorio</strong>
      <br><a href="https://www.eigent.ai/use-cases/organize-desktop-files/video">▶ Ver vídeo</a> · <a href="https://www.eigent.ai/use-cases/organize-desktop-files">Guía</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting/video"><img src="https://cdn.eigent.ai/usecase/ticket-management-system-integration-and-reporting/assets/ticket_management_system_integration_and_reporting.png" alt="Crear gráficos con datos de tickets"></a>
      <p><strong>Crear gráficos con datos de tickets</strong>
      <br><a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting/video">▶ Ver vídeo</a> · <a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting">Guía</a></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games/video"><img src="https://cdn.eigent.ai/usecase/build-10-cny-horse-themed-html5-games/assets/build_10_cny_horse_themed_html5_games.png" alt="Crear 10 juegos en HTML5"></a>
      <p><strong>Crear 10 juegos en HTML5</strong>
      <br><a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games/video">▶ Ver vídeo</a> · <a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games">Guía</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini/video"><img src="https://cdn.eigent.ai/usecase/build-3d-snow-bros-platformer-gemini/assets/build_3d_snow_bros_platformer_gemini.png" alt="Crear un juego de plataformas en 3D"></a>
      <p><strong>Crear un juego de plataformas en 3D</strong>
      <br><a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini/video">▶ Ver vídeo</a> · <a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini">Guía</a></p>
    </td>
  </tr>
</table>

[Explora más casos de uso →](https://www.eigent.ai/use-cases)

## 🛠️ Tecnologías

### Backend

- **Entorno de ejecución de agentes** — Python 3.11, CAMEL
- **API** — FastAPI, Uvicorn
- **Almacenamiento local** — SQLite
- **Gestor de paquetes de Python** — uv
- **Servidor autohospedado** — FastAPI, SQLModel, PostgreSQL
- **Autenticación del servidor** — OAuth 2.0, PyJWT, Passlib

### Frontend

- **Aplicación de escritorio** — Electron
- **Interfaz** — React, TypeScript, Vite
- **Componentes de la interfaz** — Tailwind CSS, Radix UI, Lucide React
- **Animaciones** — Motion, Framer Motion
- **Estado del cliente** — Zustand
- **Datos y caché de automatizaciones** — TanStack Query

## 🌟 Novedades de Eigent

> [!IMPORTANT]
>
> **Dale una estrella a Eigent** ⭐ y activa las notificaciones de versiones en GitHub para enterarte de cada lanzamiento.

![Cómo dar una estrella a Eigent en GitHub][image-star-us]

## 🗺️ Hoja de ruta

La comunidad nos ayuda a decidir cómo mejorar nuestro producto Cowork de código abierto. Estas son las próximas mejoras previstas.

| Área                                    | Mejoras previstas                                                                                                                                                             | Canal de Discord                     |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| **Ingeniería de contexto**              | - Caché de prompts<br> - Optimización del prompt del sistema<br> - Mejora de la documentación de las herramientas<br> - Compresión del contexto                               | [**Únete a Discord →**][discord-url] |
| **Mejoras multimodales**                | - Interpretación más precisa de imágenes en el navegador<br> - Generación avanzada de vídeo                                                                                   | [**Únete a Discord →**][discord-url] |
| **Sistema multiagente**                 | - Flujos de trabajo predefinidos en Workforce<br> - Conversaciones de varios turnos en Workforce                                                                              | [**Únete a Discord →**][discord-url] |
| **Herramientas del navegador**          | - Integración con BrowseComp<br> - Mejores resultados en pruebas de rendimiento<br> - Prevención de visitas repetidas a una página<br> - Caché automática de clics en botones | [**Únete a Discord →**][discord-url] |
| **Herramientas de documentos**          | - Edición dinámica de archivos                                                                                                                                                | [**Únete a Discord →**][discord-url] |
| **Herramientas de terminal**            | - Mejores resultados en pruebas de rendimiento<br> - Integración con Terminal-Bench                                                                                           | [**Únete a Discord →**][discord-url] |
| **Entornos y aprendizaje por refuerzo** | - Diseño de entornos<br> - Generación de datos<br> - Integración con frameworks de aprendizaje por refuerzo (VERL, TRL, OpenRLHF)                                             | [**Únete a Discord →**][discord-url] |

## [🤝 Cómo contribuir][contribution-link]

Todas las formas de colaboración son bienvenidas. Consulta las incidencias y los proyectos de GitHub para encontrar una tarea que te interese. La [guía de contribución][contribution-link] explica cómo empezar.

## Colaboradores

<a href="https://github.com/eigent-ai/eigent/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=eigent-ai/eigent&amp;max=200&amp;columns=15" alt="Colaboradores de Eigent" />
</a>

Imagen creada con [contrib.rocks](https://contrib.rocks).

<br>

## [❤️ Patrocinio][sponsor-link]

Eigent se basa en la investigación y la infraestructura de [CAMEL-AI.org][camel-ai-org-github]. Al [patrocinar a CAMEL-AI.org][sponsor-link], también apoyas el desarrollo de Eigent.

## 📄 Licencia de código abierto

Este repositorio se distribuye bajo la [licencia Apache 2.0](LICENSE).

## 🌐 Comunidad y contacto

Para más información, escríbenos a info@eigent.ai.

- **GitHub Issues** — Informa de errores, propone funciones y sigue el desarrollo. [Abre una incidencia][github-issue-link]

- **Discord** — Recibe ayuda en tiempo real, conversa con la comunidad y descubre las novedades. [Únete a Discord](https://discord.com/invite/CNcNpquyDc)

- **X (Twitter)** — Síguenos para conocer las novedades, leer análisis sobre IA y recibir anuncios importantes. [Síguenos en X][social-x-link]

- **WeChat** — Escanea el código QR para añadir a nuestro asistente y unirte al grupo de la comunidad en WeChat.

<div align="center">
  <img alt="Código QR de WeChat" src="./src/assets/wechat_qr.jpg" width="200" style="display: inline-block; margin: 10px;">
</div>

<!-- LINK GROUP -->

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
