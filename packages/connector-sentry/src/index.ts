/**
 * @fixbot/connector-sentry
 *
 * Sentry connector for fixbot. Pulls error issues from Sentry's API
 * and normalizes them into fixbot's universal schema.
 *
 * Configuration options:
 *   authToken: Sentry auth token (or org-level token)
 *   organization: Sentry organization slug
 *   project: Sentry project slug
 *   baseUrl: (optional) Sentry API base URL for self-hosted instances
 */

import type {
  ErrorConnector,
  NormalizedIssue,
  ConnectorConfig,
  ConnectorFilters,
  FixReport,
  IssueSeverity,
  StackFrame,
  Breadcrumb,
} from "@fixbot/core";
import { resolveEnvVar } from "@fixbot/core";

interface SentryOptions {
  authToken: string;
  organization: string;
  project: string;
  baseUrl?: string;
}

export class SentryConnector implements ErrorConnector {
  readonly type = "sentry" as const;
  readonly name = "Sentry";

  private options!: SentryOptions;
  private filters?: ConnectorFilters;
  private baseUrl!: string;
  private lastPollTimestamp?: string;

  async initialize(config: ConnectorConfig): Promise<void> {
    this.options = resolveOptions(config.options as Record<string, unknown>);
    this.filters = config.filters;
    this.baseUrl = this.options.baseUrl ?? "https://sentry.io/api/0";
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      const res = await this.fetch(
        `/projects/${this.options.organization}/${this.options.project}/`,
      );
      if (res.ok) {
        const data: any = await res.json();
        return { ok: true, message: `Connected to project: ${data.name}` };
      }
      return { ok: false, message: `HTTP ${res.status}: ${await res.text()}` };
    } catch (err) {
      return { ok: false, message: `Connection failed: ${err}` };
    }
  }

  async poll(): Promise<NormalizedIssue[]> {
    const query = this.buildSearchQuery();
    const res = await this.fetch(
      `/projects/${this.options.organization}/${this.options.project}/issues/?query=${encodeURIComponent(query)}&sort=date&limit=25`,
    );

    if (!res.ok) {
      throw new Error(
        `Sentry poll failed (${res.status}): ${await res.text()}`,
      );
    }

    const issues = (await res.json()) as any[];
    const normalized = issues
      .map((issue) => this.normalizeIssue(issue))
      .filter((issue) => this.passesFilters(issue));

    if (normalized.length > 0) {
      this.lastPollTimestamp = new Date().toISOString();
    }

    return normalized;
  }

  async getDetails(sourceId: string): Promise<NormalizedIssue> {
    // Get the issue
    const issueRes = await this.fetch(`/issues/${sourceId}/`);
    if (!issueRes.ok) {
      throw new Error(`Failed to get issue ${sourceId}: ${issueRes.status}`);
    }
    const issue: any = await issueRes.json();

    // Get the latest event for full stack trace
    const eventRes = await this.fetch(`/issues/${sourceId}/events/latest/`);
    let event: any = null;
    if (eventRes.ok) {
      event = await eventRes.json();
    }

    return this.normalizeIssue(issue, event);
  }

  async acknowledge(sourceId: string, message?: string): Promise<void> {
    // Mark as "in progress" in Sentry
    await this.fetch(`/issues/${sourceId}/`, {
      method: "PUT",
      body: JSON.stringify({
        status: "inProgress",
        assignedTo: "",
      }),
    });

    // Optionally add a note
    if (message) {
      await this.fetch(`/issues/${sourceId}/comments/`, {
        method: "POST",
        body: JSON.stringify({ text: message }),
      });
    }
  }

  async reportFix(sourceId: string, fix: FixReport): Promise<void> {
    const comment = [
      `🤖 **FixBot** has proposed a fix for this issue.`,
      "",
      `**Branch:** \`${fix.branch}\``,
      fix.prUrl ? `**PR:** ${fix.prUrl}` : "",
      "",
      `**Summary:** ${fix.summary}`,
      "",
      `**Files changed:**`,
      ...fix.filesChanged.map((f) => `- \`${f}\``),
    ]
      .filter(Boolean)
      .join("\n");

    await this.fetch(`/issues/${sourceId}/comments/`, {
      method: "POST",
      body: JSON.stringify({ text: comment }),
    });
  }

  async resolve(sourceId: string): Promise<void> {
    await this.fetch(`/issues/${sourceId}/`, {
      method: "PUT",
      body: JSON.stringify({ status: "resolved" }),
    });
  }

  async dispose(): Promise<void> {
    // No persistent connections to clean up
  }

  // -----------------------------------------------------------------------
  // Private helpers
  // -----------------------------------------------------------------------

  private normalizeIssue(sentryIssue: any, event?: any): NormalizedIssue {
    const stackTrace = event ? this.extractStackTrace(event) : undefined;

    const breadcrumbs = event ? this.extractBreadcrumbs(event) : undefined;

    // Determine category based on issue type
    const issueType = sentryIssue.type ?? sentryIssue.metadata?.type ?? "";
    const isPerformance =
      /performance|n_plus_one|slow/i.test(issueType) ||
      /N\+1/i.test(sentryIssue.title);
    const category = isPerformance ? "performance" : "runtime-error";

    // Build a richer description for performance issues
    let description = sentryIssue.metadata?.value ?? sentryIssue.culprit ?? "";
    if (sentryIssue.culprit && description !== sentryIssue.culprit) {
      description = `${description}\n\ntransaction: ${sentryIssue.culprit}`;
    }

    return {
      id: `sentry-${sentryIssue.id}`,
      sourceId: sentryIssue.id,
      source: "sentry",
      sourceUrl: sentryIssue.permalink,
      severity: this.mapSeverity(sentryIssue.level),
      category,
      title: sentryIssue.title,
      description,
      error: {
        type: sentryIssue.metadata?.type ?? sentryIssue.type ?? "Error",
        message: sentryIssue.metadata?.value ?? sentryIssue.title,
        stackTrace,
      },
      breadcrumbs,
      environment: {
        service: sentryIssue.project?.slug,
        environment: sentryIssue.tags?.find((t: any) => t.key === "environment")
          ?.value,
        release: sentryIssue.tags?.find((t: any) => t.key === "release")?.value,
        runtime: sentryIssue.tags?.find((t: any) => t.key === "runtime")?.value,
        url: sentryIssue.tags?.find((t: any) => t.key === "url")?.value,
      },
      occurrences: parseInt(sentryIssue.count, 10) || undefined,
      affectedUsers: parseInt(sentryIssue.userCount, 10) || undefined,
      firstSeen: sentryIssue.firstSeen,
      lastSeen: sentryIssue.lastSeen,
      tags: Object.fromEntries(
        (sentryIssue.tags ?? []).map((t: any) => [t.key, t.value]),
      ),
      createdAt: sentryIssue.firstSeen,
      updatedAt: sentryIssue.lastSeen,
      status: "new",
    };
  }

  private extractStackTrace(
    event: any,
  ): { frames: StackFrame[]; raw?: string } | undefined {
    // Sentry stores exception data in event.entries
    const exceptionEntry = event.entries?.find(
      (e: any) => e.type === "exception",
    );

    if (!exceptionEntry?.data?.values?.length) return undefined;

    // Take the last exception (in chained exceptions, last is most relevant)
    const exception =
      exceptionEntry.data.values[exceptionEntry.data.values.length - 1];

    if (!exception.stacktrace?.frames?.length) return undefined;

    const frames: StackFrame[] = exception.stacktrace.frames
      .reverse() // Sentry stores frames bottom-up
      .map((frame: any) => ({
        file: frame.filename ?? frame.absPath ?? "<unknown>",
        line: frame.lineNo ?? undefined,
        column: frame.colNo ?? undefined,
        function: frame.function ?? undefined,
        context: frame.context
          ? {
              pre: frame.preContext ?? [],
              line: frame.contextLine ?? "",
              post: frame.postContext ?? [],
            }
          : undefined,
        inApp: frame.inApp ?? false,
      }));

    // Also build a raw string for the prompt
    const raw = frames
      .map((f) => {
        const loc = f.line ? `:${f.line}${f.column ? `:${f.column}` : ""}` : "";
        return `  at ${f.function ?? "<anonymous>"} (${f.file}${loc})`;
      })
      .join("\n");

    return { frames, raw };
  }

  private extractBreadcrumbs(event: any): Breadcrumb[] | undefined {
    const breadcrumbEntry = event.entries?.find(
      (e: any) => e.type === "breadcrumbs",
    );

    if (!breadcrumbEntry?.data?.values?.length) return undefined;

    return breadcrumbEntry.data.values.slice(-20).map((bc: any) => ({
      timestamp: bc.timestamp,
      category: bc.category ?? "default",
      message: bc.message ?? JSON.stringify(bc.data ?? {}),
      level: bc.level ?? "info",
      data: bc.data,
    }));
  }

  private mapSeverity(sentryLevel: string): IssueSeverity {
    switch (sentryLevel) {
      case "fatal":
        return "critical";
      case "error":
        return "high";
      case "warning":
        return "medium";
      case "info":
        return "low";
      default:
        return "medium";
    }
  }

  private buildSearchQuery(): string {
    let query = "is:unresolved";

    if (this.lastPollTimestamp) {
      query += ` lastSeen:>${this.lastPollTimestamp}`;
    }

    if (this.filters?.environments?.length) {
      query += ` environment:${this.filters.environments.join(",")}`;
    }

    return query;
  }

  private passesFilters(issue: NormalizedIssue): boolean {
    if (!this.filters) return true;

    // Severity filter
    if (this.filters.minSeverity) {
      const severityOrder: IssueSeverity[] = [
        "info",
        "low",
        "medium",
        "high",
        "critical",
      ];
      const minIndex = severityOrder.indexOf(this.filters.minSeverity);
      const issueIndex = severityOrder.indexOf(issue.severity);
      if (issueIndex < minIndex) return false;
    }

    // Occurrence filter
    if (this.filters.minOccurrences && issue.occurrences) {
      if (issue.occurrences < this.filters.minOccurrences) return false;
    }

    // Ignore patterns
    if (this.filters.ignorePatterns?.length) {
      for (const pattern of this.filters.ignorePatterns) {
        if (new RegExp(pattern).test(issue.title)) return false;
      }
    }

    return true;
  }

  private resolvedAuthToken?: string;

  private async fetch(path: string, options?: RequestInit): Promise<Response> {
    if (!this.resolvedAuthToken) {
      this.resolvedAuthToken = resolveEnvVar(this.options.authToken, false);
    }
    return fetch(`${this.baseUrl}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.resolvedAuthToken}`,
        "Content-Type": "application/json",
        ...(options?.headers ?? {}),
      },
    });
  }
}

function resolveOptions(raw: Record<string, unknown>): SentryOptions {
  return {
    authToken: String(raw.authToken ?? ""),
    organization: String(raw.organization ?? ""),
    project: String(raw.project ?? ""),
    baseUrl: raw.baseUrl ? String(raw.baseUrl) : undefined,
  };
}
