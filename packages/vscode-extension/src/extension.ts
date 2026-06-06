/**
 * FixBot VS Code Extension
 *
 * The developer-facing UI layer for fixbot. Provides:
 * - Sidebar panel showing incoming issues from connected services
 * - Command palette commands (fixbot.apply, fixbot.dismiss, etc.)
 * - Notifications for new issues
 * - Inline diff viewer for proposed fixes
 * - Status bar showing fixbot state
 */

import * as vscode from "vscode";
import { join, dirname } from "node:path";
import { DEFAULT_CONFIG } from "@fixbot/core";
import type { FixBotConfig } from "@fixbot/core";
import { IssueTreeProvider } from "./sidebar/issue-tree.js";
import { registerCommands } from "./commands/index.js";
import { setupConnectors } from "./commands/setup-connectors.js";
import { registerChatParticipant } from "./chat/participant.js";
import { ConnectorManager } from "./connectors/manager.js";
import { StatusBarManager } from "./views/status-bar.js";
import { loadConfig } from "./config.js";

let connectorManager: ConnectorManager;
let statusBar: StatusBarManager;
let output: vscode.OutputChannel;
let aiStreamOutput: vscode.OutputChannel;

function updateNoConnectorsContext(manager: ConnectorManager): void {
  const hasConnectors = manager.getActiveConnectorCount() > 0;
  vscode.commands.executeCommand(
    "setContext",
    "fixbot.noConnectors",
    !hasConnectors,
  );
}

export async function activate(context: vscode.ExtensionContext) {
  output = vscode.window.createOutputChannel("FixBot");
  aiStreamOutput = vscode.window.createOutputChannel("FixBot AI");
  output.appendLine("[fixbot] Activating extension...");

  try {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    const workspacePath = workspaceFolder?.uri.fsPath ?? "";

    // -----------------------------------------------------------------------
    // Phase 1: Register chat participant and core UI immediately.
    // These must succeed even if config loading or connectors fail.
    // -----------------------------------------------------------------------

    // Start with defaults — will be replaced if config loads successfully
    let effectiveConfig: FixBotConfig = DEFAULT_CONFIG;

    // ConnectorManager works fine with an empty connector list
    connectorManager = new ConnectorManager(effectiveConfig);

    // In development mode, tell the plugin loader where to find workspace-linked
    // connector packages so you don't need to npm-install them globally.
    if (context.extensionMode === vscode.ExtensionMode.Development) {
      const extensionDir = context.extensionUri.fsPath;
      const monorepoNodeModules = join(dirname(extensionDir), "..", "node_modules");
      connectorManager.getPluginLoader().setDevModulePaths([monorepoNodeModules]);
      output.appendLine(`[fixbot] Dev mode: resolving connectors from ${monorepoNodeModules}`);
    }

    // Sidebar tree view
    const issueProvider = new IssueTreeProvider(connectorManager);
    const treeView = vscode.window.createTreeView("fixbot.issuePanel", {
      treeDataProvider: issueProvider,
      showCollapseAll: true,
    });

    // Status bar
    statusBar = new StatusBarManager();
    statusBar.show();

    // Register commands
    const commandCtx = {
      connectorManager,
      issueProvider,
      config: effectiveConfig,
      workspacePath,
      output,
      aiStreamOutput,
    };
    registerCommands(context, commandCtx);

    // Register @fixbot chat participant — this is the key registration
    // that must happen before any async work that could throw
    output.appendLine("[fixbot] Registering chat participant...");
    registerChatParticipant(
      context,
      connectorManager,
      effectiveConfig,
      workspacePath,
    );
    output.appendLine("[fixbot] Chat participant registered");

    context.subscriptions.push(treeView, statusBar);

    // Register the setup connectors command
    context.subscriptions.push(
      vscode.commands.registerCommand("fixbot.setupConnectors", () =>
        setupConnectors({
          pluginLoader: connectorManager.getPluginLoader(),
          output,
          onComplete: async () => {
            // Reload config and reinitialize connectors
            const wsPath = workspaceFolder?.uri.fsPath ?? "";
            const newConfig = wsPath ? await loadConfig(wsPath) : null;
            if (newConfig) {
              effectiveConfig = newConfig;
              connectorManager = new ConnectorManager(effectiveConfig);
              connectorManager.setLogger((msg) => output.appendLine(msg));
              if (context.extensionMode === vscode.ExtensionMode.Development) {
                const extensionDir = context.extensionUri.fsPath;
                const monorepoNodeModules = join(dirname(extensionDir), "..", "node_modules");
                connectorManager.getPluginLoader().setDevModulePaths([monorepoNodeModules]);
              }
              issueProvider.setConnectorManager(connectorManager);
              commandCtx.connectorManager = connectorManager;
              commandCtx.config = effectiveConfig;
              await connectorManager.initialize();
              await connectorManager.pollAll();
              issueProvider.refresh();
              updateNoConnectorsContext(connectorManager);
            }
          },
        }),
      ),
      vscode.commands.registerCommand("fixbot.manageConnectors", () =>
        setupConnectors({
          pluginLoader: connectorManager.getPluginLoader(),
          output,
          onComplete: async () => {},
        }),
      ),
    );

    // -----------------------------------------------------------------------
    // Phase 2: Load config and initialize connectors (may fail gracefully).
    // -----------------------------------------------------------------------

    let config: FixBotConfig | null = null;

    try {
      if (workspaceFolder) {
        config = await loadConfig(workspaceFolder.uri.fsPath);
      }

      if (config) {
        output.appendLine(
          `[fixbot] Config loaded. ${config.connectors.length} connector(s) configured.`,
        );
        effectiveConfig = config;

        // Re-create connector manager with the real config
        connectorManager = new ConnectorManager(effectiveConfig);
        connectorManager.setLogger((msg) => output.appendLine(msg));

        if (context.extensionMode === vscode.ExtensionMode.Development) {
          const extensionDir = context.extensionUri.fsPath;
          const monorepoNodeModules = join(dirname(extensionDir), "..", "node_modules");
          connectorManager.getPluginLoader().setDevModulePaths([monorepoNodeModules]);
        }

        // Update the tree provider's reference to the new manager
        issueProvider.setConnectorManager(connectorManager);

        // Update command context references
        commandCtx.connectorManager = connectorManager;
        commandCtx.config = effectiveConfig;

        if (config.connectors.length > 0) {
          output.appendLine(`[fixbot] Initializing connectors...`);
          for (const c of config.connectors) {
            output.appendLine(
              `[fixbot]   - ${c.type} "${c.name}" (enabled: ${c.enabled})`,
            );
          }

          // Diagnostic: check if env var loaded
          const sentryToken = process.env["SENTRY_AUTH_TOKEN"];
          output.appendLine(
            `[fixbot] SENTRY_AUTH_TOKEN: ${sentryToken ? `set (${sentryToken.length} chars, starts "${sentryToken.slice(0, 6)}...")` : "NOT SET"}`,
          );

          await connectorManager.initialize();

          // Log active connector count
          const activeCount = connectorManager.getActiveConnectorCount();
          output.appendLine(
            `[fixbot] Active connectors after init: ${activeCount}`,
          );
          updateNoConnectorsContext(connectorManager);

          if (activeCount === 0) {
            output.appendLine(
              `[fixbot] WARNING: No connectors passed testConnection. Check auth tokens and config.`,
            );
          }

          output.appendLine(`[fixbot] Polling for issues...`);

          // Do an initial poll to populate the issue list immediately
          const initialIssues = await connectorManager.pollAll();
          output.appendLine(
            `[fixbot] Initial poll found ${initialIssues.length} issue(s).`,
          );
        }

        // Refresh the tree now that connectors may have loaded issues
        const allIssues = connectorManager.getAllIssues();
        output.appendLine(
          `[fixbot] Total issues in manager: ${allIssues.length}`,
        );
        issueProvider.refresh();
      } else {
        output.appendLine(`[fixbot] No config found in workspace.`);
        updateNoConnectorsContext(connectorManager);
      }
    } catch (err) {
      output.appendLine(`[fixbot] Config/connector error: ${err}`);
      console.error("[fixbot] Config/connector init error:", err);
      vscode.window.showWarningMessage(
        `FixBot: Config loaded but connector initialization failed: ${err}`,
      );
    }

    // -----------------------------------------------------------------------
    // Phase 3: Start polling if connectors are configured.
    // -----------------------------------------------------------------------

    if (config && config.connectors.length > 0) {
      const pollSeconds = vscode.workspace
        .getConfiguration("fixbot")
        .get<number>("pollInterval", 60);

      const pollInterval = setInterval(async () => {
        try {
          const newIssues = await connectorManager.pollAll();
          if (newIssues.length > 0) {
            issueProvider.refresh();
            statusBar.update(newIssues.length);

            const urgent = newIssues.filter(
              (i) => i.severity === "critical" || i.severity === "high",
            );
            if (
              urgent.length > 0 &&
              effectiveConfig.notifications?.desktopNotifications
            ) {
              const issue = urgent[0];
              const action = await vscode.window.showWarningMessage(
                `FixBot: ${urgent.length} new issue(s) — ${issue.title}`,
                "View",
                "Attempt Fix",
                "Dismiss",
              );
              if (action === "View") {
                vscode.commands.executeCommand("fixbot.viewIssue", issue);
              } else if (action === "Attempt Fix") {
                vscode.commands.executeCommand("fixbot.applyFix", issue);
              }
            }
          }
        } catch (err) {
          console.error("[fixbot] Poll error:", err);
        }
      }, pollSeconds * 1000);

      context.subscriptions.push({
        dispose: () => clearInterval(pollInterval),
      });
    }

    output.appendLine("[fixbot] Extension activated");

    if (!config) {
      const action = await vscode.window.showInformationMessage(
        "FixBot: Active. No .fixbot/config.yml found — use @fixbot in chat, or create a config to connect error sources.",
        "Create Config",
        "Dismiss",
      );
      if (action === "Create Config") {
        vscode.commands.executeCommand("fixbot.initConfig");
      }
    } else {
      const activeConnectors = config.connectors.filter(
        (c: { enabled: boolean }) => c.enabled,
      ).length;
      vscode.window.showInformationMessage(
        `FixBot: Active with ${activeConnectors} connector(s)`,
      );
    }
  } catch (err) {
    // Top-level catch — ensure we see the error
    const msg = `[fixbot] FATAL activation error: ${err}`;
    console.error(msg);
    output?.appendLine(msg);
    if (err instanceof Error && err.stack) {
      output?.appendLine(err.stack);
    }
    vscode.window.showErrorMessage(`FixBot failed to activate: ${err}`);
  }
}

export function deactivate() {
  connectorManager?.dispose();
  output?.appendLine("[fixbot] Extension deactivated");
}
