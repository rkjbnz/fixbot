/**
 * @fixbot/connector-newrelic
 *
 * New Relic connector for fixbot. Pulls error groups from New Relic's
 * Errors Inbox via the NerdGraph GraphQL API and normalizes them into
 * fixbot's universal schema.
 *
 * Configuration options:
 *   apiKey: New Relic User API key
 *   accountId: New Relic account ID
 *   region: "US" (default) or "EU"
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

interface NewRelicOptions {
  apiKey: string;
  accountId: string;
  region: string;
}

export class NewRelicConnector implements ErrorConnector {
  readonly type = "newrelic" as const;
  readonly name = "New Relic";

  private options!: NewRelicOptions;
  private filters?: ConnectorFilters;
  private nerdGraphUrl!: string;
  private lastPollTimestamp?: string;

  async initialize(config: ConnectorConfig): Promise<void> {
    this.options = resolveOptions(config.options as Record<string, unknown>);
    this.filters = config.filters;
    this.nerdGraphUrl =
      this.options.region.toUpperCase() === "EU"
        ? "https://api.eu.newrelic.com/graphql"
        : "https://api.newrelic.com/graphql";
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      const query = `{ actor { user { name email } } }`;
      const data = await this.nerdGraph(query);
      const user = data?.actor?.user;
      if (user?.name) {
        return { ok: true, message: `Connected as ${user.name}` };
      }
      return { ok: false, message: "Unexpected response from NerdGraph" };
    } catch (err) {
      return { ok: false, message: `Connection failed: ${err}` };
    }
  }

  async poll(): Promise<NormalizedIssue[]> {
    const nrql = this.buildNrqlQuery();
    const query = `{
      actor {
        account(id: ${this.options.accountId}) {
          nrql(query: "${nrql}") {
            results
          }
        }
      }
    }`;

    const data = await this.nerdGraph(query);
    const results = data?.actor?.account?.nrql?.results ?? [];

    const normalized = results
      .map((r: any) => this.normalizeErrorGroup(r))
      .filter((issue: NormalizedIssue) => this.passesFilters(issue));

    if (normalized.length > 0) {
      this.lastPollTimestamp = new Date().toISOString();
    }

    return normalized;
  }

  async getDetails(sourceId: string): Promise<NormalizedIssue> {
    const sanitizedId = sanitizeNrqlString(sourceId);
    const query = `{
      actor {
        account(id: ${this.options.accountId}) {
          nrql(query: "SELECT * FROM TransactionError WHERE error.group.guid = '${sanitizedId}' LIMIT 1 SINCE 7 days ago") {
            results
          }
        }
      }
    }`;

    const data = await this.nerdGraph(query);
    const results = data?.actor?.account?.nrql?.results ?? [];

    if (results.length === 0) {
      throw new Error(`No error occurrence found for group ${sourceId}`);
    }

    return this.normalizeErrorOccurrence(sourceId, results[0]);
  }

  async acknowledge(sourceId: string, message?: string): Promise<void> {
    const mutation = `mutation {
      errorTrackingUpdateGroup(
        id: "${sanitizeGraphQLString(sourceId)}"
        state: INVESTIGATING
        ${message ? `note: "${sanitizeGraphQLString(message)}"` : ""}
      ) {
        state
      }
    }`;

    await this.nerdGraph(mutation);
  }

  async reportFix(sourceId: string, fix: FixReport): Promise<void> {
    const note = [
      `FixBot has proposed a fix for this error group.`,
      `Branch: ${fix.branch}`,
      fix.prUrl ? `PR: ${fix.prUrl}` : "",
      `Summary: ${fix.summary}`,
      `Files changed: ${fix.filesChanged.join(", ")}`,
    ]
      .filter(Boolean)
      .join("\n");

    const mutation = `mutation {
      errorTrackingUpdateGroup(
        id: "${sanitizeGraphQLString(sourceId)}"
        note: "${sanitizeGraphQLString(note)}"
      ) {
        state
      }
    }`;

    await this.nerdGraph(mutation);
  }

  async resolve(sourceId: string): Promise<void> {
    const mutation = `mutation {
      errorTrackingUpdateGroup(
        id: "${sanitizeGraphQLString(sourceId)}"
        state: RESOLVED
      ) {
        state
      }
    }`;

    await this.nerdGraph(mutation);
  }

  async dispose(): Promise<void> {}

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  private normalizeErrorGroup(group: any): NormalizedIssue {
    const id = group["error.group.guid"] ?? group.facet ?? String(group.id);
    const message = group["error.message"] ?? group.message ?? "";
    const errorClass = group["error.class"] ?? group.errorClass ?? "Error";
    const count = group.count ?? 1;

    return {
      id: `newrelic-${id}`,
      sourceId: id,
      source: "newrelic",
      sourceUrl: this.buildErrorGroupUrl(id),
      severity: this.mapSeverity(group.priority ?? group.severity),
      category: "runtime-error",
      title: `${errorClass}: ${message}`.slice(0, 200),
      description: message,
      error: {
        type: errorClass,
        message,
      },
      environment: {
        service: group["appName"] ?? group["entity.name"],
        environment: group["tags.environment"] ?? group.environment,
        release: group["tags.release"] ?? group.release,
        runtime: group["tags.language"],
      },
      occurrences: count,
      affectedUsers: group.uniqueCount ?? undefined,
      firstSeen:
        (group.firstSeen ?? group["min.timestamp"])
          ? new Date(group.firstSeen ?? group["min.timestamp"]).toISOString()
          : undefined,
      lastSeen:
        (group.lastSeen ?? group["max.timestamp"])
          ? new Date(group.lastSeen ?? group["max.timestamp"]).toISOString()
          : undefined,
      tags: {
        ...(group["appName"] ? { appName: group["appName"] } : {}),
        ...(group["host"] ? { host: group["host"] } : {}),
        ...(group["transactionName"]
          ? { transactionName: group["transactionName"] }
          : {}),
      },
      createdAt: group.firstSeen
        ? new Date(group.firstSeen).toISOString()
        : new Date().toISOString(),
      updatedAt: group.lastSeen
        ? new Date(group.lastSeen).toISOString()
        : new Date().toISOString(),
      status: "new",
    };
  }

  private normalizeErrorOccurrence(
    groupId: string,
    occurrence: any,
  ): NormalizedIssue {
    const stackTrace = this.extractStackTrace(occurrence);
    const breadcrumbs = this.extractBreadcrumbs(occurrence);
    const message = occurrence["error.message"] ?? occurrence.message ?? "";
    const errorClass =
      occurrence["error.class"] ?? occurrence.errorClass ?? "Error";

    return {
      id: `newrelic-${groupId}`,
      sourceId: groupId,
      source: "newrelic",
      sourceUrl: this.buildErrorGroupUrl(groupId),
      severity: this.mapSeverity(occurrence.priority ?? occurrence.severity),
      category: "runtime-error",
      title: `${errorClass}: ${message}`.slice(0, 200),
      description: message,
      error: {
        type: errorClass,
        message,
        stackTrace,
      },
      breadcrumbs,
      environment: {
        service: occurrence["appName"] ?? occurrence["entity.name"],
        environment: occurrence["tags.environment"] ?? occurrence.environment,
        release: occurrence["tags.release"] ?? occurrence.release,
        runtime: occurrence["tags.language"],
        url: occurrence["request.uri"] ?? occurrence["http.url"],
      },
      occurrences: occurrence.count,
      firstSeen: occurrence.timestamp
        ? new Date(occurrence.timestamp).toISOString()
        : new Date().toISOString(),
      lastSeen: occurrence.timestamp
        ? new Date(occurrence.timestamp).toISOString()
        : new Date().toISOString(),
      tags: {
        ...(occurrence["appName"] ? { appName: occurrence["appName"] } : {}),
        ...(occurrence["host"] ? { host: occurrence["host"] } : {}),
        ...(occurrence["transactionName"]
          ? { transactionName: occurrence["transactionName"] }
          : {}),
      },
      createdAt: occurrence.timestamp
        ? new Date(occurrence.timestamp).toISOString()
        : new Date().toISOString(),
      updatedAt: occurrence.timestamp
        ? new Date(occurrence.timestamp).toISOString()
        : new Date().toISOString(),
      status: "new",
    };
  }

  private extractStackTrace(
    occurrence: any,
  ): { frames: StackFrame[]; raw?: string } | undefined {
    const raw =
      occurrence["error.stack"] ??
      occurrence["stackTrace"] ??
      occurrence["error.expected.stack"];

    if (!raw) return undefined;

    const lines = String(raw).split("\n");
    const frames: StackFrame[] = [];

    for (const line of lines) {
      const match = line.match(/^\s*at\s+(.+?)\s+\((.+?):(\d+):?(\d+)?\)\s*$/);
      if (match) {
        frames.push({
          function: match[1],
          file: match[2],
          line: parseInt(match[3], 10),
          column: match[4] ? parseInt(match[4], 10) : undefined,
          inApp: !match[2].includes("node_modules"),
        });
        continue;
      }

      const simpleMatch = line.match(/^\s*at\s+(.+?):(\d+):?(\d+)?\s*$/);
      if (simpleMatch) {
        frames.push({
          file: simpleMatch[1],
          line: parseInt(simpleMatch[2], 10),
          column: simpleMatch[3] ? parseInt(simpleMatch[3], 10) : undefined,
          inApp: !simpleMatch[1].includes("node_modules"),
        });
      }
    }

    if (frames.length === 0) return { frames: [], raw: String(raw) };
    return { frames, raw: String(raw) };
  }

  private extractBreadcrumbs(occurrence: any): Breadcrumb[] | undefined {
    const logs = occurrence["nr.logs"] ?? occurrence["logs"];
    if (!Array.isArray(logs) || logs.length === 0) return undefined;

    return logs.slice(-20).map((log: any) => ({
      timestamp: log.timestamp
        ? new Date(log.timestamp).toISOString()
        : new Date().toISOString(),
      category: log.category ?? "log",
      message: log.message ?? JSON.stringify(log),
      level: this.mapLogLevel(log.level),
      data: log.attributes,
    }));
  }

  private mapSeverity(nrSeverity: string | undefined): IssueSeverity {
    switch (String(nrSeverity).toLowerCase()) {
      case "critical":
        return "critical";
      case "high":
        return "high";
      case "error":
        return "high";
      case "warning":
      case "medium":
        return "medium";
      case "low":
      case "info":
        return "low";
      default:
        return "medium";
    }
  }

  private mapLogLevel(level: string | undefined): Breadcrumb["level"] {
    switch (String(level).toLowerCase()) {
      case "error":
      case "fatal":
        return "error";
      case "warn":
      case "warning":
        return "warning";
      case "debug":
      case "trace":
        return "debug";
      default:
        return "info";
    }
  }

  private buildNrqlQuery(): string {
    let query =
      "SELECT count(*), latest(error.message), latest(error.class), " +
      "latest(appName), latest(entity.name), latest(tags.environment), " +
      "latest(host), latest(transactionName), " +
      "min(timestamp) as 'firstSeen', max(timestamp) as 'lastSeen' " +
      "FROM TransactionError " +
      "FACET error.group.guid ";

    const whereConditions: string[] = [];

    if (this.lastPollTimestamp) {
      whereConditions.push(`timestamp > '${this.lastPollTimestamp}'`);
    }

    if (this.filters?.environments?.length) {
      const envList = this.filters.environments.map((e) => `'${e}'`).join(", ");
      whereConditions.push(`tags.environment IN (${envList})`);
    }

    if (this.filters?.services?.length) {
      const svcList = this.filters.services.map((s) => `'${s}'`).join(", ");
      whereConditions.push(`appName IN (${svcList})`);
    }

    if (whereConditions.length > 0) {
      query += `WHERE ${whereConditions.join(" AND ")} `;
    }

    query += "SINCE 24 hours ago LIMIT 25";
    return query;
  }

  private buildErrorGroupUrl(_groupId: string): string {
    const domain =
      this.options.region.toUpperCase() === "EU"
        ? "one.eu.newrelic.com"
        : "one.newrelic.com";
    return `https://${domain}/launcher/nr1-core.explorer?pane=eyJuZXJkbGV0SWQiOiJlcnJvcnMtaW5ib3guZXJyb3JzLWluYm94In0=&account=${this.options.accountId}`;
  }

  private passesFilters(issue: NormalizedIssue): boolean {
    if (!this.filters) return true;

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

    if (this.filters.minOccurrences && issue.occurrences) {
      if (issue.occurrences < this.filters.minOccurrences) return false;
    }

    if (this.filters.ignorePatterns?.length) {
      for (const pattern of this.filters.ignorePatterns) {
        if (new RegExp(pattern).test(issue.title)) return false;
      }
    }

    return true;
  }

  private resolvedApiKey?: string;

  private async nerdGraph(query: string): Promise<any> {
    if (!this.resolvedApiKey) {
      this.resolvedApiKey = resolveEnvVar(this.options.apiKey, false);
    }

    const res = await fetch(this.nerdGraphUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "API-Key": this.resolvedApiKey,
      },
      body: JSON.stringify({ query }),
    });

    if (!res.ok) {
      throw new Error(
        `NerdGraph request failed (${res.status}): ${await res.text()}`,
      );
    }

    const json = (await res.json()) as any;
    if (json.errors?.length) {
      throw new Error(
        `NerdGraph error: ${json.errors.map((e: any) => e.message).join("; ")}`,
      );
    }

    return json.data;
  }
}

function resolveOptions(raw: Record<string, unknown>): NewRelicOptions {
  return {
    apiKey: String(raw.apiKey ?? ""),
    accountId: String(raw.accountId ?? ""),
    region: String(raw.region ?? "US"),
  };
}

function sanitizeGraphQLString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r");
}

function sanitizeNrqlString(value: string): string {
  return value.replace(/'/g, "\\'").replace(/\\/g, "\\\\");
}
