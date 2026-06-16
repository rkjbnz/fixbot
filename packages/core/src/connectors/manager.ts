import type {
  ErrorConnector,
  NormalizedIssue,
  IssueSource,
} from "../types/index.js";
import type { FixBotConfig } from "../types/config.js";
import { PluginLoader } from "./plugin-loader.js";

export class ConnectorManager {
  private connectors = new Map<IssueSource, ErrorConnector>();
  private issues = new Map<string, NormalizedIssue>();
  private dismissedIds = new Set<string>();
  private pluginLoader: PluginLoader;

  private log: (msg: string) => void = () => {};

  constructor(private config: FixBotConfig) {
    this.pluginLoader = new PluginLoader();
  }

  setLogger(fn: (msg: string) => void): void {
    this.log = fn;
    this.pluginLoader.setLogger(fn);
  }

  getPluginLoader(): PluginLoader {
    return this.pluginLoader;
  }

  async initialize(): Promise<void> {
    for (const connConfig of this.config.connectors) {
      if (!connConfig.enabled) {
        this.log(`[fixbot] Skipping disabled connector: ${connConfig.name}`);
        continue;
      }

      try {
        const connector = await this.pluginLoader.loadConnector(connConfig.type);
        await connector.initialize(connConfig);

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
            this.issues.set(issue.id, issue);
          }
        }
      } catch (err) {
        console.error(`[fixbot] Poll failed for ${type}: ${err}`);
      }
    }

    return newIssues;
  }

  getAllIssues(): NormalizedIssue[] {
    return [...this.issues.values()].filter(
      (i) => !this.dismissedIds.has(i.id),
    );
  }

  getConnector(type: IssueSource): ErrorConnector | undefined {
    return this.connectors.get(type);
  }

  getActiveConnectorCount(): number {
    return this.connectors.size;
  }

  dismissIssue(id: string): void {
    this.dismissedIds.add(id);
    this.issues.delete(id);
  }

  async resolveIssue(issue: NormalizedIssue): Promise<void> {
    const connector = this.connectors.get(issue.source);
    if (connector) {
      await connector.resolve(issue.sourceId);
    }
    this.issues.delete(issue.id);
  }

  async dispose(): Promise<void> {
    for (const connector of this.connectors.values()) {
      await connector.dispose();
    }
    this.connectors.clear();
  }
}
