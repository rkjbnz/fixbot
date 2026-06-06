/**
 * @fixbot/connector-datadog
 *
 * Datadog connector for fixbot. Pulls error events and monitor alerts
 * from Datadog's API and normalizes them into fixbot's universal schema.
 *
 * Configuration options:
 *   apiKey: Datadog API key
 *   appKey: Datadog Application key
 *   site: Datadog site (datadoghq.com, datadoghq.eu, etc.)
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

interface DatadogOptions {
  apiKey: string;
  appKey: string;
  site: string;
}

export class DatadogConnector implements ErrorConnector {
  readonly type = "datadog" as const;
  readonly name = "Datadog";

  private options!: DatadogOptions;
  private filters?: ConnectorFilters;
  private baseUrl!: string;

  async initialize(config: ConnectorConfig): Promise<void> {
    const opts = config.options as Record<string, unknown>;
    this.options = {
      apiKey: resolveEnvVar(String(opts.apiKey ?? ""), false),
      appKey: resolveEnvVar(String(opts.appKey ?? ""), false),
      site: String(opts.site ?? "datadoghq.com"),
    };
    this.filters = config.filters;
    this.baseUrl = `https://api.${this.options.site}/api`;
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/validate`, {
        headers: {
          "DD-API-KEY": this.options.apiKey,
          "DD-APPLICATION-KEY": this.options.appKey,
        },
      });
      if (res.ok) {
        return { ok: true, message: "Connected to Datadog" };
      }
      return { ok: false, message: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, message: `Connection failed: ${err}` };
    }
  }

  async poll(): Promise<NormalizedIssue[]> {
    // TODO: Implement — query Datadog Events API or Error Tracking API
    // https://docs.datadoghq.com/api/latest/events/
    // https://docs.datadoghq.com/api/latest/error-tracking/
    console.warn("[fixbot] Datadog connector poll() not yet implemented");
    return [];
  }

  async getDetails(sourceId: string): Promise<NormalizedIssue> {
    // TODO: Implement
    throw new Error(`Datadog getDetails not yet implemented for ${sourceId}`);
  }

  async acknowledge(sourceId: string, message?: string): Promise<void> {
    // TODO: Post a comment/event to Datadog
  }

  async reportFix(sourceId: string, fix: FixReport): Promise<void> {
    // TODO: Post a fix report event to Datadog
  }

  async resolve(_sourceId: string): Promise<void> {
    // Datadog monitors resolve automatically when the condition clears
  }

  async dispose(): Promise<void> {}
}
