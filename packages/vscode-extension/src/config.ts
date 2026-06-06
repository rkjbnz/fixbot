/**
 * Config Loader
 *
 * Loads and validates the .fixbot/config.yml file from the workspace.
 * Automatically loads .env files to populate environment variables.
 */

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import type { FixBotConfig } from "@fixbot/core";
import { DEFAULT_CONFIG } from "@fixbot/core";

export async function loadConfig(
  workspacePath: string,
): Promise<FixBotConfig | null> {
  // Load .env files before reading config (so ${VAR} references resolve)
  loadDotEnv(workspacePath);

  const configPath = join(workspacePath, ".fixbot", "config.yml");

  if (!existsSync(configPath)) {
    // Also try config.yaml
    const altPath = join(workspacePath, ".fixbot", "config.yaml");
    if (!existsSync(altPath)) return null;
    return loadFromPath(altPath);
  }

  return loadFromPath(configPath);
}

/**
 * Load environment variables from .env files.
 * Checks (in order): .fixbot/.env, .env
 * Does NOT override existing environment variables.
 */
function loadDotEnv(workspacePath: string): void {
  const candidates = [
    join(workspacePath, ".fixbot", ".env"),
    join(workspacePath, ".env"),
  ];

  for (const envPath of candidates) {
    if (!existsSync(envPath)) continue;

    try {
      const content = readFileSync(envPath, "utf-8");
      for (const line of content.split("\n")) {
        const trimmed = line.trim();
        // Skip empty lines and comments
        if (!trimmed || trimmed.startsWith("#")) continue;

        const eqIndex = trimmed.indexOf("=");
        if (eqIndex === -1) continue;

        const key = trimmed.slice(0, eqIndex).trim();
        let value = trimmed.slice(eqIndex + 1).trim();

        // Strip surrounding quotes
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }

        // Don't override existing env vars
        if (process.env[key] === undefined) {
          process.env[key] = value;
        }
      }
    } catch {
      // Silently skip unreadable .env files
    }
  }
}

function loadFromPath(configPath: string): FixBotConfig {
  const raw = readFileSync(configPath, "utf-8");
  const parsed = parseYaml(raw);

  // Merge with defaults
  return {
    ...DEFAULT_CONFIG,
    ...parsed,
    connectors: parsed.connectors ?? DEFAULT_CONFIG.connectors ?? [],
    ai: { ...DEFAULT_CONFIG.ai, ...parsed.ai },
    git: { ...DEFAULT_CONFIG.git, ...parsed.git },
    context: {
      ...DEFAULT_CONFIG.context,
      ...parsed.context,
      excludePatterns: [
        ...(DEFAULT_CONFIG.context.excludePatterns ?? []),
        ...(parsed.context?.excludePatterns ?? []),
      ],
    },
    notifications: {
      ...DEFAULT_CONFIG.notifications,
      ...parsed.notifications,
    },
  };
}
