/**
 * @fixbot/connector-github-issues
 *
 * GitHub Issues connector for fixbot. Pulls bug issues from a GitHub
 * repository and normalizes them into fixbot's universal schema.
 *
 * Configuration options:
 *   token: GitHub personal access token or fine-grained token
 *   owner: Repository owner (org or user)
 *   repo: Repository name
 *   labels: (optional) Only pull issues with these labels
 *
 * TODO: Implement full connector. This is a scaffold.
 */

import type {
  ErrorConnector,
  NormalizedIssue,
  ConnectorConfig,
  ConnectorFilters,
  FixReport,
} from "@fixbot/core";
import { resolveEnvVar } from "@fixbot/core";

interface GitHubOptions {
  token: string;
  owner: string;
  repo: string;
  labels?: string[];
}

export class GitHubIssuesConnector implements ErrorConnector {
  readonly type = "github-issues" as const;
  readonly name = "GitHub Issues";

  private options!: GitHubOptions;
  private filters?: ConnectorFilters;

  async initialize(config: ConnectorConfig): Promise<void> {
    const opts = config.options as Record<string, unknown>;
    this.options = {
      token: resolveEnvVar(String(opts.token ?? "")),
      owner: String(opts.owner ?? ""),
      repo: String(opts.repo ?? ""),
      labels: opts.labels as string[] | undefined,
    };
    this.filters = config.filters;
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      const res = await this.fetch(
        `/repos/${this.options.owner}/${this.options.repo}`,
      );
      if (res.ok) {
        const data: any = await res.json();
        return { ok: true, message: `Connected to ${data.full_name}` };
      }
      return { ok: false, message: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, message: `Connection failed: ${err}` };
    }
  }

  async poll(): Promise<NormalizedIssue[]> {
    const labels = this.options.labels?.join(",") ?? "bug";
    const res = await this.fetch(
      `/repos/${this.options.owner}/${this.options.repo}/issues?labels=${labels}&state=open&sort=created&direction=desc&per_page=25`,
    );

    if (!res.ok) {
      throw new Error(`GitHub poll failed (${res.status})`);
    }

    const issues = (await res.json()) as any[];

    return issues
      .filter((i: any) => !i.pull_request) // Filter out PRs
      .map((i: any) => this.normalizeIssue(i));
  }

  async getDetails(sourceId: string): Promise<NormalizedIssue> {
    const res = await this.fetch(
      `/repos/${this.options.owner}/${this.options.repo}/issues/${sourceId}`,
    );
    if (!res.ok) {
      throw new Error(`Failed to get issue #${sourceId}: ${res.status}`);
    }
    return this.normalizeIssue(await res.json());
  }

  async acknowledge(sourceId: string, message?: string): Promise<void> {
    if (message) {
      await this.fetch(
        `/repos/${this.options.owner}/${this.options.repo}/issues/${sourceId}/comments`,
        {
          method: "POST",
          body: JSON.stringify({ body: `🤖 **FixBot:** ${message}` }),
        },
      );
    }
  }

  async reportFix(sourceId: string, fix: FixReport): Promise<void> {
    const body = [
      "🤖 **FixBot** has proposed a fix for this issue.",
      "",
      `**Branch:** \`${fix.branch}\``,
      fix.prUrl ? `**PR:** ${fix.prUrl}` : "",
      "",
      `**Summary:** ${fix.summary}`,
      "",
      "**Files changed:**",
      ...fix.filesChanged.map((f) => `- \`${f}\``),
    ]
      .filter(Boolean)
      .join("\n");

    await this.fetch(
      `/repos/${this.options.owner}/${this.options.repo}/issues/${sourceId}/comments`,
      {
        method: "POST",
        body: JSON.stringify({ body }),
      },
    );
  }

  async resolve(sourceId: string): Promise<void> {
    await this.fetch(`/issues/${sourceId}`, {
      method: "PATCH",
      body: JSON.stringify({ state: "closed", state_reason: "completed" }),
    });
  }

  async dispose(): Promise<void> {}

  private normalizeIssue(ghIssue: any): NormalizedIssue {
    return {
      id: `github-${ghIssue.number}`,
      sourceId: String(ghIssue.number),
      source: "github-issues",
      sourceUrl: ghIssue.html_url,
      severity: this.inferSeverity(ghIssue),
      category: "user-reported",
      title: ghIssue.title,
      description: ghIssue.body ?? "",
      tags: Object.fromEntries(
        (ghIssue.labels ?? []).map((l: any) => [`label_${l.name}`, l.name]),
      ),
      createdAt: ghIssue.created_at,
      updatedAt: ghIssue.updated_at,
      status: "new",
    };
  }

  private inferSeverity(
    ghIssue: any,
  ): "critical" | "high" | "medium" | "low" | "info" {
    const labels = (ghIssue.labels ?? []).map((l: any) => l.name.toLowerCase());
    if (
      labels.some((l: string) => l.includes("critical") || l.includes("urgent"))
    )
      return "critical";
    if (
      labels.some((l: string) => l.includes("high") || l.includes("important"))
    )
      return "high";
    if (labels.some((l: string) => l.includes("low"))) return "low";
    return "medium";
  }

  private async fetch(path: string, options?: RequestInit): Promise<Response> {
    return fetch(`https://api.github.com${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.options.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(options?.headers ?? {}),
      },
    });
  }
}
