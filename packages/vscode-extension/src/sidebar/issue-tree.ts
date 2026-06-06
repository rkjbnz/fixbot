/**
 * Issue Tree Provider
 *
 * Populates the fixbot sidebar panel with issues grouped by source
 * and sorted by severity.
 */

import * as vscode from "vscode";
import type { NormalizedIssue, IssueSeverity } from "@fixbot/core";
import { ConnectorManager } from "../connectors/manager.js";

const SEVERITY_ICONS: Record<IssueSeverity, string> = {
  critical: "🔴",
  high: "🟠",
  medium: "🟡",
  low: "🔵",
  info: "⚪",
};

const SEVERITY_ORDER: Record<IssueSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

export class IssueTreeProvider implements vscode.TreeDataProvider<IssueTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<
    IssueTreeItem | undefined | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private issues: NormalizedIssue[] = [];

  constructor(private connectorManager: ConnectorManager) {}

  /** Update the connector manager reference (e.g. after config reload). */
  setConnectorManager(manager: ConnectorManager): void {
    this.connectorManager = manager;
  }

  refresh(): void {
    this.issues = this.connectorManager.getAllIssues();
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: IssueTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: IssueTreeItem): IssueTreeItem[] {
    if (!element) {
      // Root level: group by source
      const sources = [...new Set(this.issues.map((i) => i.source))];
      return sources.map(
        (source) =>
          new IssueTreeItem(
            source,
            `${source} (${this.issues.filter((i) => i.source === source).length})`,
            vscode.TreeItemCollapsibleState.Expanded,
            "source",
          ),
      );
    }

    if (element.contextType === "source") {
      // Source level: show issues sorted by severity
      return this.issues
        .filter((i) => i.source === element.sourceKey)
        .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
        .map((issue) => {
          const item = new IssueTreeItem(
            issue.sourceId,
            `${SEVERITY_ICONS[issue.severity]} ${issue.title}`,
            vscode.TreeItemCollapsibleState.None,
            "issue",
          );

          item.tooltip = [
            `${issue.title}`,
            `Source: ${issue.source} (${issue.sourceId})`,
            `Severity: ${issue.severity}`,
            issue.occurrences ? `Occurrences: ${issue.occurrences}` : "",
            issue.affectedUsers ? `Users affected: ${issue.affectedUsers}` : "",
            issue.description?.slice(0, 200),
          ]
            .filter(Boolean)
            .join("\n");

          item.command = {
            command: "fixbot.viewIssue",
            title: "View Issue",
            arguments: [issue],
          };

          // Store the issue for command handlers
          item.issue = issue;

          // Context menu actions
          item.contextValue = "fixbot-issue";

          return item;
        });
    }

    return [];
  }
}

class IssueTreeItem extends vscode.TreeItem {
  public issue?: NormalizedIssue;

  constructor(
    public readonly sourceKey: string,
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
    public readonly contextType: "source" | "issue",
  ) {
    super(label, collapsibleState);
  }
}
