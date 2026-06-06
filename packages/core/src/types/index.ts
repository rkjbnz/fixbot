/**
 * FixBot Core Types
 *
 * These types define the normalized schema that all connectors produce
 * and the core engine consumes. This is the contract between the
 * ingress layer (connectors) and the fix engine.
 */

// ---------------------------------------------------------------------------
// Normalized Issue Schema
// ---------------------------------------------------------------------------

export type IssueSeverity = "critical" | "high" | "medium" | "low" | "info";

export type KnownIssueSource =
  | "sentry"
  | "datadog"
  | "newrelic"
  | "jira"
  | "github-issues"
  | "pagerduty"
  | "custom-webhook";

export type IssueSource = KnownIssueSource | (string & {});

export type IssueCategory =
  | "runtime-error" // Unhandled exceptions, crashes
  | "performance" // Slow queries, timeouts, memory leaks
  | "security" // Vulnerability alerts, auth failures
  | "user-reported" // Support tickets, bug reports
  | "infrastructure" // Service down, deployment failures
  | "data-integrity"; // Corrupt data, schema mismatches

/**
 * A single frame in a stack trace, normalized across sources.
 */
export interface StackFrame {
  file: string;
  line?: number;
  column?: number;
  function?: string;
  /** The raw source line and surrounding context if available */
  context?: {
    pre: string[];
    line: string;
    post: string[];
  };
  /** Whether this frame is from application code (vs library/framework) */
  inApp: boolean;
}

/**
 * Structured stack trace information.
 */
export interface StackTrace {
  frames: StackFrame[];
  /** The raw stack trace string as received from the source */
  raw?: string;
}

/**
 * Log entries or breadcrumbs leading up to the error.
 */
export interface Breadcrumb {
  timestamp: string;
  category: string;
  message: string;
  level: "debug" | "info" | "warning" | "error";
  data?: Record<string, unknown>;
}

/**
 * Environment and runtime context for the error.
 */
export interface ErrorEnvironment {
  service?: string;
  environment?: string; // production, staging, dev
  release?: string; // version/commit that was deployed
  runtime?: string; // node 20.1, python 3.12, etc.
  os?: string;
  browser?: string; // for frontend errors
  url?: string; // request URL if applicable
  tags?: Record<string, string>;
}

/**
 * The core normalized issue — the universal schema all connectors
 * must produce. This is what the fix engine works with.
 */
export interface NormalizedIssue {
  /** Unique ID within fixbot (generated) */
  id: string;

  /** The original ID in the source system */
  sourceId: string;

  /** Which connector produced this issue */
  source: IssueSource;

  /** Link back to the issue in the source system */
  sourceUrl?: string;

  /** Classification */
  severity: IssueSeverity;
  category: IssueCategory;

  /** Human-readable summary */
  title: string;

  /** Detailed description — could be a user's ticket text or an error message */
  description: string;

  /** Structured error information (if available) */
  error?: {
    type: string; // e.g., "NullPointerException", "TypeError"
    message: string;
    stackTrace?: StackTrace;
  };

  /** Breadcrumbs / logs leading up to the issue */
  breadcrumbs?: Breadcrumb[];

  /** Runtime/environment context */
  environment?: ErrorEnvironment;

  /** How many times this has occurred */
  occurrences?: number;

  /** First and last seen timestamps (ISO 8601) */
  firstSeen?: string;
  lastSeen?: string;

  /** Users affected (count or identifiers) */
  affectedUsers?: number;

  /** Tags and metadata from the source */
  tags?: Record<string, string>;

  /** Any additional source-specific data */
  meta?: Record<string, unknown>;

  /** Timestamps */
  createdAt: string;
  updatedAt: string;

  /** Processing state within fixbot */
  status: IssueStatus;
}

export type IssueStatus =
  | "new" // Just received
  | "analyzing" // AI is looking at it
  | "fix-proposed" // Branch created with suggested fix
  | "fix-applied" // Developer accepted and pushed
  | "dismissed" // Developer dismissed / not actionable
  | "failed"; // Fix attempt failed

// ---------------------------------------------------------------------------
// Connector Interface
// ---------------------------------------------------------------------------

/**
 * Configuration for a connector, typically loaded from .fixbot/config.yml
 */
export interface ConnectorConfig {
  /** Connector type identifier */
  type: IssueSource;
  /** Display name for this connector instance */
  name: string;
  /** Whether this connector is enabled */
  enabled: boolean;
  /** Connector-specific configuration */
  options: Record<string, unknown>;
  /** Filtering rules — which issues to include/exclude */
  filters?: ConnectorFilters;
}

export interface ConnectorFilters {
  /** Minimum severity to include */
  minSeverity?: IssueSeverity;
  /** Only include issues from these environments */
  environments?: string[];
  /** Only include issues from these services */
  services?: string[];
  /** Ignore issues matching these patterns (regex on title) */
  ignorePatterns?: string[];
  /** Minimum occurrence count before surfacing */
  minOccurrences?: number;
}

/**
 * The interface every connector must implement.
 * Connectors are the bridge between external services and fixbot's
 * normalized issue schema.
 */
export interface ErrorConnector {
  /** Unique identifier for this connector type */
  readonly type: IssueSource;

  /** Human-readable name */
  readonly name: string;

  /**
   * Initialize the connector with its configuration.
   * Validate credentials, set up API clients, etc.
   */
  initialize(config: ConnectorConfig): Promise<void>;

  /**
   * Test the connection — verify credentials and access.
   * Returns a human-readable status message.
   */
  testConnection(): Promise<{ ok: boolean; message: string }>;

  /**
   * Poll for new/updated issues since the last check.
   * The connector should track its own cursor/checkpoint.
   */
  poll(): Promise<NormalizedIssue[]>;

  /**
   * Get full details for a specific issue by its source ID.
   * This is called when a developer selects an issue to fix.
   */
  getDetails(sourceId: string): Promise<NormalizedIssue>;

  /**
   * Acknowledge that fixbot is working on this issue.
   * The connector can update the source system (e.g., add a comment
   * to the Jira ticket, mark as "in progress" in Sentry).
   */
  acknowledge(sourceId: string, message?: string): Promise<void>;

  /**
   * Report back that a fix has been proposed/applied.
   * The connector can link the PR, update status, etc.
   */
  reportFix(sourceId: string, fix: FixReport): Promise<void>;

  /**
   * Mark an issue as resolved in the source system.
   */
  resolve(sourceId: string): Promise<void>;

  /**
   * Clean up resources, close connections.
   */
  dispose(): Promise<void>;
}

export interface FixReport {
  branch: string;
  commitSha?: string;
  prUrl?: string;
  summary: string;
  filesChanged: string[];
}

// ---------------------------------------------------------------------------
// AI Provider Interface
// ---------------------------------------------------------------------------

/**
 * Abstraction over AI backends so fixbot is model-agnostic.
 */
export interface AIProvider {
  readonly name: string;

  /**
   * Given an issue and its code context, produce a fix.
   */
  generateFix(request: FixRequest): Promise<FixResult>;
}

export interface FixRequest {
  issue: NormalizedIssue;
  /** Files and their contents that are relevant to the fix */
  codeContext: CodeFile[];
  /** Project conventions and guidelines */
  projectContext?: string;
  /** Recent git history for affected files */
  recentCommits?: CommitInfo[];
}

export interface CodeFile {
  path: string;
  content: string;
  language: string;
}

export interface CommitInfo {
  sha: string;
  message: string;
  author: string;
  date: string;
  filesChanged: string[];
}

export interface FixResult {
  /** Whether the AI was able to produce a fix */
  success: boolean;
  /** Explanation of what was found and what the fix does */
  analysis: string;
  /** The proposed changes */
  changes: FileChange[];
  /** Confidence level */
  confidence: "high" | "medium" | "low";
  /** Suggested commit message */
  commitMessage: string;
  /** Any warnings or caveats */
  warnings?: string[];
}

export interface FileChange {
  path: string;
  /** The type of change */
  action: "modify" | "create" | "delete";
  /** For modifications: the new file content */
  content?: string;
  /** Human-readable description of what changed in this file */
  description: string;
}

// ---------------------------------------------------------------------------
// Context Builder Interface
// ---------------------------------------------------------------------------

/**
 * Responsible for gathering relevant code context from the local
 * workspace to feed into the AI provider.
 */
export interface ContextBuilder {
  /**
   * Given an issue, find the relevant files in the workspace.
   * Uses stack traces, file search, symbol lookup, etc.
   */
  resolveFiles(
    issue: NormalizedIssue,
    workspacePath: string,
  ): Promise<CodeFile[]>;

  /**
   * Get recent git history for the given files.
   */
  getRecentCommits(
    files: string[],
    workspacePath: string,
    limit?: number,
  ): Promise<CommitInfo[]>;
}
