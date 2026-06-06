/**
 * Prompt Builder
 *
 * Constructs structured prompts for the AI provider from
 * the normalized issue and code context.
 */

import {
  NormalizedIssue,
  CodeFile,
  CommitInfo,
  FixRequest,
} from "../types/index.js";

/**
 * Build the system prompt that sets up the AI as a code-fixing agent.
 */
export function buildSystemPrompt(projectContext?: string): string {
  let prompt = `You are FixBot, an expert software engineer that analyzes errors and bug reports, then produces precise code fixes.

## Your Task
Given an error report or bug ticket and the relevant source code, you must:
1. Analyze the root cause of the issue
2. Identify which file(s) need to change
3. Produce the minimal, correct fix
4. Explain your reasoning

## Rules
- Make the MINIMUM changes necessary to fix the issue. Do not refactor unrelated code.
- Preserve existing code style, naming conventions, and patterns.
- If the fix requires a new dependency, mention it in warnings but do not add it.
- If you are not confident in the fix, say so. A low-confidence fix with clear warnings is better than a wrong fix.
- Include a regression test if a test file exists for the affected code.
- Never remove or weaken existing error handling, logging, or validation.

## Response Format
Respond with a JSON object matching this schema:
{
  "success": boolean,
  "analysis": "string — explanation of root cause and what the fix does",
  "changes": [
    {
      "path": "string — relative file path",
      "action": "modify" | "create" | "delete",
      "content": "string — full new file content (for modify/create)",
      "description": "string — what changed in this file"
    }
  ],
  "confidence": "high" | "medium" | "low",
  "commitMessage": "string — conventional commit message",
  "warnings": ["string — any caveats or things the developer should check"]
}

If you cannot produce a fix, return:
{
  "success": false,
  "analysis": "string — explain why a fix couldn't be generated",
  "changes": [],
  "confidence": "low",
  "commitMessage": "",
  "warnings": ["string — suggestions for the developer"]
}

Respond ONLY with the JSON object. No markdown fences, no preamble.`;

  if (projectContext) {
    prompt += `\n\n## Project Context\nThe team has provided these conventions and architecture notes:\n\n${projectContext}`;
  }

  return prompt;
}

/**
 * Build the user message that describes the issue and provides code context.
 */
export function buildUserPrompt(request: FixRequest): string {
  const { issue, codeContext, recentCommits } = request;

  let prompt = "## Issue\n\n";

  // Issue metadata
  prompt += `**Source:** ${issue.source}\n`;
  prompt += `**Severity:** ${issue.severity}\n`;
  prompt += `**Category:** ${issue.category}\n`;
  prompt += `**Title:** ${issue.title}\n\n`;

  if (issue.description) {
    prompt += `**Description:**\n${issue.description}\n\n`;
  }

  // Error details
  if (issue.error) {
    prompt += "## Error Details\n\n";
    prompt += `**Type:** ${issue.error.type}\n`;
    prompt += `**Message:** ${issue.error.message}\n\n`;

    if (issue.error.stackTrace?.raw) {
      prompt += "**Stack Trace:**\n```\n";
      prompt += issue.error.stackTrace.raw;
      prompt += "\n```\n\n";
    } else if (issue.error.stackTrace?.frames.length) {
      prompt += "**Stack Trace (parsed):**\n```\n";
      for (const frame of issue.error.stackTrace.frames) {
        const loc = frame.line
          ? `:${frame.line}${frame.column ? `:${frame.column}` : ""}`
          : "";
        prompt += `  at ${frame.function ?? "<anonymous>"} (${frame.file}${loc})${frame.inApp ? " [app]" : ""}\n`;
      }
      prompt += "```\n\n";
    }
  }

  // Breadcrumbs
  if (issue.breadcrumbs?.length) {
    prompt += "## Recent Activity (breadcrumbs)\n\n";
    const recent = issue.breadcrumbs.slice(-10); // Last 10
    for (const bc of recent) {
      prompt += `- [${bc.level}] ${bc.category}: ${bc.message}\n`;
    }
    prompt += "\n";
  }

  // Occurrence data
  if (issue.occurrences || issue.affectedUsers) {
    prompt += "## Impact\n\n";
    if (issue.occurrences) prompt += `**Occurrences:** ${issue.occurrences}\n`;
    if (issue.affectedUsers)
      prompt += `**Affected users:** ${issue.affectedUsers}\n`;
    if (issue.firstSeen) prompt += `**First seen:** ${issue.firstSeen}\n`;
    if (issue.lastSeen) prompt += `**Last seen:** ${issue.lastSeen}\n`;
    prompt += "\n";
  }

  // Environment
  if (issue.environment) {
    prompt += "## Environment\n\n";
    const env = issue.environment;
    if (env.service) prompt += `**Service:** ${env.service}\n`;
    if (env.environment) prompt += `**Environment:** ${env.environment}\n`;
    if (env.release) prompt += `**Release:** ${env.release}\n`;
    if (env.runtime) prompt += `**Runtime:** ${env.runtime}\n`;
    if (env.url) prompt += `**URL:** ${env.url}\n`;
    prompt += "\n";
  }

  // Tags (transaction, endpoint context)
  if (issue.tags && Object.keys(issue.tags).length > 0) {
    const relevantTags = Object.entries(issue.tags).filter(([key]) =>
      /transaction|endpoint|controller|action|graphql|route|handler/i.test(key),
    );
    if (relevantTags.length > 0) {
      prompt += "## Request Context\n\n";
      for (const [key, value] of relevantTags) {
        prompt += `**${key}:** ${value}\n`;
      }
      prompt += "\n";
    }
  }

  // Code context
  prompt += "## Relevant Source Files\n\n";
  for (const file of codeContext) {
    prompt += `### ${file.path}\n`;
    prompt += `\`\`\`${file.language}\n`;
    prompt += file.content;
    prompt += "\n```\n\n";
  }

  // Recent commits
  if (recentCommits?.length) {
    prompt += "## Recent Commits (for context)\n\n";
    for (const commit of recentCommits.slice(0, 5)) {
      prompt += `- \`${commit.sha.slice(0, 8)}\` ${commit.message} (${commit.author}, ${commit.date})\n`;
    }
    prompt += "\n";
  }

  prompt += "## Instructions\n\n";
  prompt += "Analyze the issue above and produce a fix. ";
  prompt +=
    "Return ONLY a JSON object matching the schema described in your system prompt.";

  return prompt;
}
