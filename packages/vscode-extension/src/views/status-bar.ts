import * as vscode from 'vscode';

export class StatusBarManager implements vscode.Disposable {
  private item: vscode.StatusBarItem;

  constructor() {
    this.item = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Left,
      100
    );
    this.item.command = 'fixbot.refreshIssues';
    this.item.text = '$(tools) FixBot';
    this.item.tooltip = 'FixBot — Click to refresh issues';
  }

  show(): void {
    this.item.show();
  }

  update(issueCount: number): void {
    if (issueCount > 0) {
      this.item.text = `$(tools) FixBot (${issueCount})`;
      this.item.tooltip = `FixBot — ${issueCount} new issue(s)`;
      this.item.backgroundColor = new vscode.ThemeColor(
        'statusBarItem.warningBackground'
      );
    } else {
      this.item.text = '$(tools) FixBot';
      this.item.tooltip = 'FixBot — No new issues';
      this.item.backgroundColor = undefined;
    }
  }

  dispose(): void {
    this.item.dispose();
  }
}
