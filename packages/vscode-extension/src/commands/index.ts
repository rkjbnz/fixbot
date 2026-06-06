/**
 * Command Registration
 *
 * Registers all fixbot commands in the VS Code command palette.
 */

import * as vscode from "vscode";
import type { NormalizedIssue, FixBotConfig } from "@fixbot/core";
import { FixEngine } from "@fixbot/core";
import { ConnectorManager } from "../connectors/manager.js";
import { IssueTreeProvider } from "../sidebar/issue-tree.js";
import { VSCodeLMProvider } from "../providers/vscode-lm.js";

interface CommandContext {
  connectorManager: ConnectorManager;
  issueProvider: IssueTreeProvider;
  config: FixBotConfig;
  workspacePath: string;
  output: vscode.OutputChannel;
  aiStreamOutput: vscode.OutputChannel;
}

export function registerCommands(
  context: vscode.ExtensionContext,
  ctx: CommandContext,
) {
  // -----------------------------------------------------------------------
  // fixbot.applyFix — The main command. Attempts to fix an issue.
  // -----------------------------------------------------------------------
  context.subscriptions.push(
    vscode.commands.registerCommand("fixbot.applyFix", async (arg?: any) => {
      // Resolve the issue from whatever was passed:
      // - NormalizedIssue (from chat or direct call)
      // - IssueTreeItem (from tree view context menu button)
      let issue: NormalizedIssue | undefined;
      if (arg?.issue) {
        // TreeItem with stored issue
        issue = arg.issue;
      } else if (arg?.sourceId && arg?.source) {
        // Direct NormalizedIssue
        issue = arg;
      }

      // If no issue resolved, show picker
      if (!issue) {
        issue = await pickIssue(ctx.connectorManager);
        if (!issue) return;
      }

      // Use VS Code's built-in language models (Copilot, Claude, etc.)
      // No API key needed — uses whatever the developer already has installed
      const aiProvider = new VSCodeLMProvider(
        undefined,
        (msg: string) => ctx.output.appendLine(msg),
        ctx.aiStreamOutput,
      );

      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `FixBot: "${issue.title}"`,
          cancellable: true,
        },
        async (progress, token) => {
          const engine = new FixEngine({
            config: ctx.config,
            aiProvider,
            workspacePath: ctx.workspacePath,
            logger: (msg: string) => ctx.output.appendLine(msg),
            onProgress: (step: string) => progress.report({ message: step }),
          });

          progress.report({ message: "Fetching issue details..." });

          try {
            // Fetch full issue details (with stack trace) from the source
            const connector = ctx.connectorManager.getConnector(issue!.source);
            ctx.output.appendLine(
              `[fixbot] Attempting fix for: ${issue!.title}`,
            );
            ctx.output.appendLine(`[fixbot] Source ID: ${issue!.sourceId}`);

            if (connector) {
              try {
                ctx.output.appendLine(
                  `[fixbot] Fetching full details from ${issue!.source}...`,
                );
                const detailed = await connector.getDetails(issue!.sourceId);
                if (detailed) {
                  issue = detailed;
                  ctx.output.appendLine(
                    `[fixbot] Got details. Has stack trace: ${!!issue.error?.stackTrace}`,
                  );
                  if (issue.error?.stackTrace?.frames?.length) {
                    ctx.output.appendLine(
                      `[fixbot] Stack frames: ${issue.error.stackTrace.frames.length}`,
                    );
                    const appFrames = issue.error.stackTrace.frames.filter(
                      (f) => f.inApp,
                    );
                    ctx.output.appendLine(
                      `[fixbot] In-app frames: ${appFrames.length}`,
                    );
                    for (const frame of (appFrames.length > 0
                      ? appFrames
                      : issue.error.stackTrace.frames
                    ).slice(0, 5)) {
                      ctx.output.appendLine(
                        `[fixbot]   ${frame.file}:${frame.line} (${frame.function ?? "anonymous"})`,
                      );
                    }
                  } else {
                    ctx.output.appendLine(
                      `[fixbot] No stack frames in response`,
                    );
                  }
                } else {
                  ctx.output.appendLine(`[fixbot] getDetails returned null`);
                }
              } catch (err) {
                ctx.output.appendLine(
                  `[fixbot] Could not fetch full details: ${err}`,
                );
              }

              // Acknowledge in the source system
              await connector.acknowledge(
                issue!.sourceId,
                "FixBot is analyzing this issue and attempting a fix.",
              );
            } else {
              ctx.output.appendLine(
                `[fixbot] No connector found for source: ${issue!.source}`,
              );
            }

            ctx.output.appendLine(`[fixbot] Workspace: ${ctx.workspacePath}`);
            const result = await engine.attemptFix(issue!);

            if (result.success && result.branch && result.fix) {
              // Show success with actions
              const action = await vscode.window.showInformationMessage(
                `FixBot: Changes ready for review on branch \`${result.branch}\` ` +
                  `(${result.fix.confidence} confidence, ` +
                  `${result.fix.changes.length} file(s) changed)`,
                "View Changes",
                "Dismiss",
              );

              if (action === "View Changes") {
                // Open the source control view to review unstaged changes
                vscode.commands.executeCommand("workbench.view.scm");
              }

              // Report fix back to the source system
              if (connector) {
                await connector.reportFix(issue!.sourceId, {
                  branch: result.branch,
                  summary: result.fix.analysis,
                  filesChanged: result.fix.changes.map(
                    (c: { path: string }) => c.path,
                  ),
                });
              }
            } else {
              vscode.window.showWarningMessage(
                `FixBot: Could not generate a fix. ${result.error ?? result.fix?.analysis ?? ""}`,
              );
            }
          } catch (err) {
            vscode.window.showErrorMessage(`FixBot: Error — ${err}`);
          }
        },
      );
    }),
  );

  // -----------------------------------------------------------------------
  // fixbot.viewIssue — Show issue details in a webview panel
  // -----------------------------------------------------------------------
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "fixbot.viewIssue",
      async (issue: NormalizedIssue) => {
        const panel = vscode.window.createWebviewPanel(
          "fixbot.issueDetail",
          `FixBot: ${issue.title}`,
          vscode.ViewColumn.One,
          { enableScripts: false },
        );

        panel.webview.html = buildIssueDetailHtml(issue);
      },
    ),
  );

  // -----------------------------------------------------------------------
  // fixbot.refreshIssues — Manually refresh the issue list
  // -----------------------------------------------------------------------
  context.subscriptions.push(
    vscode.commands.registerCommand("fixbot.refreshIssues", async () => {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "FixBot: Refreshing issues...",
        },
        async () => {
          await ctx.connectorManager.pollAll();
          ctx.issueProvider.refresh();
        },
      );
    }),
  );

  // -----------------------------------------------------------------------
  // fixbot.dismissIssue — Mark an issue as dismissed
  // -----------------------------------------------------------------------
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "fixbot.dismissIssue",
      async (issue: NormalizedIssue) => {
        ctx.connectorManager.dismissIssue(issue.id);
        ctx.issueProvider.refresh();
        vscode.window.showInformationMessage(
          `FixBot: Dismissed "${issue.title}"`,
        );
      },
    ),
  );

  // -----------------------------------------------------------------------
  // fixbot.resolveIssue — Resolve an issue in the source system
  // -----------------------------------------------------------------------
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "fixbot.resolveIssue",
      async (arg?: any) => {
        let issue: NormalizedIssue | undefined;
        if (arg?.issue) {
          issue = arg.issue;
        } else if (arg?.sourceId && arg?.source) {
          issue = arg;
        }

        if (!issue) {
          issue = await pickIssue(ctx.connectorManager);
          if (!issue) return;
        }

        const confirm = await vscode.window.showInformationMessage(
          `Resolve "${issue.title}" in ${issue.source}?`,
          "Resolve",
          "Cancel",
        );
        if (confirm !== "Resolve") return;

        try {
          await ctx.connectorManager.resolveIssue(issue);
          ctx.issueProvider.refresh();
          ctx.output.appendLine(
            `[fixbot] Resolved: ${issue.title} (${issue.sourceId})`,
          );
          vscode.window.showInformationMessage(
            `FixBot: Resolved "${issue.title}"`,
          );
        } catch (err) {
          vscode.window.showErrorMessage(`FixBot: Failed to resolve — ${err}`);
        }
      },
    ),
  );

  // -----------------------------------------------------------------------
  // fixbot.initConfig — Create a starter .fixbot/config.yml
  // -----------------------------------------------------------------------
  context.subscriptions.push(
    vscode.commands.registerCommand("fixbot.initConfig", async () => {
      const wsFolder = vscode.workspace.workspaceFolders?.[0];
      if (!wsFolder) return;

      const dirUri = vscode.Uri.joinPath(wsFolder.uri, ".fixbot");
      const configUri = vscode.Uri.joinPath(dirUri, "config.yml");
      const contextUri = vscode.Uri.joinPath(dirUri, "CONTEXT.md");

      try {
        await vscode.workspace.fs.stat(configUri);
        vscode.window.showWarningMessage(
          "FixBot: .fixbot/config.yml already exists.",
        );
        const doc = await vscode.workspace.openTextDocument(configUri);
        await vscode.window.showTextDocument(doc);
        return;
      } catch {
        // File doesn't exist — create it
      }

      const starterConfig = `version: "1"

# AI configuration
# By default, FixBot uses whatever language model is already available
# in VS Code (GitHub Copilot, Claude extension, etc.) — no API key needed.
ai:
  provider: vscode-lm

  # To use a direct API instead, replace the above with:
  # provider: anthropic
  # model: claude-sonnet-4-20250514
  # apiKey: \${ANTHROPIC_API_KEY}

# Connectors — modular plugins that pull issues from external services.
# Install connectors via "FixBot: Setup Connectors" command, or manually:
#   cd ~/.fixbot/connectors && npm install @fixbot/connector-sentry
#
# Available: @fixbot/connector-sentry, @fixbot/connector-jira,
#   @fixbot/connector-newrelic, @fixbot/connector-datadog,
#   @fixbot/connector-github-issues
#
# Then configure them here:
connectors: []
  # - type: sentry
  #   name: "Production Errors"
  #   enabled: true
  #   options:
  #     authToken: \${SENTRY_AUTH_TOKEN}
  #     organization: my-org
  #     project: my-project
  #   filters:
  #     minSeverity: high

  # - type: github-issues
  #   name: "Bug Reports"
  #   enabled: true
  #   options:
  #     token: \${GITHUB_TOKEN}
  #     owner: my-org
  #     repo: my-repo
  #     labels:
  #       - bug

  # - type: jira
  #   name: "Jira Tickets"
  #   enabled: true
  #   options:
  #     baseUrl: https://my-org.atlassian.net
  #     email: \${JIRA_EMAIL}
  #     apiToken: \${JIRA_API_TOKEN}
  #     project: PROJ
  #     jql: "status = Open AND type = Bug"

git:
  branchPattern: "fixbot/{source}-{issue_id}"
  baseBranch: main
  autoPush: false
`;

      const starterContext = `# Project Context

Add your project's conventions, architecture, and patterns here.
FixBot reads this before generating fixes.

## Conventions

- (describe your error handling patterns)
- (describe your code style preferences)
- (describe your testing approach)

## Service Map

| Service | Path | Monitoring |
|---------|------|------------|
| (service) | (path) | (tool) |
`;

      await vscode.workspace.fs.createDirectory(dirUri);
      await vscode.workspace.fs.writeFile(
        configUri,
        Buffer.from(starterConfig, "utf-8"),
      );
      await vscode.workspace.fs.writeFile(
        contextUri,
        Buffer.from(starterContext, "utf-8"),
      );

      const doc = await vscode.workspace.openTextDocument(configUri);
      await vscode.window.showTextDocument(doc);
      vscode.window.showInformationMessage(
        "FixBot: Created .fixbot/config.yml and CONTEXT.md. Edit them to configure your setup.",
      );
    }),
  );
}

// -------------------------------------------------------------------------
// Helpers
// -------------------------------------------------------------------------

async function pickIssue(
  manager: ConnectorManager,
): Promise<NormalizedIssue | undefined> {
  const issues = manager.getAllIssues();
  if (issues.length === 0) {
    vscode.window.showInformationMessage(
      "FixBot: No issues available. Try refreshing.",
    );
    return undefined;
  }

  const picks = issues.map((issue) => ({
    label: `$(circle-filled) ${issue.title}`,
    description: `${issue.source} · ${issue.severity} · ${issue.sourceId}`,
    detail: issue.description?.slice(0, 120),
    issue,
  }));

  const selected = await vscode.window.showQuickPick(picks, {
    placeHolder: "Select an issue to fix",
    matchOnDescription: true,
    matchOnDetail: true,
  });

  return selected?.issue;
}

function buildIssueDetailHtml(issue: NormalizedIssue): string {
  return `<!DOCTYPE html>
<html>
<head>
  <style>
    body { font-family: var(--vscode-font-family); padding: 16px; color: var(--vscode-foreground); }
    h1 { font-size: 1.4em; margin-bottom: 8px; }
    .meta { color: var(--vscode-descriptionForeground); margin-bottom: 16px; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 0.85em; }
    .severity-critical { background: #d32f2f; color: white; }
    .severity-high { background: #f57c00; color: white; }
    .severity-medium { background: #fbc02d; color: black; }
    .severity-low { background: #1976d2; color: white; }
    pre { background: var(--vscode-textCodeBlock-background); padding: 12px; border-radius: 4px; overflow-x: auto; }
    .section { margin-top: 20px; }
    .section h2 { font-size: 1.1em; border-bottom: 1px solid var(--vscode-panel-border); padding-bottom: 4px; }
  </style>
</head>
<body>
  <h1>${escapeHtml(issue.title)}</h1>
  <div class="meta">
    <span class="badge severity-${issue.severity}">${issue.severity}</span>
    &nbsp;·&nbsp; ${issue.source} &nbsp;·&nbsp; ${issue.sourceId}
    ${issue.occurrences ? `&nbsp;·&nbsp; ${issue.occurrences} occurrences` : ""}
    ${issue.sourceUrl && issue.sourceUrl.startsWith("https://") ? `&nbsp;·&nbsp; <a href="${escapeHtml(issue.sourceUrl)}">Open in ${issue.source}</a>` : ""}
  </div>

  <div class="section">
    <h2>Description</h2>
    <p>${escapeHtml(issue.description || "No description provided.")}</p>
  </div>

  ${
    issue.error
      ? `
  <div class="section">
    <h2>Error</h2>
    <p><strong>${escapeHtml(issue.error.type)}</strong>: ${escapeHtml(issue.error.message)}</p>
    ${issue.error.stackTrace?.raw ? `<pre>${escapeHtml(issue.error.stackTrace.raw)}</pre>` : ""}
  </div>
  `
      : ""
  }

  ${
    issue.environment
      ? `
  <div class="section">
    <h2>Environment</h2>
    <table>
      ${issue.environment.service ? `<tr><td><strong>Service</strong></td><td>${escapeHtml(issue.environment.service)}</td></tr>` : ""}
      ${issue.environment.environment ? `<tr><td><strong>Environment</strong></td><td>${escapeHtml(issue.environment.environment)}</td></tr>` : ""}
      ${issue.environment.release ? `<tr><td><strong>Release</strong></td><td>${escapeHtml(issue.environment.release)}</td></tr>` : ""}
      ${issue.environment.runtime ? `<tr><td><strong>Runtime</strong></td><td>${escapeHtml(issue.environment.runtime)}</td></tr>` : ""}
    </table>
  </div>
  `
      : ""
  }
</body>
</html>`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
