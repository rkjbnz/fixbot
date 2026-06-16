/**
 * @fixbot/core
 *
 * The core library for fixbot — the AI-powered error-to-fix pipeline.
 *
 * This package provides:
 * - Normalized issue schema (the universal format all connectors produce)
 * - Connector interface (what every error source must implement)
 * - AI provider abstraction (model-agnostic fix generation)
 * - Context builder (resolves relevant code from the local workspace)
 * - Fix engine (orchestrates the full analyze → fix → branch flow)
 * - Prompt builder (constructs AI prompts from issues + code)
 */

// Types
export type {
  NormalizedIssue,
  IssueStatus,
  IssueSeverity,
  IssueSource,
  KnownIssueSource,
  IssueCategory,
  StackFrame,
  StackTrace,
  Breadcrumb,
  ErrorEnvironment,
  ErrorConnector,
  ConnectorConfig,
  ConnectorFilters,
  AIProvider,
  FixRequest,
  FixResult,
  FixReport,
  FileChange,
  CodeFile,
  CommitInfo,
  ContextBuilder,
} from "./types/index.js";

export type {
  FixBotConfig,
  AIConfig,
  GitConfig,
  ContextConfig,
  NotificationConfig,
} from "./types/config.js";

export { DEFAULT_CONFIG } from "./types/config.js";

// Engine
export { FixEngine } from "./agents/fix-engine.js";
export type {
  FixEngineOptions,
  FixAttemptResult,
} from "./agents/fix-engine.js";

// AI Providers
export {
  AnthropicProvider,
  OpenAICompatibleProvider,
  createAIProvider,
} from "./agents/ai-providers.js";

// Context
export { LocalContextBuilder } from "./context/builder.js";

// Prompts
export { buildSystemPrompt, buildUserPrompt } from "./prompts/builder.js";

// Utilities
export { resolveEnvVar } from "./env.js";

// Config
export { loadConfig } from "./config.js";

// Connectors (shared runtime)
export {
  KNOWN_CONNECTORS,
  findConnectorByType,
  findConnectorByPackage,
} from "./connectors/registry.js";
export type { ConnectorInfo } from "./connectors/registry.js";
export { PluginLoader } from "./connectors/plugin-loader.js";
export { ConnectorManager } from "./connectors/manager.js";
