/**
 * FixBot Chat Participant
 *
 * Registers @fixbot as a VS Code Chat Participant, so developers can
 * interact with the fix pipeline conversationally:
 *
 *   @fixbot what errors are happening?
 *   @fixbot /list
 *   @fixbot /fix the TypeError in auth.ts
 *   @fixbot /status
 */

import * as vscode from "vscode";
import type {
  NormalizedIssue,
  FixBotConfig,
  IssueSeverity,
} from "@fixbot/core";
import { FixEngine } from "@fixbot/core";
import { ConnectorManager } from "../connectors/manager.js";
import { VSCodeLMProvider } from "../providers/vscode-lm.js";

const SEVERITY_ICONS: Record<IssueSeverity, string> = {
  critical: "$(error)",
  high: "$(warning)",
  medium: "$(info)",
  low: "$(debug)",
  info: "$(note)",
};

export function registerChatParticipant(
  context: vscode.ExtensionContext,
  connectorManager: ConnectorManager,
  config: FixBotConfig,
  workspacePath: string,
) {
  const handler: vscode.ChatRequestHandler = async (
    request,
    chatContext,
    response,
    token,
  ) => {
    switch (request.command) {
      case "list":
        return handleList(connectorManager, response);

      case "fix":
        return handleFix(
          request,
          connectorManager,
          config,
          workspacePath,
          response,
          token,
        );

      case "status":
        return handleStatus(connectorManager, config, response);

      default:
        return handleGeneral(
          request,
          connectorManager,
          config,
          response,
          token,
        );
    }
  };

  const participant = vscode.chat.createChatParticipant("fixbot.chat", handler);
  participant.iconPath = vscode.Uri.joinPath(
    context.extensionUri,
    "resources/icon.svg",
  );

  context.subscriptions.push(participant);
}

// ---------------------------------------------------------------------------
// /list — Show all current issues
// ---------------------------------------------------------------------------

function handleList(
  connectorManager: ConnectorManager,
  response: vscode.ChatResponseStream,
) {
  const issues = connectorManager.getAllIssues();

  if (issues.length === 0) {
    response.markdown(
      "No issues found. Make sure your connectors are configured and try `@fixbot /status` to check.",
    );
    return;
  }

  response.markdown(
    `**${issues.length} issue(s) from connected services:**\n\n`,
  );

  // Group by source
  const grouped = new Map<string, NormalizedIssue[]>();
  for (const issue of issues) {
    const list = grouped.get(issue.source) ?? [];
    list.push(issue);
    grouped.set(issue.source, list);
  }

  for (const [source, sourceIssues] of grouped) {
    response.markdown(`### ${source}\n\n`);

    // Sort by severity
    const order: IssueSeverity[] = [
      "critical",
      "high",
      "medium",
      "low",
      "info",
    ];
    const sorted = [...sourceIssues].sort(
      (a, b) => order.indexOf(a.severity) - order.indexOf(b.severity),
    );

    for (const issue of sorted) {
      const icon = SEVERITY_ICONS[issue.severity] ?? "$(circle)";
      const occ = issue.occurrences
        ? ` (${issue.occurrences} occurrences)`
        : "";
      response.markdown(
        `- ${icon} **${issue.severity.toUpperCase()}** — ${issue.title}${occ}\n`,
      );
      if (issue.description) {
        response.markdown(
          `  ${issue.description.slice(0, 120)}${issue.description.length > 120 ? "..." : ""}\n`,
        );
      }
    }
    response.markdown("\n");
  }

  response.markdown(
    "\nUse `@fixbot /fix <issue title>` to attempt a fix on a specific issue.",
  );
}

// ---------------------------------------------------------------------------
// /fix — Attempt to fix an issue
// ---------------------------------------------------------------------------

async function handleFix(
  request: vscode.ChatRequest,
  connectorManager: ConnectorManager,
  config: FixBotConfig,
  workspacePath: string,
  response: vscode.ChatResponseStream,
  token: vscode.CancellationToken,
) {
  const issues = connectorManager.getAllIssues();

  if (issues.length === 0) {
    response.markdown(
      "No issues available to fix. Try refreshing with `@fixbot /list` first.",
    );
    return;
  }

  // Try to match the user's prompt to a specific issue
  const query = request.prompt.trim().toLowerCase();
  let targetIssue: NormalizedIssue | undefined;

  if (query) {
    // Fuzzy match: find issue whose title contains the query terms
    targetIssue = issues.find(
      (i) =>
        i.title.toLowerCase().includes(query) ||
        i.sourceId.toLowerCase() === query ||
        i.id === query,
    );

    if (!targetIssue) {
      // Try partial word matching
      const words = query.split(/\s+/);
      targetIssue = issues.find((i) => {
        const title = i.title.toLowerCase();
        return words.every((w) => title.includes(w));
      });
    }
  }

  if (!targetIssue) {
    // Show available issues and ask user to pick
    response.markdown("**Which issue would you like me to fix?**\n\n");
    for (let i = 0; i < Math.min(issues.length, 10); i++) {
      const issue = issues[i];
      response.markdown(
        `${i + 1}. **${issue.title}** — ${issue.severity} (${issue.source})\n`,
      );
    }
    response.markdown(
      "\nTry again with: `@fixbot /fix <issue title or number>`",
    );
    return;
  }

  // Found the issue — attempt the fix
  response.markdown(
    `**Attempting fix for:** ${targetIssue.title}\n` +
      `*${targetIssue.severity} severity from ${targetIssue.source}*\n\n`,
  );

  response.progress("Fetching full issue details...");

  // Fetch full issue details (with stack trace) from the source
  const connector = connectorManager.getConnector(targetIssue.source);
  if (connector) {
    try {
      const detailed = await connector.getDetails(targetIssue.sourceId);
      if (detailed) {
        targetIssue = detailed;
      }
    } catch (err) {
      // Continue with partial data if details fetch fails
      response.markdown(
        `*Note: Could not fetch full stack trace — working with summary data.*\n\n`,
      );
    }
  }

  response.progress("Gathering code context...");

  // Use the chat's model via VSCodeLMProvider
  const aiProvider = new VSCodeLMProvider(request.model);
  const engine = new FixEngine({
    config,
    aiProvider,
    workspacePath,
    onProgress: (step: string) => response.progress(step),
  });

  try {
    if (token.isCancellationRequested) return;

    const result = await engine.attemptFix(targetIssue);

    if (result.success && result.fix) {
      response.markdown(`### Fix Applied\n\n`);
      response.markdown(`**Branch:** \`${result.branch}\`\n`);
      response.markdown(`**Confidence:** ${result.fix.confidence}\n`);
      response.markdown(`**Files changed:** ${result.fix.changes.length}\n\n`);

      response.markdown(`#### Analysis\n${result.fix.analysis}\n\n`);

      response.markdown(`#### Changes\n`);
      for (const change of result.fix.changes) {
        response.markdown(
          `- **${change.action}** \`${change.path}\` — ${change.description}\n`,
        );
      }

      if (result.fix.warnings?.length) {
        response.markdown(`\n#### Warnings\n`);
        for (const warning of result.fix.warnings) {
          response.markdown(`- $(warning) ${warning}\n`);
        }
      }

      response.markdown(
        `\nReview the changes on branch \`${result.branch}\` before merging.`,
      );

      // Offer follow-up actions via buttons
      response.button({
        command: "git.openChange",
        title: "View Changes",
      });
    } else {
      response.markdown(
        `### Could not generate a fix\n\n${result.error ?? result.fix?.analysis ?? "Unknown error"}`,
      );
      if (result.fix?.warnings?.length) {
        response.markdown(`\n**Suggestions:**\n`);
        for (const w of result.fix.warnings) {
          response.markdown(`- ${w}\n`);
        }
      }
    }
  } catch (err) {
    response.markdown(`### Error\n\nFix attempt failed: ${err}`);
  }
}

// ---------------------------------------------------------------------------
// /status — Show connector status and configuration
// ---------------------------------------------------------------------------

function handleStatus(
  connectorManager: ConnectorManager,
  config: FixBotConfig,
  response: vscode.ChatResponseStream,
) {
  response.markdown("### FixBot Status\n\n");

  // AI configuration
  const aiConfig = config.ai;
  response.markdown(
    `**AI Provider:** ${aiConfig.provider === "vscode-lm" ? "VS Code Language Model (auto)" : `${aiConfig.provider} (${aiConfig.model})`}\n\n`,
  );

  // Connector status
  if (config.connectors.length === 0) {
    response.markdown(
      "**Connectors:** None configured\n\n" +
        "Add connectors in `.fixbot/config.yml` to start receiving issues. " +
        "Supported: Sentry, Datadog, Jira, GitHub Issues.\n",
    );
    return;
  }

  response.markdown("**Connectors:**\n\n");
  for (const conn of config.connectors) {
    const status = conn.enabled
      ? "$(check) Active"
      : "$(circle-slash) Disabled";
    response.markdown(`- **${conn.name}** (${conn.type}) — ${status}\n`);
  }

  const issues = connectorManager.getAllIssues();
  response.markdown(`\n**Issues tracked:** ${issues.length}\n`);

  // Severity breakdown
  if (issues.length > 0) {
    const counts: Record<string, number> = {};
    for (const issue of issues) {
      counts[issue.severity] = (counts[issue.severity] ?? 0) + 1;
    }
    response.markdown("**By severity:** ");
    const parts = Object.entries(counts)
      .sort(
        ([a], [b]) =>
          ["critical", "high", "medium", "low", "info"].indexOf(a) -
          ["critical", "high", "medium", "low", "info"].indexOf(b),
      )
      .map(([sev, count]) => `${sev}: ${count}`);
    response.markdown(parts.join(", ") + "\n");
  }

  response.markdown(
    "\n**Git config:** branches from `" +
      config.git.baseBranch +
      "` using pattern `" +
      config.git.branchPattern +
      "`\n",
  );
}

// ---------------------------------------------------------------------------
// Default handler — conversational interaction about issues
// ---------------------------------------------------------------------------

async function handleGeneral(
  request: vscode.ChatRequest,
  connectorManager: ConnectorManager,
  config: FixBotConfig,
  response: vscode.ChatResponseStream,
  token: vscode.CancellationToken,
) {
  const issues = connectorManager.getAllIssues();

  // Build context about current issues for the AI
  let issueContext = "";
  if (issues.length > 0) {
    issueContext = "\n\nCurrent tracked issues:\n";
    for (const issue of issues.slice(0, 20)) {
      issueContext += `- [${issue.severity}] ${issue.title} (${issue.source}, ${issue.sourceId})`;
      if (issue.error) {
        issueContext += ` — ${issue.error.type}: ${issue.error.message}`;
      }
      issueContext += "\n";
    }
  } else {
    issueContext =
      "\n\nNo issues are currently tracked. Connectors may not be configured yet.";
  }

  const systemPrompt =
    "You are FixBot, an AI assistant integrated into VS Code that helps developers " +
    "understand and fix errors from their monitoring and ticketing systems. " +
    "You have access to the current list of tracked issues. " +
    "Be concise and helpful. When appropriate, suggest using /fix to attempt an automated fix, " +
    "/list to see all issues, or /status to check connector configuration." +
    issueContext;

  // VS Code LM API has no System role — pass system context as first User message
  const messages = [
    vscode.LanguageModelChatMessage.User(systemPrompt),
    vscode.LanguageModelChatMessage.Assistant(
      "Understood. I have access to the current issue list and can help you with errors and fixes. What would you like to know?",
    ),
    vscode.LanguageModelChatMessage.User(request.prompt),
  ];

  try {
    const chatResponse = await request.model.sendRequest(messages, {}, token);

    for await (const chunk of chatResponse.text) {
      if (token.isCancellationRequested) break;
      response.markdown(chunk);
    }
  } catch (err) {
    if (err instanceof vscode.LanguageModelError) {
      response.markdown(
        `I couldn't process that request: ${err.message}\n\n` +
          "Try one of these commands:\n" +
          "- `@fixbot /list` — see current issues\n" +
          "- `@fixbot /fix <issue>` — attempt a fix\n" +
          "- `@fixbot /status` — check connector status\n",
      );
    } else {
      throw err;
    }
  }
}
