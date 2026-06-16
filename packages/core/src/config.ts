import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import type { FixBotConfig } from "./types/config.js";
import { DEFAULT_CONFIG } from "./types/config.js";

export async function loadConfig(
  workspacePath: string,
): Promise<FixBotConfig | null> {
  loadDotEnv(workspacePath);

  const configPath = join(workspacePath, ".fixbot", "config.yml");

  if (!existsSync(configPath)) {
    const altPath = join(workspacePath, ".fixbot", "config.yaml");
    if (!existsSync(altPath)) return null;
    return loadFromPath(altPath);
  }

  return loadFromPath(configPath);
}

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
        if (!trimmed || trimmed.startsWith("#")) continue;

        const eqIndex = trimmed.indexOf("=");
        if (eqIndex === -1) continue;

        const key = trimmed.slice(0, eqIndex).trim();
        let value = trimmed.slice(eqIndex + 1).trim();

        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }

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
