/**
 * @fixbot/connector-jira
 *
 * Jira connector for fixbot. Pulls bug tickets from Jira and
 * normalizes them into fixbot's universal schema.
 *
 * Configuration options:
 *   baseUrl: Jira instance URL (e.g., https://mycompany.atlassian.net)
 *   email: Email for basic auth
 *   apiToken: Jira API token
 *   jql: JQL filter for which issues to pull
 */

import type {
  ErrorConnector,
  NormalizedIssue,
  ConnectorConfig,
  ConnectorFilters,
  FixReport,
  IssueSeverity,
} from "@fixbot/core";
import { resolveEnvVar } from "@fixbot/core";

interface JiraOptions {
  baseUrl: string;
  email: string;
  apiToken: string;
  jql: string;
}

export class JiraConnector implements ErrorConnector {
  readonly type = "jira" as const;
  readonly name = "Jira";

  private options!: JiraOptions;
  private filters?: ConnectorFilters;

  async initialize(config: ConnectorConfig): Promise<void> {
    this.options = resolveOptions(config.options as Record<string, unknown>);
    this.filters = config.filters;
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      const res = await this.fetch("/rest/api/3/myself");
      if (res.ok) {
        const data: any = await res.json();
        return { ok: true, message: `Connected as: ${data.displayName}` };
      }
      return { ok: false, message: `HTTP ${res.status}: ${await res.text()}` };
    } catch (err) {
      return { ok: false, message: `Connection failed: ${err}` };
    }
  }

  async poll(): Promise<NormalizedIssue[]> {
    const jql = encodeURIComponent(this.options.jql);
    const fields =
      "summary,description,priority,status,labels,created,updated,comment,attachment,reporter,assignee";

    const res = await this.fetch(
      `/rest/api/3/search/jql?jql=${jql}&fields=${fields}&maxResults=25`,
    );

    if (!res.ok) {
      throw new Error(
        `Jira search failed (${res.status}): ${await res.text()}`,
      );
    }

    const data: any = await res.json();
    return (data.issues ?? [])
      .map((issue: any) => this.normalizeIssue(issue))
      .filter((issue: NormalizedIssue) => this.passesFilters(issue));
  }

  async getDetails(sourceId: string): Promise<NormalizedIssue> {
    const res = await this.fetch(
      `/rest/api/3/issue/${sourceId}?expand=renderedFields`,
    );

    if (!res.ok) {
      throw new Error(`Failed to get issue ${sourceId}: ${res.status}`);
    }

    const issue: any = await res.json();
    return this.normalizeIssue(issue);
  }

  async acknowledge(sourceId: string, message?: string): Promise<void> {
    if (message) {
      await this.fetch(`/rest/api/3/issue/${sourceId}/comment`, {
        method: "POST",
        body: JSON.stringify({
          body: {
            type: "doc",
            version: 1,
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: `🤖 FixBot: ${message}` }],
              },
            ],
          },
        }),
      });
    }
  }

  async reportFix(sourceId: string, fix: FixReport): Promise<void> {
    const commentLines = [
      "🤖 *FixBot* has proposed a fix for this issue.",
      "",
      `*Branch:* \`${fix.branch}\``,
      fix.prUrl ? `*PR:* ${fix.prUrl}` : "",
      "",
      `*Summary:* ${fix.summary}`,
      "",
      "*Files changed:*",
      ...fix.filesChanged.map((f) => `• \`${f}\``),
    ].filter(Boolean);

    await this.fetch(`/rest/api/3/issue/${sourceId}/comment`, {
      method: "POST",
      body: JSON.stringify({
        body: {
          type: "doc",
          version: 1,
          content: commentLines.map((line) => ({
            type: "paragraph",
            content: [{ type: "text", text: line }],
          })),
        },
      }),
    });
  }

  async resolve(sourceId: string): Promise<void> {
    // Get available transitions for the issue
    const res = await this.fetch(`/rest/api/3/issue/${sourceId}/transitions`);
    if (!res.ok) return;

    const data: any = await res.json();
    const transitions: any[] = data.transitions ?? [];

    // Find a "Done" or "Resolved" transition
    const doneTransition = transitions.find((t: any) =>
      /done|resolved|closed|complete/i.test(t.name),
    );

    if (doneTransition) {
      await this.fetch(`/rest/api/3/issue/${sourceId}/transitions`, {
        method: "POST",
        body: JSON.stringify({ transition: { id: doneTransition.id } }),
      });
    }
  }

  async dispose(): Promise<void> {}

  // -----------------------------------------------------------------------
  // Private helpers
  // -----------------------------------------------------------------------

  private normalizeIssue(jiraIssue: any): NormalizedIssue {
    const fields = jiraIssue.fields ?? {};

    // Extract description as plain text
    const description = this.extractPlainText(fields.description);

    // Try to extract any stack traces from the description
    const stackTrace = this.extractStackTraceFromText(description);

    return {
      id: `jira-${jiraIssue.key}`,
      sourceId: jiraIssue.key,
      source: "jira",
      sourceUrl: `${this.options.baseUrl}/browse/${jiraIssue.key}`,
      severity: this.mapPriority(fields.priority?.name),
      category: "user-reported",
      title: fields.summary ?? jiraIssue.key,
      description,
      error: stackTrace
        ? {
            type: "UserReported",
            message: fields.summary ?? "",
            stackTrace,
          }
        : undefined,
      environment: {
        // Jira doesn't have structured env data; extract from labels/fields
        tags: Object.fromEntries(
          (fields.labels ?? []).map((l: string) => ["label", l]),
        ),
      },
      tags: Object.fromEntries(
        (fields.labels ?? []).map((l: string, i: number) => [`label_${i}`, l]),
      ),
      createdAt: fields.created,
      updatedAt: fields.updated,
      status: "new",
    };
  }

  /**
   * Extract plain text from Jira's ADF (Atlassian Document Format).
   */
  private extractPlainText(adf: any): string {
    if (!adf) return "";
    if (typeof adf === "string") return adf;

    const extract = (node: any): string => {
      if (node.type === "text") return node.text ?? "";
      if (node.type === "hardBreak") return "\n";
      if (node.content) {
        return node.content.map(extract).join("");
      }
      return "";
    };

    const text = extract(adf);
    return text.trim();
  }

  /**
   * Try to find a stack trace embedded in the ticket description.
   * Users often paste stack traces into bug reports.
   */
  private extractStackTraceFromText(
    text: string,
  ): { frames: any[]; raw: string } | undefined {
    // Look for common stack trace patterns
    const stackPatterns = [
      /(?:Traceback.*?\n(?:\s+.*\n)+)/g, // Python
      /(?:(?:at\s+\S+\s*\(.*?:\d+:\d+\)\n?)+)/g, // JS/Node
      /(?:(?:\s+at\s+\S+\..*?\(.*?\.java:\d+\)\n?)+)/g, // Java
    ];

    for (const pattern of stackPatterns) {
      const match = text.match(pattern);
      if (match) {
        return {
          frames: [], // Could be parsed further
          raw: match[0].trim(),
        };
      }
    }

    return undefined;
  }

  private mapPriority(priority?: string): IssueSeverity {
    switch (priority?.toLowerCase()) {
      case "highest":
      case "blocker":
        return "critical";
      case "high":
        return "high";
      case "medium":
        return "medium";
      case "low":
        return "low";
      case "lowest":
        return "info";
      default:
        return "medium";
    }
  }

  private passesFilters(issue: NormalizedIssue): boolean {
    if (!this.filters) return true;

    if (this.filters.minSeverity) {
      const order: IssueSeverity[] = [
        "info",
        "low",
        "medium",
        "high",
        "critical",
      ];
      if (
        order.indexOf(issue.severity) < order.indexOf(this.filters.minSeverity)
      ) {
        return false;
      }
    }

    if (this.filters.ignorePatterns?.length) {
      for (const pattern of this.filters.ignorePatterns) {
        if (new RegExp(pattern).test(issue.title)) return false;
      }
    }

    return true;
  }

  private async fetch(path: string, options?: RequestInit): Promise<Response> {
    const auth = Buffer.from(
      `${resolveEnvVar(this.options.email, false)}:${resolveEnvVar(this.options.apiToken, false)}`,
    ).toString("base64");

    return fetch(`${this.options.baseUrl}${path}`, {
      ...options,
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(options?.headers ?? {}),
      },
    });
  }
}

function resolveOptions(raw: Record<string, unknown>): JiraOptions {
  return {
    baseUrl: String(raw.baseUrl ?? "").replace(/\/$/, ""),
    email: String(raw.email ?? ""),
    apiToken: String(raw.apiToken ?? ""),
    jql: String(raw.jql ?? 'type = Bug AND status = "To Do"'),
  };
}
