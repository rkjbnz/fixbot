/**
 * Fix Engine
 *
 * The core orchestrator. Takes a normalized issue, gathers context,
 * calls the AI, applies changes to a local branch, and reports back.
 *
 * This is the heart of fixbot.
 */

import { execFileSync } from "node:child_process";
import {
  writeFileSync,
  mkdirSync,
  readFileSync,
  existsSync,
  unlinkSync,
  statSync,
  readdirSync,
} from "node:fs";
import { join, dirname, relative, extname } from "node:path";
import {
  NormalizedIssue,
  AIProvider,
  FixResult,
  FixReport,
  ErrorConnector,
} from "../types/index.js";
import { FixBotConfig } from "../types/config.js";
import { LocalContextBuilder } from "../context/builder.js";

export interface FixEngineOptions {
  config: FixBotConfig;
  aiProvider: AIProvider;
  workspacePath: string;
  logger?: (msg: string) => void;
  onProgress?: (step: string) => void;
}

export interface FixAttemptResult {
  success: boolean;
  branch?: string;
  fix?: FixResult;
  error?: string;
}

export class FixEngine {
  private config: FixBotConfig;
  private ai: AIProvider;
  private contextBuilder: LocalContextBuilder;
  private workspacePath: string;
  private log: (msg: string) => void;
  private onProgress: (step: string) => void;

  constructor(options: FixEngineOptions) {
    this.config = options.config;
    this.ai = options.aiProvider;
    this.workspacePath = options.workspacePath;
    this.log = options.logger ?? console.log;
    this.onProgress = options.onProgress ?? (() => {});
    this.contextBuilder = new LocalContextBuilder(this.config, this.log);
  }

  /**
   * Attempt to fix an issue. This is the main entry point.
   *
   * Flow:
   * 1. Gather code context from the local workspace
   * 2. Read project conventions
   * 3. Call the AI to generate a fix
   * 4. Create a branch and apply changes
   * 5. Run validation (lint, tests) if configured
   * 6. Return the result for developer review
   */
  async attemptFix(issue: NormalizedIssue): Promise<FixAttemptResult> {
    this.log(`[fixbot] Analyzing issue: ${issue.title}`);
    this.log(
      `[fixbot] Source: ${issue.source} | Severity: ${issue.severity} | Category: ${issue.category}`,
    );

    // Log context signals the builder will use
    if (issue.tags?.transaction) {
      this.log(`[fixbot] Transaction: ${issue.tags.transaction}`);
    }
    if (issue.environment?.url) {
      this.log(`[fixbot] URL: ${issue.environment.url}`);
    }
    if (issue.description) {
      this.log(
        `[fixbot] Description: ${issue.description.slice(0, 150)}${issue.description.length > 150 ? "..." : ""}`,
      );
    }

    this.log(`[fixbot] Has stack trace: ${!!issue.error?.stackTrace}`);
    if (issue.error?.stackTrace?.frames?.length) {
      this.log(
        `[fixbot] Stack frames: ${issue.error.stackTrace.frames.length}`,
      );
      const appFrames = issue.error.stackTrace.frames.filter((f) => f.inApp);
      this.log(`[fixbot] In-app frames: ${appFrames.length}`);
      for (const frame of (appFrames.length > 0
        ? appFrames
        : issue.error.stackTrace.frames
      ).slice(0, 5)) {
        this.log(
          `[fixbot]   ${frame.file}:${frame.line} (${frame.function ?? "anonymous"})`,
        );
      }
    }

    // Step 1: Resolve relevant code files
    this.log("[fixbot] Resolving relevant files...");
    this.onProgress("Resolving relevant files...");
    const codeFiles = await this.contextBuilder.resolveFiles(
      issue,
      this.workspacePath,
    );

    if (codeFiles.length === 0) {
      return {
        success: false,
        error:
          "Could not find any relevant code files for this issue. " +
          "Check that the stack trace paths map to your local repository.",
      };
    }

    this.log(`[fixbot] Found ${codeFiles.length} relevant files:`);
    for (const f of codeFiles) {
      this.log(`[fixbot]   - ${f.path}`);
    }

    // Step 2: Get recent git history for context
    const filePaths = codeFiles.map((f) => f.path);
    const recentCommits = await this.contextBuilder.getRecentCommits(
      filePaths,
      this.workspacePath,
      this.config.context.recentCommitCount,
    );

    // Step 3: Read project context file
    const projectContext = this.readProjectContext();

    // Step 4: Call the AI to generate a fix
    this.log("[fixbot] Sending to AI for fix generation...");
    this.onProgress(
      `Generating fix with AI (${codeFiles.length} files in context)...`,
    );
    const fix = await this.ai.generateFix({
      issue,
      codeContext: codeFiles,
      projectContext: projectContext ?? undefined,
      recentCommits,
    });

    if (!fix.success || fix.changes.length === 0) {
      return {
        success: false,
        fix,
        error: fix.analysis || "AI could not generate a fix for this issue.",
      };
    }

    this.log(`[fixbot] Fix generated (confidence: ${fix.confidence})`);
    this.log(`[fixbot] ${fix.changes.length} file(s) to change`);

    if (fix.warnings?.length) {
      for (const warning of fix.warnings) {
        this.log(`[fixbot] ⚠ ${warning}`);
      }
    }

    // Step 5: Create branch and apply changes (no commit — let developer review first)
    const branchName = this.buildBranchName(issue);
    this.log(`[fixbot] Creating branch: ${branchName}`);
    this.onProgress("Applying changes...");

    // Remember current branch so we can recover on failure
    const originalBranch = this.getCurrentBranch();

    try {
      this.createBranch(branchName);
      this.applyChanges(fix);
    } catch (err) {
      // Clean up: switch back to original branch
      this.safeGitCheckout(originalBranch);
      return {
        success: false,
        fix,
        error: `Failed to apply changes: ${err}`,
      };
    }

    return {
      success: true,
      branch: branchName,
      fix,
    };
  }

  /**
   * Build a branch name from the configured pattern.
   */
  private buildBranchName(issue: NormalizedIssue): string {
    const slug = issue.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40);

    return this.config.git.branchPattern
      .replace("{source}", issue.source)
      .replace("{issue_id}", issue.sourceId)
      .replace("{slug}", slug);
  }

  /**
   * Build a commit message from the configured pattern.
   */
  private buildCommitMessage(issue: NormalizedIssue, fix: FixResult): string {
    return (
      this.config.git.commitPattern
        .replace("{source}", issue.source)
        .replace("{issue_id}", issue.sourceId)
        .replace("{title}", issue.title)
        .replace("{source_url}", issue.sourceUrl ?? "N/A") +
      "\n\n" +
      fix.analysis
    );
  }

  /**
   * Create a new branch from the current branch.
   * Branches off HEAD — the developer's currently checked-out branch —
   * so fixes are relative to the code the developer is working on.
   */
  private createBranch(branchName: string): void {
    const opts = { cwd: this.workspacePath, encoding: "utf-8" as const };
    execFileSync("git", ["checkout", "-b", branchName], opts);
  }

  /**
   * Apply the AI-generated changes to the working directory.
   */
  private applyChanges(fix: FixResult): void {
    for (const change of fix.changes) {
      const fullPath = join(this.workspacePath, change.path);

      switch (change.action) {
        case "modify":
        case "create":
          if (change.content !== undefined) {
            mkdirSync(dirname(fullPath), { recursive: true });
            writeFileSync(fullPath, change.content, "utf-8");
            this.log(`[fixbot]   ${change.action}: ${change.path}`);
          }
          break;

        case "delete":
          if (existsSync(fullPath)) {
            unlinkSync(fullPath);
          }
          this.log(`[fixbot]   delete: ${change.path}`);
          break;
      }
    }
  }

  /**
   * Stage and commit the changes.
   */
  private commitChanges(issue: NormalizedIssue, fix: FixResult): void {
    const message = this.buildCommitMessage(issue, fix);
    const opts = { cwd: this.workspacePath, encoding: "utf-8" as const };

    // Stage all changed files
    const filePaths = fix.changes.map((c) => c.path);
    execFileSync("git", ["add", "--", ...filePaths], opts);

    // Commit with the structured message
    execFileSync("git", ["commit", "-m", message], opts);
  }

  /**
   * Read project context from configured paths (files and/or directories).
   * Supports both the legacy `projectContextFile` and the new `projectContextPaths`.
   */
  private readProjectContext(): string | null {
    const { projectContextPaths, projectContextFile } = this.config.context;

    // Resolve effective paths: prefer new array field, fall back to legacy single file
    const paths: string[] = projectContextPaths?.length
      ? projectContextPaths
      : projectContextFile
        ? [projectContextFile]
        : [];

    if (paths.length === 0) return null;

    const sections: string[] = [];

    for (const contextPath of paths) {
      const fullPath = join(this.workspacePath, contextPath);
      if (!existsSync(fullPath)) continue;

      try {
        const stat = statSync(fullPath);
        if (stat.isDirectory()) {
          const dirContent = this.readContextDirectory(fullPath);
          if (dirContent) sections.push(dirContent);
        } else {
          const content = readFileSync(fullPath, "utf-8");
          if (content.trim()) sections.push(content);
        }
      } catch {
        // Skip unreadable paths
      }
    }

    return sections.length > 0 ? sections.join("\n\n---\n\n") : null;
  }

  /**
   * Recursively read all text files from a context directory.
   */
  private readContextDirectory(dirPath: string): string | null {
    const CONTEXT_EXTENSIONS = new Set([
      ".md",
      ".txt",
      ".yml",
      ".yaml",
      ".json",
      ".toml",
    ]);
    const MAX_CONTEXT_FILES = 50;
    const MAX_FILE_SIZE = 100_000; // 100KB per file

    const files = this.walkDirectory(
      dirPath,
      CONTEXT_EXTENSIONS,
      MAX_CONTEXT_FILES,
    );
    if (files.length === 0) return null;

    const parts: string[] = [];
    for (const file of files) {
      try {
        const stat = statSync(file);
        if (stat.size > MAX_FILE_SIZE) continue;
        const content = readFileSync(file, "utf-8");
        if (!content.trim()) continue;
        const relPath = relative(this.workspacePath, file);
        parts.push(`<!-- ${relPath} -->\n${content}`);
      } catch {
        // Skip unreadable files
      }
    }

    return parts.length > 0 ? parts.join("\n\n") : null;
  }

  /**
   * Walk a directory recursively, collecting files with allowed extensions.
   */
  private walkDirectory(
    dir: string,
    extensions: Set<string>,
    limit: number,
  ): string[] {
    const results: string[] = [];

    const walk = (currentDir: string) => {
      if (results.length >= limit) return;

      let entries: string[];
      try {
        entries = readdirSync(currentDir);
      } catch {
        return;
      }

      // Sort for deterministic ordering
      entries.sort();

      for (const entry of entries) {
        if (results.length >= limit) return;
        if (entry.startsWith(".")) continue; // Skip hidden files within context dirs

        const fullPath = join(currentDir, entry);
        try {
          const stat = statSync(fullPath);
          if (stat.isDirectory()) {
            walk(fullPath);
          } else if (extensions.has(extname(entry).toLowerCase())) {
            results.push(fullPath);
          }
        } catch {
          // Skip
        }
      }
    };

    walk(dir);
    return results;
  }

  /**
   * Get the currently checked-out branch name.
   */
  private getCurrentBranch(): string {
    try {
      return execFileSync("git", ["branch", "--show-current"], {
        cwd: this.workspacePath,
        encoding: "utf-8",
      }).trim();
    } catch {
      return "main";
    }
  }

  /**
   * Safely checkout a branch (ignore errors).
   */
  private safeGitCheckout(branch: string): void {
    try {
      execFileSync("git", ["checkout", branch], {
        cwd: this.workspacePath,
        encoding: "utf-8",
      });
    } catch {
      // Ignore
    }
  }
}
