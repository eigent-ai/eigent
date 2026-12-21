<!-- markdownlint-disable-next-line MD041 -->
<div align="center"><a name="readme-top"></a>

[![Open Source Cowork | Eigent AI Workspace][image-head]][eigent-site]

### Erstelle deinen eigenen KI-Arbeitsbereich und betreibe ihn, wie du willst

<!-- SHIELD GROUP -->

[![Eigent herunterladen][download-shield]][eigent-download]
[![GitHub-Sterne][github-star]][eigent-github]
[![Eigent auf X][social-x-shield]][social-x-link]
[![Discord][discord-image]][discord-url]<br>
[![Reddit][reddit-image]][reddit-url]
[![Wechat][wechat-image]][wechat-url]
[![CAMEL-AI unterstützen][sponsor-shield]][sponsor-link]
[![Mit CAMEL entwickelt][built-with-camel]][camel-github]
[![Offene Stellen][join-us-image]][join-us]

</div>

<hr/>
<div align="center">

[Website][eigent-site] · [Eigent CLI](#eigent-cli) · [Demos](#demos) · [Dokumentation][docs-site] · [Feedback][github-issue-link]

[English](./README.md) · [Português](./README_PT-BR.md) · [简体中文](./README_CN.md) · [日本語](./README_JA.md) · [Español](./README_ES.md) · **Deutsch**

</div>
<br/>

**Eigent** ist ein Open-Source-Produkt für Cowork. Du arbeitest mit KI-Agenten in einem gemeinsamen Arbeitsbereich. Mit **Single Agent** kannst du ein Thema recherchieren, Dateien bearbeiten oder Code debuggen.

Mit **Multi-Agent Workforce** kannst du die Arbeit auf mehrere Agenten verteilen. Während ein Agent Quellen sammelt, analysiert ein anderer die Daten. Workforce basiert auf [CAMEL-AI][camel-site] und fasst die Ergebnisse in einem Bericht zusammen.

### ⭐ 100 % Open Source · 🥇 Lokale Installation · 🏆 MCP-Integration

- ✅ **Single Agent** — Bearbeite eine konkrete Aufgabe mit einem einzelnen Agenten.
- ✅ **Multi-Agent Workforce** — Verteile die Arbeit auf spezialisierte Agenten.
- ✅ **Sofort einsatzbereit** — Du brauchst keine technischen Einstellungen vorzunehmen.
- ✅ **Lokale Installation**
- ✅ **Open Source**
- ✅ **Freie Modellwahl** — Nutze ein in der Cloud gehostetes Modell, verwende deinen eigenen API-Schlüssel (BYOK) oder führe ein Modell lokal aus.
- ✅ **MCP-Integration**
- ✅ **Integration von Skills**
- ✅ **Integrierte Browser- und Terminalwerkzeuge**
- ⏳ **Teamfunktionen** — Demnächst verfügbar
- ✅ **Funktionen für Unternehmen** — Single Sign-on (SSO), Zugriffskontrolle, Monitoring, Evaluierung und Einrichtung maßgeschneiderter Umgebungen.

<br/>

[![Werde Teil des Eigent-Teams][image-join-us]][join-us]

<details>
<summary><kbd>Inhaltsverzeichnis</kbd></summary>

- [🚀 Erste Schritte mit Open-Source-Cowork](#-erste-schritte-mit-open-source-cowork)
  - [🏠 Lokale Installation (empfohlen)](#-lokale-installation-empfohlen)
  - [⚡ Schnellstart mit Cloud-Anbindung](#-schnellstart-mit-cloud-anbindung)
  - [🏢 Für Unternehmen](#-für-unternehmen)
  - [☁️ Cloud-Version](#%EF%B8%8F-cloud-version)
- [Eigent CLI](#eigent-cli)
- [Zentrale Funktionen](#zentrale-funktionen)
- [Demos](#demos)
- [🛠️ Technologien](#%EF%B8%8F-technologien)
  - [Backend](#backend)
  - [Frontend](#frontend)
- [🌟 Neuigkeiten zu Eigent](#-neuigkeiten-zu-eigent)
- [🗺️ Roadmap](#%EF%B8%8F-roadmap)
- [🤝 Mitmachen](#-mitmachen)
- [Mitwirkende](#mitwirkende)
- [❤️ Sponsoring](#%EF%B8%8F-sponsoring)
- [📄 Open-Source-Lizenz](#-open-source-lizenz)
- [🌐 Community und Kontakt](#-community-und-kontakt)

</details>

## 🚀 Erste Schritte mit Open-Source-Cowork

> **🔓 Offene Entwicklung** — Eigent ist von Anfang an **100 % Open Source**. Jede Funktion, jeder Commit und jede Entscheidung ist öffentlich nachvollziehbar. Wir glauben, dass die besten KI-Werkzeuge gemeinsam mit der Community entstehen.

### 🏠 Lokale Installation (empfohlen)

Wir empfehlen, Eigent lokal zu betreiben. So läuft Eigent eigenständig, du behältst die volle Kontrolle über deine Daten und brauchst kein Cloud-Konto.

👉 **[Vollständige Anleitung zur lokalen Installation](./server/README_EN.md)**

Die lokale Installation bietet dir diese Vorteile.

- Einen lokalen Server mit vollständiger API
- Anbindung lokaler Modelle über vLLM, Ollama, LM Studio und weitere Werkzeuge
- Vollständige Trennung von Cloud-Diensten
- Betrieb ohne externe Abhängigkeiten

### ⚡ Schnellstart mit Cloud-Anbindung

So probierst du Eigent mit unserem Cloud-Backend aus.

#### Voraussetzungen

- Node.js (Version 18 bis 22) und npm

#### Anleitung

```bash
git clone https://github.com/eigent-ai/eigent.git
cd eigent
npm install
npm run dev
```

> Dieser Modus verbindet sich mit den Cloud-Diensten von Eigent und erfordert ein Konto. Für den eigenständigen Betrieb folge der Anleitung zur [lokalen Installation](#-lokale-installation-empfohlen).

#### Abhängigkeiten aktualisieren

Aktualisiere nach jedem `git pull` die Abhängigkeiten von Frontend und Backend.

```bash
# 1. Frontend-Abhängigkeiten im Projektverzeichnis aktualisieren
npm install

# 2. Python-Abhängigkeiten im Verzeichnis backend aktualisieren
cd backend
uv sync
```

### 🏢 Für Unternehmen

Teste Agenten in Umgebungen, die auf die Arbeitsabläufe deines Teams zugeschnitten sind.

- **Identität und Zugriff** — Single Sign-on (SSO) und Zugriffskontrolle
- **Agentenbetrieb** — Monitoring, Evaluierung und Einrichtung maßgeschneiderter Umgebungen
- **Skalierbare Bereitstellung im Unternehmen**
- **Individuell vereinbarte Service Level Agreements (SLAs)** und Unterstützung bei der Einführung

📧 Bei Fragen [wende dich an unser Vertriebsteam](https://www.eigent.ai/contact-sales).

### ☁️ Cloud-Version

Wenn dein Team eine verwaltete Infrastruktur bevorzugt, könnt ihr auf unserer Cloud-Plattform direkt mit mehreren Agenten arbeiten. Wir stellen die Modelle, APIs und den Cloud-Speicher bereit.

- **Sofortiger Zugriff** — Richte in wenigen Minuten Abläufe mit mehreren Agenten ein.
- **Verwaltete Infrastruktur** — Wir kümmern uns um Skalierung, Updates und Wartung.
- **Premium-Support** — Mit einem Abo erhältst du bevorzugte Unterstützung von unserem Entwicklungsteam.

<div align="right">
<a href="https://www.eigent.ai/download">Auf Eigent.ai loslegen →</a>
</div>

## Eigent CLI

Starte Aufgaben im Terminal, auch wenn die Desktop-App geschlossen ist. Eigent startet im Hintergrund und zeigt den Fortschritt direkt im Terminal an.

**CLI installieren.** Öffne [Eigent Desktop][eigent-download] einmal. Führe unter macOS oder Linux den folgenden Befehl aus und befolge die Hinweise zu `PATH`. Die CLI-Anleitung beschreibt die Installation [unter Windows](docs/cli.md#with-the-desktop-app) und [aus dem Quellcode](docs/cli.md#without-the-desktop-app).

```bash
~/.eigent/bin/eigent install-path
```

**Erste Aufgabe ausführen.** [Richte ein Modell ein](docs/cli.md#with-no-app-open), beende die Desktop-App und öffne ein neues Terminal in einem Repository.

```bash
eigent run "Zeige TODOs" --space .
```

Mit `--space .` arbeitet der Agent im aktuellen Ordner. Ergänze `--mode workforce`, um die Aufgabe auf mehrere Agenten zu verteilen.

**Eine Aufgabe der Desktop-App im Terminal verfolgen.** Aktiviere **Einstellungen → Allgemein → Befehlszeilenzugriff** und starte die App neu. Mit `eigent tasks` listest du aktive Aufgaben auf. Mit `eigent follow TASK_ID` verfolgst du eine davon.

[CLI-Anleitung](docs/cli.md) · [Berechtigungen](docs/cli.md#permissions-and-protected-files) · [JSON-Ausgabe und Exitcodes](docs/cli.md#scripts)

## Zentrale Funktionen

Eigent ist Open Source. [Sieh dir den Quellcode an][eigent-github] oder [betreibe Eigent auf deiner eigenen Infrastruktur](https://www.eigent.ai/docs/self-hosting).

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/single-agent"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/single-agent.webp" alt="Neue Sitzung mit ausgewähltem Modus Single Agent"></a>
      <p><strong><a href="https://www.eigent.ai/docs/single-agent">Single Agent</a></strong>
      <br>Lass einen Agenten Dateien vergleichen und die Änderungen zusammenfassen.</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/workforce"><img src="https://www.eigent.ai/graphics/product-views/cowork.webp" alt="Abgeschlossene Sitzung mit Bericht und Tabelle"></a>
      <p><strong><a href="https://www.eigent.ai/docs/workforce">Multi-Agent Workforce</a></strong>
      <br>Verteile Recherche und Analyse auf verschiedene Agenten und prüfe die gemeinsamen Ergebnisse.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/scheduled"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/automation.webp" alt="Wöchentliche Wettbewerbsübersicht mit Ausführungsverlauf"></a>
      <p><strong><a href="https://www.eigent.ai/docs/scheduled">Automatisierungen</a></strong>
      <br>Plane einen wöchentlichen Bericht oder starte eine Aufgabe per Webhook.</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/skills"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/skills.webp" alt="Installierte Skills und Zugriffsrechte der Agenten"></a>
      <p><strong><a href="https://www.eigent.ai/docs/skills">Skills</a></strong>
      <br>Speichere einen Arbeitsablauf als Skill und lege fest, welche Agenten ihn nutzen dürfen.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/quick-start"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/new-space.webp" alt="Neuen Space aus einem lokalen Ordner erstellen"></a>
      <p><strong><a href="https://www.eigent.ai/docs/quick-start">Lokale Arbeitsbereiche</a></strong>
      <br>Nutze einen lokalen Ordner als Space und lege fest, was die Agenten ändern dürfen.</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/models"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/models.webp" alt="Modellanbieter und Einstellungen für das Standardmodell"></a>
      <p><strong><a href="https://www.eigent.ai/docs/models">Modellwahl</a></strong>
      <br>Verbinde dich über deinen API-Schlüssel mit einem Modellanbieter oder nutze ein lokales Modell mit Ollama.</p>
    </td>
  </tr>
</table>

## Demos

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/video"><img src="https://cdn.eigent.ai/usecase/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/assets/monthly_dev_reports_automated_eigent_with_deepseek_v4_pro_via_ollama.png" alt="Die Pull Requests eines Monats zusammenfassen"></a>
      <p><strong>Die Pull Requests eines Monats zusammenfassen</strong>
      <br><a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/video">▶ Video</a> · <a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama">Anleitung</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents/video"><img src="https://cdn.eigent.ai/usecase/eigent-gemini-managed-agents/assets/eigent-gemini-managed-agents.png" alt="CI-Fehler untersuchen"></a>
      <p><strong>CI-Fehler untersuchen</strong>
      <br><a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents/video">▶ Video</a> · <a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents">Anleitung</a></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/organize-desktop-files/video"><img src="https://cdn.eigent.ai/usecase/organize-desktop-files/assets/cowork_organise_folder.png" alt="Dateien auf dem Desktop ordnen"></a>
      <p><strong>Dateien auf dem Desktop ordnen</strong>
      <br><a href="https://www.eigent.ai/use-cases/organize-desktop-files/video">▶ Video</a> · <a href="https://www.eigent.ai/use-cases/organize-desktop-files">Anleitung</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting/video"><img src="https://cdn.eigent.ai/usecase/ticket-management-system-integration-and-reporting/assets/ticket_management_system_integration_and_reporting.png" alt="Ticketdaten als Diagramm darstellen"></a>
      <p><strong>Ticketdaten als Diagramm darstellen</strong>
      <br><a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting/video">▶ Video</a> · <a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting">Anleitung</a></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games/video"><img src="https://cdn.eigent.ai/usecase/build-10-cny-horse-themed-html5-games/assets/build_10_cny_horse_themed_html5_games.png" alt="10 HTML5-Spiele entwickeln"></a>
      <p><strong>10 HTML5-Spiele entwickeln</strong>
      <br><a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games/video">▶ Video</a> · <a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games">Anleitung</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini/video"><img src="https://cdn.eigent.ai/usecase/build-3d-snow-bros-platformer-gemini/assets/build_3d_snow_bros_platformer_gemini.png" alt="Ein 3D-Plattformspiel entwickeln"></a>
      <p><strong>Ein 3D-Plattformspiel entwickeln</strong>
      <br><a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini/video">▶ Video</a> · <a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini">Anleitung</a></p>
    </td>
  </tr>
</table>

[Weitere Anwendungsfälle entdecken →](https://www.eigent.ai/use-cases)

## 🛠️ Technologien

### Backend

- **Laufzeitumgebung für Agenten** — Python 3.11, CAMEL
- **API** — FastAPI, Uvicorn
- **Lokale Datenspeicherung** — SQLite
- **Python-Paketverwaltung** — uv
- **Selbst gehosteter Server** — FastAPI, SQLModel, PostgreSQL
- **Serverauthentifizierung** — OAuth 2.0, PyJWT, Passlib

### Frontend

- **Desktop-App** — Electron
- **Benutzeroberfläche** — React, TypeScript, Vite
- **UI-Komponenten** — Tailwind CSS, Radix UI, Lucide React
- **Animationen** — Motion, Framer Motion
- **Zustandsverwaltung im Client** — Zustand
- **Daten und Cache für Automatisierungen** — TanStack Query

## 🌟 Neuigkeiten zu Eigent

> [!IMPORTANT]
>
> **Gib Eigent einen Stern** ⭐ und aktiviere auf GitHub die Benachrichtigungen für Releases, um über neue Versionen informiert zu werden.

![So gibst du Eigent auf GitHub einen Stern][image-star-us]

## 🗺️ Roadmap

Gemeinsam mit der Community entwickeln wir unser Open-Source-Produkt für Cowork weiter. Als Nächstes planen wir folgende Verbesserungen.

| Bereich                                | Geplante Verbesserungen                                                                                                                                               | Discord-Kanal                          |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| **Kontextverwaltung**                  | - Prompts zwischenspeichern<br> - Systemprompt optimieren<br> - Docstrings der Werkzeuge verbessern<br> - Kontext komprimieren                                        | [**Discord beitreten →**][discord-url] |
| **Multimodale Funktionen**             | - Bilder im Browser genauer erkennen<br> - Videogenerierung erweitern                                                                                                 | [**Discord beitreten →**][discord-url] |
| **Multiagentensystem**                 | - Feste Arbeitsabläufe in Workforce unterstützen<br> - Dialoge über mehrere Runden in Workforce ermöglichen                                                           | [**Discord beitreten →**][discord-url] |
| **Browserwerkzeuge**                   | - BrowseComp integrieren<br> - Benchmark-Ergebnisse verbessern<br> - Wiederholte Seitenaufrufe vermeiden<br> - Klicks auf Schaltflächen automatisch zwischenspeichern | [**Discord beitreten →**][discord-url] |
| **Dokumentwerkzeuge**                  | - Dynamische Dateibearbeitung ermöglichen                                                                                                                             | [**Discord beitreten →**][discord-url] |
| **Terminalwerkzeuge**                  | - Benchmark-Ergebnisse verbessern<br> - Terminal-Bench integrieren                                                                                                    | [**Discord beitreten →**][discord-url] |
| **Umgebungen und bestärkendes Lernen** | - Umgebungen entwerfen<br> - Daten generieren<br> - Frameworks für bestärkendes Lernen integrieren (VERL, TRL, OpenRLHF)                                              | [**Discord beitreten →**][discord-url] |

## [🤝 Mitmachen][contribution-link]

Jeder Beitrag ist willkommen. In den Issues und Projekten auf GitHub findest du Aufgaben, die zu deinen Interessen passen. Unser [Leitfaden für Beiträge][contribution-link] hilft dir beim Einstieg.

## Mitwirkende

<a href="https://github.com/eigent-ai/eigent/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=eigent-ai/eigent&amp;max=200&amp;columns=15" alt="Mitwirkende an Eigent" />
</a>

Grafik erstellt mit [contrib.rocks](https://contrib.rocks).

<br>

## [❤️ Sponsoring][sponsor-link]

Eigent baut auf den Forschungsergebnissen und der Infrastruktur von [CAMEL-AI.org][camel-ai-org-github] auf. Mit einem [Sponsoring für CAMEL-AI.org][sponsor-link] unterstützt du auch die Weiterentwicklung von Eigent.

## 📄 Open-Source-Lizenz

Dieses Repository steht unter der [Apache-Lizenz 2.0](LICENSE).

## 🌐 Community und Kontakt

Für weitere Informationen schreib uns an info@eigent.ai.

- **GitHub Issues** — Melde Fehler, schlage Funktionen vor und verfolge die Entwicklung. [Issue erstellen][github-issue-link]

- **Discord** — Hol dir direkt Hilfe, tausche dich mit der Community aus und bleib auf dem Laufenden. [Discord beitreten](https://discord.com/invite/CNcNpquyDc)

- **X (Twitter)** — Hier findest du Neuigkeiten, Einblicke in die KI-Forschung und wichtige Ankündigungen. [Folge uns auf X][social-x-link]

- **WeChat** — Scanne den QR-Code, um unseren Assistenten hinzuzufügen und der WeChat-Gruppe beizutreten.

<div align="center">
  <img alt="QR-Code für WeChat" src="./src/assets/wechat_qr.jpg" width="200" style="display: inline-block; margin: 10px;">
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
