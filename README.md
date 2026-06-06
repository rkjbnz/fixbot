# 🤖 FixBot

**AI-powered error-to-fix pipeline** — from support tickets and error alerts to local branch fixes, right inside your editor.

FixBot connects to your error monitoring and ticketing tools (Sentry, Jira, Datadog, New Relic, GitHub Issues), uses AI to analyze issues, finds the relevant code in your local workspace, generates a fix, and creates a branch for you to review.

> **Philosophy:** FixBot is a developer tool, not a SaaS. It runs locally, integrates into your existing workflow, and keeps the developer in the loop. No code leaves your machine except for the AI API call.

---

## How It Works

```
┌─────────────┐    ┌─────────────┐    ┌─────────────┐
│   Sentry     │    │   Datadog    │    │    Jira      │
│   Datadog    │───▶│  Connectors  │───▶│  Normalized  │
│   New Relic  │    │  (plugins)   │    │   Issue      │
│   Jira       │    └─────────────┘    └──────┬──────┘
│   GitHub     │                               │
└─────────────┘                               ▼
                                    ┌─────────────────┐
                                    │  Context Builder │
                                    │  (stack traces,  │
                                    │   transactions,  │
                                    │   SQL analysis,  │
                                    │   git history)   │
                                    └────────┬────────┘
                                             │
                                             ▼
                                    ┌─────────────────┐
                                    │   AI Provider    │
                                    │  (VS Code LM,   │
                                    │   Claude, GPT,   │
                                    │   Ollama)        │
                                    └────────┬────────┘
                                             │
                                             ▼
                                    ┌─────────────────┐
                                    │   Fix Engine     │
                                    │  (branch, apply  │
                                    │   — no commit)   │
                                    └────────┬────────┘
                                             │
                                             ▼
                                    ┌─────────────────┐
                                    │  Developer       │
                                    │  reviews diff,   │
                                    │  commits when    │
                                    │  satisfied       │
                                    └─────────────────┘
```

## Features

- **Modular connector plugins** — install only the connectors you need; the core extension stays lean
- **Issue panel** — sidebar tree view showing issues from all connected sources, grouped by provider
- **Guided setup** — when no connectors are installed, the issue pane walks you through selecting and installing them
- **One-click fix** — click the wrench icon to generate an AI fix on a new branch
- **Resolve button** — mark issues as resolved in the source system directly from VS Code
- **No auto-commit** — changes are applied as unstaged files so you can review diffs before committing
- **Live AI streaming** — watch the AI response generate in real-time via the "FixBot AI" output channel
- **Progress visibility** — notification updates at each step (resolving files, generating fix, applying changes)
- **Smart context resolution** — uses stack traces, transaction metadata, SQL analysis, and text search to find the right files
- **Performance issue support** — understands N+1 queries, extracts table names from SQL, finds resolvers/models
- **VS Code LM integration** — uses whatever AI model you already have (Copilot, Claude extension) — no separate API key needed
- **`.env` support** — credentials loaded from `.fixbot/.env` or `.env` in your project root

---

## Quick Start

### 1. Install the VS Code Extension

```sh
# From the marketplace (when published)
code --install-extension fixbot-dev.fixbot

# Or build from source
cd packages/vscode-extension
npm run build
npm run package
code --install-extension fixbot-0.2.0.vsix
```

### 2. Install Connectors

FixBot uses a modular plugin system — connectors are installed separately so the extension only includes what you use.

**Option A: Guided setup (recommended)**

Open the FixBot panel in the sidebar. If no connectors are installed, you'll see a "Setup Connectors" button. Click it to select which connectors to install.

**Option B: Command palette**

Run **"FixBot: Setup Connectors"** from the command palette (`Cmd+Shift+P`).

**Option C: Manual install**

Connectors are installed to `~/.fixbot/connectors/` and shared across all workspaces:

```sh
cd ~/.fixbot/connectors
npm install @fixbot/connector-sentry @fixbot/connector-jira
```

Available official connectors:

| Package | Service |
| --- | --- |
| `@fixbot/connector-sentry` | Sentry.io |
| `@fixbot/connector-jira` | Atlassian Jira |
| `@fixbot/connector-newrelic` | New Relic |
| `@fixbot/connector-datadog` | Datadog |
| `@fixbot/connector-github-issues` | GitHub Issues |

### 3. Create a Configuration File

Create `.fixbot/config.yml` in your repository root (or use the "FixBot: Initialize Configuration" command):

```yaml
version: "1"

ai:
  provider: vscode-lm # Uses your existing VS Code AI (Copilot/Claude) — no key needed

connectors:
  - type: sentry
    name: "Production Errors"
    enabled: true
    options:
      authToken: ${SENTRY_AUTH_TOKEN}
      organization: my-org
      project: my-project
    filters:
      minSeverity: high

  - type: jira
    name: "Bug Tickets"
    enabled: true
    options:
      baseUrl: https://yourcompany.atlassian.net
      email: ${JIRA_EMAIL}
      apiToken: ${JIRA_API_TOKEN}
      jql: "type = Bug AND status != Done"

git:
  branchPattern: "fixbot/{source}-{issue_id}"
  baseBranch: main
  autoPush: false
```

### 4. Add Credentials

Create `.fixbot/.env` (or `.env` in your project root):

```env
SENTRY_AUTH_TOKEN=sntryu_your_token_here
JIRA_API_TOKEN=your_jira_token_here
JIRA_EMAIL=you@example.com
```

> **Important:** Add `.fixbot/.env` to your `.gitignore`.

### 5. Add Project Context (Recommended)

Create `.fixbot/CONTEXT.md` — this tells the AI about your coding conventions:

```markdown
# Project Context

## Conventions

- Use the Result<T, E> pattern for error handling
- All API responses go through ResponseBuilder
- Tests use vitest, placed next to source files

## Service Map

| Service | Path              | Monitoring |
| ------- | ----------------- | ---------- |
| API     | services/api/     | Sentry     |
| Workers | services/workers/ | Datadog    |
```

### 6. Use It

Open the FixBot panel in the VS Code sidebar. Issues from your connected services appear automatically.

- **Fix an issue:** Click the wrench (🔧) icon on any issue
- **Resolve an issue:** Click the checkmark (✓) icon to mark it resolved in the source system
- **View details:** Click an issue to see its description, error, and environment info
- **Refresh:** Click the refresh button in the panel header
- **Chat:** Use `@fixbot /fix` in VS Code chat to fix issues conversationally

---

## Obtaining API Keys

### Sentry (Personal Auth Token)

1. Go to https://sentry.io/settings/account/api/auth-tokens/
2. Click **"Create New Token"**
3. Select scopes: `event:read`, `project:read`, `org:read` (minimum required)
4. Copy the token (starts with `sntryu_`) and save it — you can only see it once
5. Add to your `.env`:
   ```
   SENTRY_AUTH_TOKEN=sntryu_your_token_here
   ```
6. In `config.yml`, set `organization` and `project` to your Sentry org and project slugs (visible in your Sentry URL: `https://sentry.io/organizations/{org}/issues/?project={project}`)

### Jira (Personal API Token)

1. Go to https://id.atlassian.com/manage-profile/security/api-tokens
2. Click **"Create API token"**
3. Give it a label (e.g., "fixbot") and click **Create**
4. Copy the token immediately — you can only see it once
5. Add to your `.env`:
   ```
   JIRA_API_TOKEN=your_token_here
   JIRA_EMAIL=your-atlassian-email@example.com
   ```
6. In `config.yml`, set `baseUrl` to your Atlassian instance URL (e.g., `https://yourcompany.atlassian.net`)

> **Note:** This must be a **Personal API Token** from the link above — not an OAuth app token or Admin API key. The token format is a short random string, not a long `ATATT3xF...` prefixed token.

### Datadog (API + App Keys)

1. Go to https://app.datadoghq.com/organization-settings/api-keys
2. Click **"New Key"**, give it a name, copy the **API Key**
3. Go to https://app.datadoghq.com/organization-settings/application-keys
4. Click **"New Key"**, give it a name, copy the **Application Key**
5. Add to your `.env`:
   ```
   DD_API_KEY=your_api_key
   DD_APP_KEY=your_app_key
   ```

### GitHub Issues (Personal Access Token)

1. Go to https://github.com/settings/tokens?type=beta (Fine-grained tokens)
2. Click **"Generate new token"**
3. Select the repository, grant `Issues: Read` permission
4. Copy the token and add to your `.env`:
   ```
   GITHUB_TOKEN=github_pat_your_token_here
   ```

### New Relic (User API Key)

1. Go to https://one.newrelic.com/api-keys
2. Click **"Create a key"**, select **User** as the key type
3. Give it a name (e.g., "fixbot") and click **Create**
4. Copy the key (starts with `NRAK-`) and add to your `.env`:
   ```
   NEW_RELIC_API_KEY=NRAK-your_key_here
   ```
5. Find your Account ID at https://one.newrelic.com/accounts (visible in the URL or account dropdown)
6. In `config.yml`, set `accountId` to your numeric account ID and `region` to `US` or `EU` based on your data center

---

## Architecture

FixBot is a monorepo with a lean core and modular connector plugins:

### `@fixbot/core`

The engine. Handles context assembly, AI prompt construction, fix generation, and git operations. Model-agnostic — works with VS Code's built-in language models, Claude, OpenAI, Ollama, or any OpenAI-compatible API.

### `@fixbot/connector-*` (plugins)

Adapters for external services. Each connector is an **independently installable npm package** — only the connectors you use are loaded at runtime. They are installed to `~/.fixbot/connectors/` and shared across all your workspaces.

| Connector                         | Source         | Status      |
| --------------------------------- | -------------- | ----------- |
| `@fixbot/connector-sentry`        | Sentry.io      | ✅ Ready    |
| `@fixbot/connector-jira`          | Atlassian Jira | ✅ Ready    |
| `@fixbot/connector-newrelic`      | New Relic      | ✅ Ready    |
| `@fixbot/connector-datadog`       | Datadog        | 🚧 Scaffold |
| `@fixbot/connector-github-issues` | GitHub Issues  | 🚧 Scaffold |

### `fixbot` (VS Code Extension)

The developer-facing UI. Ships with **zero bundled connectors** to stay lean. Provides:

- Guided connector installation via the Issue Pane welcome view
- Sidebar issue panel with fix/resolve inline buttons
- Live AI streaming output channel
- Step-by-step progress notifications
- `@fixbot` chat participant for conversational interaction
- Command palette integration

---

## Context Resolution

FixBot uses multiple strategies to find the right files for each issue:

1. **Stack trace resolution** — maps frame paths to local files (handles Docker paths, Capistrano releases, gem/vendor exclusion)
2. **Transaction analysis** — parses `Controller#action` patterns from Sentry transaction tags to find entry points
3. **SQL/model extraction** — for N+1 and performance issues, extracts table names from SQL queries and finds corresponding model files and association loading code
4. **Text search** — greps for class names, method names, and identifiers from the error message
5. **Related files** — finds tests, importers, and interfaces for the top-ranked files

All strategies contribute scores. The highest-scoring files are included in the AI context — no file type is arbitrarily prioritized over another.

---

## Writing a Connector

Connectors implement the `ErrorConnector` interface and are published as npm packages.

### Package structure

```
my-connector/
├── package.json
├── tsconfig.json
└── src/
    └── index.ts
```

### package.json

```json
{
  "name": "fixbot-connector-my-service",
  "main": "dist/index.js",
  "types": "dist/index.d.ts",
  "fixbot": {
    "type": "my-service",
    "displayName": "My Service",
    "description": "Pull errors from My Service",
    "configTemplate": {
      "apiKey": "${MY_SERVICE_API_KEY}",
      "project": ""
    }
  },
  "peerDependencies": {
    "@fixbot/core": "*"
  }
}
```

The `fixbot` field in package.json is required. It tells FixBot the connector's type identifier, display name, and provides a configuration template for the setup flow.

### Implementation

```typescript
import type {
  ErrorConnector,
  NormalizedIssue,
  ConnectorConfig,
  FixReport,
} from "@fixbot/core";

export class MyConnector implements ErrorConnector {
  readonly type = "my-service";
  readonly name = "My Service";

  async initialize(config: ConnectorConfig): Promise<void> {
    /* validate config, set up API client */
  }
  async testConnection(): Promise<{ ok: boolean; message: string }> {
    /* verify credentials work */
  }
  async poll(): Promise<NormalizedIssue[]> {
    /* fetch new/updated issues */
  }
  async getDetails(sourceId: string): Promise<NormalizedIssue> {
    /* fetch full issue details */
  }
  async acknowledge(sourceId: string, message?: string): Promise<void> {
    /* mark issue as in-progress in source */
  }
  async reportFix(sourceId: string, fix: FixReport): Promise<void> {
    /* report fix back to source (e.g., post a comment) */
  }
  async resolve(sourceId: string): Promise<void> {
    /* mark resolved in source */
  }
  async dispose(): Promise<void> {
    /* cleanup */
  }
}
```

The key contract: `poll()` and `getDetails()` must return `NormalizedIssue` objects. See `packages/core/src/types/index.ts` for the full schema.

### Publishing

```sh
npm publish
```

Users can then install your connector:

```sh
cd ~/.fixbot/connectors && npm install fixbot-connector-my-service
```

Or it will appear in FixBot's setup flow if added to the official registry.

### Naming conventions

- Official connectors: `@fixbot/connector-*`
- Community connectors: `fixbot-connector-*`

---

## Configuration Reference

See `examples/.fixbot/config.yml` for a fully commented example.

| Section                            | Key                                                      | Description                                                          |
| ---------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------- |
| `ai.provider`                      | `vscode-lm`, `anthropic`, `openai`, `ollama`             | AI backend (`vscode-lm` recommended — uses your existing VS Code AI) |
| `ai.apiKey`                        | `${ENV_VAR}`                                             | API key (only needed for direct API providers)                       |
| `connectors[].type`                | `sentry`, `jira`, `datadog`, `newrelic`, `github-issues` | Connector type (must match installed plugin)                         |
| `connectors[].filters.minSeverity` | `critical`, `high`, `medium`, `low`, `info`              | Filter threshold                                                     |
| `git.branchPattern`                | Pattern with `{source}`, `{issue_id}`, `{slug}`          | Branch naming                                                        |
| `git.autoPush`                     | `true`/`false`                                           | Auto-push branches                                                   |
| `context.projectContextPaths`      | Array of paths                                           | Files/directories with project conventions                           |

---

## Roadmap

- [x] Core engine and normalized issue schema
- [x] Sentry connector (with N+1/performance issue support)
- [x] Jira connector (uses Jira API v3)
- [x] New Relic connector (NerdGraph API)
- [x] VS Code extension with sidebar panel
- [x] VS Code LM integration (Copilot/Claude — no API key needed)
- [x] Resolve issues from VS Code
- [x] Live AI streaming output
- [x] No auto-commit (developer reviews before committing)
- [x] Smart context resolution (stack traces, transactions, SQL analysis)
- [x] `.env` file support for credentials
- [x] Modular connector plugin system (runtime loading, zero-bloat core)
- [x] Guided connector setup UX in the Issue Pane
- [ ] Datadog connector (full implementation)
- [ ] GitHub Issues connector (full implementation)
- [ ] PagerDuty connector
- [ ] Test runner integration (run tests against proposed fix)
- [ ] Auto-push and draft PR creation
- [ ] GitHub Actions workflow for fully autonomous mode
- [ ] JetBrains plugin
- [ ] Neovim plugin
- [ ] Feedback loop: capture diff between proposed and accepted fix

---

## Contributing

FixBot is open source under the MIT license. Contributions welcome — especially new connectors!

```sh
git clone https://github.com/fixbot-dev/fixbot
cd fixbot
npm install
npm run build
```

---

## License

MIT
