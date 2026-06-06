import * as vscode from "vscode";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { PluginLoader } from "../connectors/plugin-loader.js";
import {
  KNOWN_CONNECTORS,
  type ConnectorInfo,
} from "../connectors/registry.js";

interface SetupContext {
  pluginLoader: PluginLoader;
  output: vscode.OutputChannel;
  onComplete: () => Promise<void>;
}

export async function setupConnectors(ctx: SetupContext): Promise<void> {
  const uninstalled = ctx.pluginLoader.getUninstalledConnectors();
  const installed = ctx.pluginLoader.getInstalled();

  const items: (vscode.QuickPickItem & { connector?: ConnectorInfo })[] =
    uninstalled.map((c) => ({
      label: c.displayName,
      description: c.packageName,
      detail: c.description,
      picked: false,
      connector: c,
    }));

  if (installed.length > 0) {
    items.unshift({
      label: "Installed",
      kind: vscode.QuickPickItemKind.Separator,
    } as any);
    for (const inst of installed) {
      items.unshift({
        label: `$(check) ${inst.info?.displayName ?? inst.packageName}`,
        description: `v${inst.version}`,
        detail: "Already installed",
      });
    }
    items.push({
      label: "Available",
      kind: vscode.QuickPickItemKind.Separator,
    } as any);
  }

  if (uninstalled.length === 0) {
    vscode.window.showInformationMessage(
      "FixBot: All known connectors are already installed.",
    );
    return;
  }

  const selected = await vscode.window.showQuickPick(items, {
    title: "FixBot: Setup Connectors",
    placeHolder: "Select connectors to install",
    canPickMany: true,
    matchOnDescription: true,
    matchOnDetail: true,
  });

  if (!selected || selected.length === 0) return;

  const toInstall = selected
    .filter((s) => s.connector)
    .map((s) => s.connector!);

  if (toInstall.length === 0) return;

  const packageNames = toInstall.map((c) => c.packageName);

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `FixBot: Installing ${toInstall.map((c) => c.displayName).join(", ")}...`,
      cancellable: false,
    },
    async (progress) => {
      progress.report({ message: "Running npm install..." });

      const result = await ctx.pluginLoader.install(packageNames);
      if (!result.ok) {
        vscode.window.showErrorMessage(
          `FixBot: Failed to install connectors — ${result.error}`,
        );
        return;
      }

      progress.report({ message: "Updating config..." });

      const scaffolded = await scaffoldConfig(toInstall);
      if (scaffolded) {
        const doc = await vscode.workspace.openTextDocument(scaffolded);
        await vscode.window.showTextDocument(doc);
      }

      await ctx.onComplete();

      vscode.window.showInformationMessage(
        `FixBot: Installed ${toInstall.map((c) => c.displayName).join(", ")}. ` +
          `Update your .fixbot/config.yml with credentials to activate.`,
      );
    },
  );
}

async function scaffoldConfig(
  connectors: ConnectorInfo[],
): Promise<vscode.Uri | null> {
  const wsFolder = vscode.workspace.workspaceFolders?.[0];
  if (!wsFolder) return null;

  const configDir = join(wsFolder.uri.fsPath, ".fixbot");
  const configPath = join(configDir, "config.yml");

  if (!existsSync(configDir)) {
    mkdirSync(configDir, { recursive: true });
  }

  let existingContent = "";
  if (existsSync(configPath)) {
    existingContent = readFileSync(configPath, "utf-8");
  }

  const newEntries = connectors
    .filter((c) => !existingContent.includes(`type: ${c.type}`))
    .map((c) => buildConnectorYaml(c));

  if (newEntries.length === 0) return vscode.Uri.file(configPath);

  if (existingContent) {
    const insertPoint = existingContent.includes("connectors:")
      ? appendAfterConnectors(existingContent, newEntries.join("\n"))
      : existingContent + "\nconnectors:\n" + newEntries.join("\n");
    writeFileSync(configPath, insertPoint, "utf-8");
  } else {
    const content = `version: "1"\n\nai:\n  provider: vscode-lm\n\nconnectors:\n${newEntries.join("\n")}\n\ngit:\n  branchPattern: "fixbot/{source}-{issue_id}"\n  baseBranch: main\n  autoPush: false\n`;
    writeFileSync(configPath, content, "utf-8");
  }

  return vscode.Uri.file(configPath);
}

function buildConnectorYaml(c: ConnectorInfo): string {
  const opts = c.configTemplate.options;
  const optLines = Object.entries(opts)
    .map(([key, val]) => {
      if (Array.isArray(val)) {
        return `      ${key}:\n${val.map((v) => `        - ${v}`).join("\n")}`;
      }
      return `      ${key}: ${typeof val === "string" ? val : JSON.stringify(val)}`;
    })
    .join("\n");

  let yaml = `  - type: ${c.type}\n    name: "${c.displayName}"\n    enabled: true\n    options:\n${optLines}`;

  if (c.configTemplate.filters) {
    const filterLines = Object.entries(c.configTemplate.filters)
      .map(([key, val]) => {
        if (Array.isArray(val)) {
          return `      ${key}:\n${val.map((v) => `        - ${v}`).join("\n")}`;
        }
        return `      ${key}: ${typeof val === "string" ? val : JSON.stringify(val)}`;
      })
      .join("\n");
    yaml += `\n    filters:\n${filterLines}`;
  }

  return yaml + "\n";
}

function appendAfterConnectors(content: string, newYaml: string): string {
  const lines = content.split("\n");
  let insertIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trimStart().startsWith("connectors:")) {
      // Find the end of the connectors block
      let j = i + 1;
      while (j < lines.length) {
        const line = lines[j];
        if (
          line.trim() === "" ||
          line.startsWith("  ") ||
          line.startsWith("\t")
        ) {
          j++;
        } else {
          break;
        }
      }
      insertIdx = j;
      break;
    }
  }

  if (insertIdx === -1) {
    return content + "\nconnectors:\n" + newYaml;
  }

  lines.splice(insertIdx, 0, newYaml);
  return lines.join("\n");
}
