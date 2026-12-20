<div align="center"><a name="readme-top"></a>

[![Open Source Cowork | Eigent AI Workspace][image-head]][eigent-site]

### Eigent: 卓越した生産性を実現するオープンソースの Cowork デスクトップ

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

[公式サイト][eigent-site] · [Eigent CLI](#eigent-cli) · [デモ](#デモ) · [ドキュメント][docs-site] · [フィードバック][github-issue-link]

[English](./README.md) · [Português](./README_PT-BR.md) · [简体中文](./README_CN.md) · **日本語** · [Español](./README_ES.md) · [Deutsch](./README_DE.md)

</div>
<br/>

**Eigent** は、AI エージェントと同じワークスペースで作業できるオープンソースの Cowork 製品です。まずは **Single Agent** で、調査やファイルの編集、コードのデバッグを 1 つのエージェントに任せられます。

複雑なタスクには **マルチエージェントチーム（Workforce）** を使えます。[CAMEL-AI][camel-site] を基盤とする Workforce では、複数のエージェントが調査や分析を並行して進め、結果を 1 つのレポートにまとめます。

### ⭐ 100%オープンソース - 🥇 ローカルデプロイメント - 🏆 MCP統合

- ✅ **Single Agent** - 1 つのエージェントとタスクを進める
- ✅ **マルチエージェントチーム（Workforce）** - 複数のエージェントで作業を分担
- ✅ **ゼロセットアップ** - 技術的な設定は不要
- ✅ **ローカルデプロイメント**
- ✅ **オープンソース**
- ✅ **お好みのモデルを選択** - クラウドでホストされるモデル、ご自身の API キー（BYOK）を使うモデル、ローカルモデルに対応
- ✅ **MCP統合**
- ✅ **スキル統合**
- ✅ **組み込みブラウザ＆ターミナルツールキット**
- ⏳ **チーム機能** - 近日公開
- ✅ **エンタープライズ機能** - SSO、アクセス制御、モニタリング、評価、カスタム環境構築サービス

<br/>

[![Eigent のチームに参加する][image-join-us]][join-us]

<details>
<summary><kbd>目次</kbd></summary>

#### TOC

- [🚀 はじめに - オープンソース Cowork](#-はじめに---オープンソース Cowork)
  - [🏠 ローカルデプロイメント（推奨）](#-%E3%83%AD%E3%83%BC%E3%82%AB%E3%83%AB%E3%83%87%E3%83%97%E3%83%AD%E3%82%A4%E3%83%A1%E3%83%B3%E3%83%88%E6%8E%A8%E5%A5%A8)
  - [⚡ クイックスタート（クラウド接続）](#-%E3%82%AF%E3%82%A4%E3%83%83%E3%82%AF%E3%82%B9%E3%82%BF%E3%83%BC%E3%83%88%E3%82%AF%E3%83%A9%E3%82%A6%E3%83%89%E6%8E%A5%E7%B6%9A)
  - [🏢 エンタープライズ](#-%E3%82%A8%E3%83%B3%E3%82%BF%E3%83%BC%E3%83%97%E3%83%A9%E3%82%A4%E3%82%BA)
  - [☁️ クラウドバージョン](#%EF%B8%8F-%E3%82%AF%E3%83%A9%E3%82%A6%E3%83%89%E3%83%90%E3%83%BC%E3%82%B8%E3%83%A7%E3%83%B3)
- [Eigent CLI](#eigent-cli)
- [主な機能](#主な機能)
- [デモ](#デモ)
- [🛠️ 技術スタック](#%EF%B8%8F-%E6%8A%80%E8%A1%93%E3%82%B9%E3%82%BF%E3%83%83%E3%82%AF)
  - [バックエンド](#%E3%83%90%E3%83%83%E3%82%AF%E3%82%A8%E3%83%B3%E3%83%89)
  - [フロントエンド](#%E3%83%95%E3%83%AD%E3%83%B3%E3%83%88%E3%82%A8%E3%83%B3%E3%83%89)
- [🌟 最新情報を入手 - オープンソース Cowork](#最新情報を入手---オープンソース Cowork)
- [🗺️ ロードマップ - オープンソース Cowork](#️-ロードマップ---オープンソース Cowork)
- [📖 コントリビューション](#-%E3%82%B3%E3%83%B3%E3%83%88%E3%83%AA%E3%83%93%E3%83%A5%E3%83%BC%E3%82%B7%E3%83%A7%E3%83%B3)
  - [コントリビューター](#コントリビューター)
- [エコシステム](#%E3%82%A8%E3%82%B3%E3%82%B7%E3%82%B9%E3%83%86%E3%83%A0)
- [📄 オープンソースライセンス](#-%E3%82%AA%E3%83%BC%E3%83%97%E3%83%B3%E3%82%BD%E3%83%BC%E3%82%B9%E3%83%A9%E3%82%A4%E3%82%BB%E3%83%B3%E3%82%B9)
- [🌐 コミュニティ & お問い合わせ](#-%E3%82%B3%E3%83%9F%E3%83%A5%E3%83%8B%E3%83%86%E3%82%A3--%E3%81%8A%E5%95%8F%E3%81%84%E5%90%88%E3%82%8F%E3%81%9B)

####

<br/>

</details>

## **🚀 はじめに - オープンソース Cowork**

> **🔓 オープンに開発** — Eigentは初日から**100%オープンソース**です。すべての機能、すべてのコミット、すべての決定が透明です。最高のAIツールは、閉じられたドアの後ろではなく、コミュニティと共にオープンに構築されるべきだと信じています。

### 🏠 ローカルデプロイメント（推奨）

Eigentを実行する推奨方法 — データを完全に制御でき、クラウドアカウント不要で完全にスタンドアロンで動作します。

👉 **[ローカルデプロイメント完全ガイド](./server/README_EN.md)**

このセットアップには以下が含まれます：

- 完全なAPIを備えたローカルバックエンドサーバー
- ローカルモデル統合（vLLM、Ollama、LM Studioなど）
- クラウドサービスからの完全な分離
- 外部依存ゼロ

### ⚡ クイックスタート（クラウド接続）

クラウドバックエンドを使用した簡単なプレビュー — 数秒で開始できます：

#### 前提条件

- Node.js（バージョン18-22）およびnpm

#### 手順

```bash
git clone https://github.com/eigent-ai/eigent.git
cd eigent
npm install
npm run dev
```

> 注：このモードはEigentクラウドサービスに接続し、アカウント登録が必要です。完全にスタンドアロンで使用する場合は、代わりに[ローカルデプロイメント](#-%E3%83%AD%E3%83%BC%E3%82%AB%E3%83%AB%E3%83%87%E3%83%97%E3%83%AD%E3%82%A4%E3%83%A1%E3%83%B3%E3%83%88%E6%8E%A8%E5%A5%A8)を使用してください。

#### 依存関係の更新

新しいコードを取得（`git pull`）した後、フロントエンドとバックエンドの両方の依存関係を更新します：

```bash
# 1. フロントエンド依存関係を更新（プロジェクトルートで）
npm install

# 2. バックエンド/Python依存関係を更新（backendディレクトリで）
cd backend
uv sync
```

### 🏢 エンタープライズ

業務に合わせた環境を構築し、エージェントのテストと評価を支援します。

- **エンタープライズ機能** - SSO、アクセス制御、モニタリング、評価、カスタム環境構築サービス
- **スケーラブルなエンタープライズデプロイメント**
- **交渉可能なSLA** & 導入サービス

📧 詳細については、[営業チームにお問い合わせください](https://www.eigent.ai/contact-sales)。

### ☁️ クラウドバージョン

マネージドインフラストラクチャを好むチーム向けに、クラウドプラットフォームも提供しています。セットアップの複雑さなしにEigentのマルチエージェントAI機能を体験する最速の方法です。モデル、API、クラウドストレージをホストし、Eigentがシームレスに動作することを保証します。

- **即時アクセス** - 数分でマルチエージェントワークフローの構築を開始。
- **マネージドインフラストラクチャ** - スケーリング、更新、メンテナンスを私たちが処理。
- **プレミアムサポート** - サブスクリプションでエンジニアリングチームからの優先サポートを受けられます。

<div align="right">
<a href="https://www.eigent.ai/download">Eigent.aiで始める →</a>
</div>

## Eigent CLI

デスクトップアプリを閉じたままでも、ターミナルからタスクを実行できます。Eigent がバックグラウンドで起動し、進捗をターミナルに表示します。

**CLI のセットアップ**　[Eigent デスクトップアプリ][eigent-download]を一度起動します。macOS または Linux では次のコマンドを実行し、表示される案内に従って PATH を設定します。[Windows](docs/cli.md#with-the-desktop-app) を使う場合や[ソースからインストール](docs/cli.md#without-the-desktop-app)する場合は、CLI ガイドをご覧ください。

```bash
~/.eigent/bin/eigent install-path
```

**最初のタスクを実行する**　[モデルを設定](docs/cli.md#with-no-app-open)してデスクトップアプリを終了し、リポジトリで新しいターミナルを開きます。

```bash
eigent run "TODO を一覧表示" --space .
```

`--space .` は現在のフォルダーを作業場所に指定します。通常は 1 つのエージェントが担当し、`--mode workforce` を追加すると複数のエージェントが作業を分担します。

**アプリと併用する**　**設定 → 一般 → コマンドラインアクセス** を有効にし、アプリを再起動します。`eigent tasks` で実行中のタスクを一覧表示し、`eigent follow TASK_ID` で進捗を確認できます。

[CLI ガイド](docs/cli.md) · [権限](docs/cli.md#permissions-and-protected-files) · [JSON 出力と終了コード](docs/cli.md#scripts)

## 主な機能

Eigent はオープンソースです。[ソースコードを確認][eigent-github]したり、[自社の環境で運用](https://www.eigent.ai/docs/self-hosting)したりできます。

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/single-agent"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/single-agent.webp" alt="Single Agent を選択した新しいセッション"></a>
      <p><strong><a href="https://www.eigent.ai/docs/single-agent">Single Agent</a></strong>
      <br>ファイルを比較して変更点をまとめる作業を 1 つのエージェントに任せます。</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/workforce"><img src="https://www.eigent.ai/graphics/product-views/cowork.webp" alt="セッションで作成したレポートと表計算シート"></a>
      <p><strong><a href="https://www.eigent.ai/docs/workforce">Workforce</a></strong>
      <br>調査と分析を複数のエージェントに分担させ、結果をまとめて確認できます。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/scheduled"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/automation.webp" alt="競合の週次レポートと実行履歴"></a>
      <p><strong><a href="https://www.eigent.ai/docs/scheduled">自動化</a></strong>
      <br>週報の作成を予約したり、Webhook でタスクを開始したりできます。</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/skills"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/skills.webp" alt="インストール済みのスキルとアクセス権限"></a>
      <p><strong><a href="https://www.eigent.ai/docs/skills">スキル</a></strong>
      <br>作業手順をスキルとして保存し、利用できるエージェントを選びます。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/quick-start"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/new-space.webp" alt="ローカルフォルダーからスペースを作成"></a>
      <p><strong><a href="https://www.eigent.ai/docs/quick-start">ローカル作業環境</a></strong>
      <br>ローカルフォルダーをスペースに指定し、エージェントの権限を設定します。</p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/docs/models"><img src="https://www.eigent.ai/docs/docs_content/assets/v2/models.webp" alt="モデルプロバイダーと既定のモデル設定"></a>
      <p><strong><a href="https://www.eigent.ai/docs/models">モデルの選択</a></strong>
      <br>自分の API キーでクラウドモデルに接続するか、Ollama でローカルモデルを実行します。</p>
    </td>
  </tr>
</table>

## デモ

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/video"><img src="https://cdn.eigent.ai/usecase/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/assets/monthly_dev_reports_automated_eigent_with_deepseek_v4_pro_via_ollama.png" alt="プルリクエストから月報を作る"></a>
      <p><strong>プルリクエストから月報を作る</strong>
      <br><a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama/video">▶ 動画</a> · <a href="https://www.eigent.ai/use-cases/monthly-dev-reports-automated-eigent-with-deepseek-v4-pro-via-ollama">ガイド</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents/video"><img src="https://cdn.eigent.ai/usecase/eigent-gemini-managed-agents/assets/eigent-gemini-managed-agents.png" alt="CI テストの失敗原因を調べる"></a>
      <p><strong>CI テストの失敗原因を調べる</strong>
      <br><a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents/video">▶ 動画</a> · <a href="https://www.eigent.ai/use-cases/eigent-gemini-managed-agents">ガイド</a></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/organize-desktop-files/video"><img src="https://cdn.eigent.ai/usecase/organize-desktop-files/assets/cowork_organise_folder.png" alt="デスクトップのファイルを整理する"></a>
      <p><strong>デスクトップのファイルを整理する</strong>
      <br><a href="https://www.eigent.ai/use-cases/organize-desktop-files/video">▶ 動画</a> · <a href="https://www.eigent.ai/use-cases/organize-desktop-files">ガイド</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting/video"><img src="https://cdn.eigent.ai/usecase/ticket-management-system-integration-and-reporting/assets/ticket_management_system_integration_and_reporting.png" alt="チケットの集計結果をグラフにする"></a>
      <p><strong>チケットの集計結果をグラフにする</strong>
      <br><a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting/video">▶ 動画</a> · <a href="https://www.eigent.ai/use-cases/ticket-management-system-integration-and-reporting">ガイド</a></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games/video"><img src="https://cdn.eigent.ai/usecase/build-10-cny-horse-themed-html5-games/assets/build_10_cny_horse_themed_html5_games.png" alt="春節の HTML5 ゲームを 10 本作る"></a>
      <p><strong>春節の HTML5 ゲームを 10 本作る</strong>
      <br><a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games/video">▶ 動画</a> · <a href="https://www.eigent.ai/use-cases/build-10-cny-horse-themed-html5-games">ガイド</a></p>
    </td>
    <td width="50%" valign="top">
      <a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini/video"><img src="https://cdn.eigent.ai/usecase/build-3d-snow-bros-platformer-gemini/assets/build_3d_snow_bros_platformer_gemini.png" alt="3D アクションゲームを作る"></a>
      <p><strong>3D アクションゲームを作る</strong>
      <br><a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini/video">▶ 動画</a> · <a href="https://www.eigent.ai/use-cases/build-3d-snow-bros-platformer-gemini">ガイド</a></p>
    </td>
  </tr>
</table>

[その他のユースケースを見る →](https://www.eigent.ai/use-cases)

## 🛠️ 技術スタック

### バックエンド

- **エージェント実行環境** — Python 3.11, CAMEL
- **API** — FastAPI, Uvicorn
- **ローカルストレージ** — SQLite
- **Python パッケージ管理** — uv
- **セルフホストサーバー** — FastAPI, SQLModel, PostgreSQL
- **サーバー認証** — OAuth 2.0, PyJWT, Passlib

### フロントエンド

- **デスクトップアプリ** — Electron
- **画面構成** — React, TypeScript, Vite
- **UI コンポーネント** — Tailwind CSS, Radix UI, Lucide React
- **アニメーション** — Motion, Framer Motion
- **クライアントの状態管理** — Zustand
- **自動化データとキャッシュ** — TanStack Query

## 🌟 最新情報を入手 - オープンソース Cowork

> [!IMPORTANT]
>
> **Eigentにスター**を付けると、GitHubからすべてのリリース通知を遅延なく受け取れます ⭐️

![][image-star-us]

## 🗺️ ロードマップ - オープンソース Cowork

私たちのオープンソース Coworkはコミュニティからのフィードバックを取り入れながら進化を続けています。次に予定されている内容は以下の通りです：

| トピック                         | 課題                                                                                                             | Discordチャンネル                                            |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| **コンテキストエンジニアリング** | - プロンプトキャッシング<br> - システムプロンプト最適化<br> - ツールキットdocstring最適化<br> - コンテキスト圧縮 | [**Discordに参加 →**](https://discord.com/invite/CNcNpquyDc) |
| **マルチモーダル強化**           | - ブラウザ使用時のより正確な画像理解<br> - 高度な動画生成                                                        | [**Discordに参加 →**](https://discord.com/invite/CNcNpquyDc) |
| **マルチエージェントシステム**   | - 固定ワークフローをサポートするワークフォース<br> - マルチラウンド変換をサポートするワークフォース              | [**Discordに参加 →**](https://discord.com/invite/CNcNpquyDc) |
| **ブラウザツールキット**         | - BrowseComp統合<br> - ベンチマーク改善<br> - 繰り返しページ訪問の禁止<br> - 自動キャッシュボタンクリック        | [**Discordに参加 →**](https://discord.com/invite/CNcNpquyDc) |
| **ドキュメントツールキット**     | - 動的ファイル編集のサポート                                                                                     | [**Discordに参加 →**](https://discord.com/invite/CNcNpquyDc) |
| **ターミナルツールキット**       | - ベンチマーク改善<br> - Terminal-Bench統合                                                                      | [**Discordに参加 →**](https://discord.com/invite/CNcNpquyDc) |
| **環境 & RL**                    | - 環境設計<br> - データ生成<br> - RLフレームワーク統合（VERL、TRL、OpenRLHF）                                    | [**Discordに参加 →**](https://discord.com/invite/CNcNpquyDc) |

## [🤝 コントリビューション][contribution-link]

私たちは信頼を築き、あらゆる形式のオープンソースコラボレーションを歓迎することを信じています。あなたの創造的な貢献が`Eigent`のイノベーションを推進します。GitHubのissuesとプロジェクトを探索して、あなたの力を見せてください 🤝❤️ [コントリビューションガイドライン][contribution-link]

## コントリビューター

<a href="https://github.com/eigent-ai/eigent/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=eigent-ai/eigent&amp;max=200&amp;columns=15" alt="Eigent のコントリビューター" />
</a>

[contrib.rocks](https://contrib.rocks) で作成しました。

<br>

## [❤️ スポンサー][sponsor-link]

Eigentは[CAMEL-AI.org][camel-ai-org-github]の研究とインフラストラクチャの上に構築されています。[CAMEL-AI.orgをスポンサー][sponsor-link]することで`Eigent`がより良くなります。

## **📄 オープンソースライセンス**

このリポジトリは[Apache License 2.0](LICENSE)の下でライセンスされています。

## 🌐 コミュニティ & お問い合わせ

詳細については info@eigent.ai までお問い合わせください

- **GitHub Issues:** バグ報告、機能リクエスト、開発の追跡。[Issueを提出][github-issue-link]

- **Discord:** リアルタイムサポート、コミュニティとのチャット、最新情報の入手。[参加する](https://discord.com/invite/CNcNpquyDc)

- **X（Twitter）:** 更新情報、AIインサイト、重要なお知らせをフォロー。[フォローする][social-x-link]

- **WeChatコミュニティ:** 以下のQRコードをスキャンしてWeChatアシスタントを追加し、WeChatコミュニティグループに参加してください。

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
