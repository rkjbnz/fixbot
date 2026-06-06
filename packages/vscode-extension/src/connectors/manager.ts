/**
 * Connector Manager
 *
 * Manages the lifecycle of all configured connectors.
 * Handles initialization, polling, and issue aggregation.
 */

import type {
  ErrorConnector,
  NormalizedIssue,
  FixBotConfig,
  IssueSource,
} from "@fixbot/core";

// Connector registry — add new connectors here
const CONNECTOR_REGISTRY: Record<string, () => Promise<ErrorConnector>> = {
  sentry: async () => {
    const { SentryConnector } = await import("@fixbot/connector-sentry");
    return new SentryConnector();
  },
  jira: async () => {
    const { JiraConnector } = await import("@fixbot/connector-jira");
    return new JiraConnector();
  },
  datadog: async () => {
    const { DatadogConnector } = await import("@fixbot/connector-datadog");
    return new DatadogConnector();
  },
  "github-issues": async () => {
    const { GitHubIssuesConnector } =
      await import("@fixbot/connector-github-issues");
    return new GitHubIssuesConnector();
  },
  newrelic: async () => {
    const { NewRelicConnector } = await import("@fixbot/connector-newrelic");
    return new NewRelicConnector();
  },
};

export class ConnectorManager {
  private connectors = new Map<IssueSource, ErrorConnector>();
  private issues = new Map<string, NormalizedIssue>();
  private dismissedIds = new Set<string>();

  private log: (msg: string) => void = () => {};

  constructor(private config: FixBotConfig) {}

  /** Set a logger function (e.g., output channel appendLine). */
  setLogger(fn: (msg: string) => void): void {
    this.log = fn;
  }

  async initialize(): Promise<void> {
    for (const connConfig of this.config.connectors) {
      if (!connConfig.enabled) {
        this.log(`[fixbot] Skipping disabled connector: ${connConfig.name}`);
        continue;
      }

      const factory = CONNECTOR_REGISTRY[connConfig.type];
      if (!factory) {
        this.log(
          `[fixbot] Unknown connector type: ${connConfig.type}. ` +
            `Available: ${Object.keys(CONNECTOR_REGISTRY).join(", ")}`,
        );
        continue;
      }

      try {
        const connector = await factory();
        await connector.initialize(connConfig);

        // Test the connection
        this.log(`[fixbot] Testing connection for "${connConfig.name}"...`);
        const test = await connector.testConnection();
        if (test.ok) {
          this.connectors.set(connConfig.type as IssueSource, connector);
          this.log(`[fixbot] ✓ ${connConfig.name}: ${test.message}`);
        } else {
          this.log(`[fixbot] ✗ ${connConfig.name}: ${test.message}`);
        }
      } catch (err) {
        this.log(`[fixbot] Failed to initialize ${connConfig.name}: ${err}`);
      }
    }
  }

  /**
   * Poll all connectors for new issues.
   * Returns only the newly discovered issues.
   */
  async pollAll(): Promise<NormalizedIssue[]> {
    const newIssues: NormalizedIssue[] = [];

    for (const [type, connector] of this.connectors) {
      try {
        const issues = await connector.poll();
        for (const issue of issues) {
          if (!this.issues.has(issue.id) && !this.dismissedIds.has(issue.id)) {
            this.issues.set(issue.id, issue);
            newIssues.push(issue);
          } else if (this.issues.has(issue.id)) {
            // Update existing issue
            this.issues.set(issue.id, issue);
          }
        }
      } catch (err) {
        console.error(`[fixbot] Poll failed for ${type}: ${err}`);
      }
    }

    return newIssues;
  }

  /**
   * Get all current (non-dismissed) issues.
   */
  getAllIssues(): NormalizedIssue[] {
    return [...this.issues.values()].filter(
      (i) => !this.dismissedIds.has(i.id),
    );
  }

  /**
   * Get a specific connector by type.
   */
  getConnector(type: IssueSource): ErrorConnector | undefined {
    return this.connectors.get(type);
  }

  /**
   * Get the number of connectors that passed initialization and testConnection.
   */
  getActiveConnectorCount(): number {
    return this.connectors.size;
  }

  /**
   * Mark an issue as dismissed.
   */
  dismissIssue(id: string): void {
    this.dismissedIds.add(id);
    this.issues.delete(id);
  }

  /**
   * Resolve an issue in the source system and remove it from the local list.
   */
  async resolveIssue(issue: NormalizedIssue): Promise<void> {
    const connector = this.connectors.get(issue.source);
    if (connector) {
      await connector.resolve(issue.sourceId);
    }
    this.issues.delete(issue.id);
  }

  /**
   * Dispose all connectors.
   */
  async dispose(): Promise<void> {
    for (const connector of this.connectors.values()) {
      await connector.dispose();
    }
    this.connectors.clear();
  }
}
