/**
 * FixBot Configuration Types
 *
 * Maps to the .fixbot/config.yml file that lives in each repository.
 */

import { ConnectorConfig, IssueSeverity } from "./index.js";

export interface FixBotConfig {
  /** Config file version for forward compatibility */
  version: "1";

  /** AI provider configuration */
  ai: AIConfig;

  /** Connector configurations */
  connectors: ConnectorConfig[];

  /** Git workflow settings */
  git: GitConfig;

  /** Context assembly settings */
  context: ContextConfig;

  /** Notification preferences */
  notifications?: NotificationConfig;
}

export interface AIConfig {
  /** Which AI provider to use. 'vscode-lm' uses VS Code's built-in models (no key needed). */
  provider: "vscode-lm" | "anthropic" | "openai" | "ollama" | "custom";

  /** Model identifier (ignored when provider is 'vscode-lm') */
  model: string;

  /**
   * API key — should reference an env var, not be hardcoded.
   * Format: ${ENV_VAR_NAME}
   * Not required when provider is 'vscode-lm'.
   */
  apiKey: string;

  /** Base URL for the API (for custom/ollama providers) */
  baseUrl?: string;

  /** Maximum tokens for the fix generation */
  maxTokens?: number;

  /** Temperature for generation (lower = more deterministic) */
  temperature?: number;
}

export interface GitConfig {
  /** Branch naming pattern. Supports {issue_id}, {source}, {slug} */
  branchPattern: string;

  /** Commit message pattern. Supports {issue_id}, {title}, {source} */
  commitPattern: string;

  /** Base branch to create fix branches from */
  baseBranch: string;

  /** Whether to auto-push the branch after creating it */
  autoPush: boolean;

  /** Whether to auto-create a draft PR after pushing */
  autoCreatePR: boolean;
}

export interface ContextConfig {
  /**
   * Path to a project context file (like CLAUDE.md) that describes
   * coding conventions, architecture decisions, etc.
   * @deprecated Use `projectContextPaths` for more flexibility.
   */
  projectContextFile?: string;

  /**
   * Paths to project context files or directories. FixBot reads all
   * files in each path (recursively for directories) and concatenates
   * them into the AI's project context.
   *
   * Supports common project knowledge locations:
   *   - .fixbot/CONTEXT.md
   *   - .claude/
   *   - .copilot/
   *   - .cursor/
   *   - .work/
   *   - docs/prd/
   *
   * Paths are relative to the workspace root.
   */
  projectContextPaths?: string[];

  /** Maximum number of files to include in context */
  maxFiles: number;

  /** Maximum lines per file to include */
  maxLinesPerFile: number;

  /** How many recent commits to include for affected files */
  recentCommitCount: number;

  /** Glob patterns for files to always exclude */
  excludePatterns: string[];

  /** Glob patterns for files to always include when relevant */
  includePatterns?: string[];
}

export interface NotificationConfig {
  /** Minimum severity to notify about */
  minSeverity: IssueSeverity;

  /** Show desktop notifications for new issues */
  desktopNotifications: boolean;

  /** Show in VS Code status bar */
  statusBar: boolean;

  /** Sound on new critical issues */
  sound: boolean;
}

/**
 * Default configuration values.
 */
export const DEFAULT_CONFIG: FixBotConfig = {
  version: "1",
  ai: {
    provider: "vscode-lm",
    model: "auto",
    apiKey: "",
    maxTokens: 8192,
    temperature: 0.2,
  },
  connectors: [],
  git: {
    branchPattern: "fixbot/{source}-{issue_id}",
    commitPattern:
      "fix({source}): {title}\n\nFixBot auto-fix for {issue_id}\nSource: {source_url}",
    baseBranch: "main",
    autoPush: false,
    autoCreatePR: false,
  },
  context: {
    projectContextFile: ".fixbot/CONTEXT.md",
    projectContextPaths: [".fixbot/CONTEXT.md"],
    maxFiles: 15,
    maxLinesPerFile: 500,
    recentCommitCount: 10,
    excludePatterns: [
      "node_modules/**",
      "dist/**",
      "build/**",
      ".git/**",
      "*.min.js",
      "*.map",
      "package-lock.json",
      "yarn.lock",
      "*.generated.*",
    ],
  },
  notifications: {
    minSeverity: "medium",
    desktopNotifications: true,
    statusBar: true,
    sound: false,
  },
};
