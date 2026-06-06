/**
 * Context Builder
 *
 * Resolves relevant code files from the local workspace based on
 * the issue's stack trace, error details, and text search.
 *
 * This is the critical bridge between an error report and the
 * code the AI needs to see to generate a fix.
 */

import { execSync, execFileSync } from "node:child_process";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, extname, basename } from "node:path";
import { minimatch } from "minimatch";
import {
  NormalizedIssue,
  CodeFile,
  CommitInfo,
  ContextBuilder,
  StackFrame,
} from "../types/index.js";
import { FixBotConfig } from "../types/config.js";

const LANGUAGE_MAP: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".py": "python",
  ".rb": "ruby",
  ".go": "go",
  ".rs": "rust",
  ".java": "java",
  ".cs": "csharp",
  ".php": "php",
  ".swift": "swift",
  ".kt": "kotlin",
  ".vue": "vue",
  ".svelte": "svelte",
};

export class LocalContextBuilder implements ContextBuilder {
  private log: (msg: string) => void;

  constructor(
    private config: FixBotConfig,
    logger?: (msg: string) => void,
  ) {
    this.log = logger ?? console.log;
  }

  /**
   * Main entry point: given an issue, find the relevant code files
   * in the local workspace.
   */
  async resolveFiles(
    issue: NormalizedIssue,
    workspacePath: string,
  ): Promise<CodeFile[]> {
    const candidates = new Map<string, number>(); // path → relevance score

    // Strategy 1: Stack trace frames (highest signal)
    if (issue.error?.stackTrace) {
      const stackFiles = this.resolveFromStackTrace(
        issue.error.stackTrace.frames,
        workspacePath,
      );
      for (const [path, score] of stackFiles) {
        candidates.set(path, (candidates.get(path) ?? 0) + score);
      }
      if (stackFiles.size > 0) {
        this.log(`[fixbot] Stack trace resolved ${stackFiles.size} file(s)`);
      }
    }

    // Strategy 2: Transaction/endpoint context (high signal for performance issues)
    const transactionFiles = this.resolveFromTransaction(issue, workspacePath);
    for (const [path, score] of transactionFiles) {
      candidates.set(path, (candidates.get(path) ?? 0) + score);
    }
    if (transactionFiles.size > 0) {
      this.log(
        `[fixbot] Transaction/SQL context resolved ${transactionFiles.size} file(s)`,
      );
    }

    // Strategy 3: Text search for keywords from the error
    const searchTerms = this.extractSearchTerms(issue);
    if (searchTerms.length > 0) {
      this.log(`[fixbot] Search terms: ${searchTerms.slice(0, 10).join(", ")}`);
      const grepFiles = this.resolveFromGrep(searchTerms, workspacePath);
      for (const [path, score] of grepFiles) {
        candidates.set(path, (candidates.get(path) ?? 0) + score);
      }
    }

    // Strategy 4: Related files (tests, interfaces, imports)
    const topFiles = [...candidates.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([path]) => path);

    for (const file of topFiles) {
      const related = this.findRelatedFiles(file, workspacePath);
      for (const [path, score] of related) {
        if (!candidates.has(path)) {
          candidates.set(path, score);
        }
      }
    }

    // Filter excluded patterns and sort by relevance
    const excludePatterns = this.config.context.excludePatterns;
    const ranked = [...candidates.entries()]
      .filter(([path]) => !this.isExcluded(path, excludePatterns))
      .sort((a, b) => b[1] - a[1])
      .slice(0, this.config.context.maxFiles);

    // Read file contents
    return ranked
      .map(([filePath]) => this.readCodeFile(filePath, workspacePath))
      .filter((f): f is CodeFile => f !== null);
  }

  /**
   * Resolve files from stack trace frames.
   */
  private resolveFromStackTrace(
    frames: StackFrame[],
    workspacePath: string,
  ): Map<string, number> {
    const results = new Map<string, number>();

    // In-app frames are worth more; top-of-stack is worth more
    const appFrames = frames.filter((f) => f.inApp);
    const framesToProcess = appFrames.length > 0 ? appFrames : frames;

    framesToProcess.forEach((frame, index) => {
      const resolvedPath = this.resolveFramePath(frame.file, workspacePath);
      if (resolvedPath && existsSync(resolvedPath)) {
        // Higher score for frames closer to the top of the stack
        const positionScore = framesToProcess.length - index;
        results.set(
          resolvedPath,
          (results.get(resolvedPath) ?? 0) + positionScore * 10,
        );
      }
    });

    return results;
  }

  /**
   * Map a stack trace file path to a local workspace path.
   * Handles various path formats from different runtimes.
   */
  private resolveFramePath(
    framePath: string,
    workspacePath: string,
  ): string | null {
    // Skip obvious library/gem paths
    if (/\/gems\/|\/node_modules\/|\/vendor\/bundle\//.test(framePath)) {
      return null;
    }

    // Try direct path first
    const direct = join(workspacePath, framePath);
    if (existsSync(direct)) return direct;

    // Strip common prefixes (Docker paths, build paths, etc.)
    const prefixPatterns = [
      /^\/app\//, // Docker default workdir
      /^\/src\//,
      /^\/build\//,
      /^\/var\/task\//, // AWS Lambda
      /^\/opt\/nodejs\//, // AWS Lambda layers
      /^\/home\/\w+\//, // Home directory paths
      /^.*\/releases\/\d+\//, // Capistrano deployment paths
    ];

    for (const pattern of prefixPatterns) {
      if (pattern.test(framePath)) {
        const stripped = framePath.replace(pattern, "");
        const resolved = join(workspacePath, stripped);
        if (existsSync(resolved)) return resolved;

        // Also try under src/
        const withSrc = join(workspacePath, "src", stripped);
        if (existsSync(withSrc)) return withSrc;
      }
    }

    // For absolute paths not matching prefixes, try stripping to find relative portion
    if (framePath.startsWith("/")) {
      // Try progressively shorter suffixes of the path
      const parts = framePath.split("/").filter(Boolean);
      for (let i = 1; i < parts.length; i++) {
        const suffix = parts.slice(i).join("/");
        const resolved = join(workspacePath, suffix);
        if (existsSync(resolved)) return resolved;
      }
    }

    // Try fuzzy matching: search for a file with the same name
    const fileName = basename(framePath);
    if (!fileName || fileName === framePath) return null;

    try {
      const found = execFileSync(
        "find",
        [
          workspacePath,
          "-name",
          fileName,
          "-not",
          "-path",
          "*/node_modules/*",
          "-not",
          "-path",
          "*/.git/*",
          "-not",
          "-path",
          "*/vendor/*",
        ],
        { encoding: "utf-8", timeout: 5000 },
      ).trim();

      if (found) {
        const matches = found.split("\n").filter(Boolean).slice(0, 3);
        return matches[0] ?? null;
      }
    } catch {
      // find command failed, skip
    }

    return null;
  }

  /**
   * Resolve files from transaction/endpoint context and SQL patterns.
   * Critical for performance issues (N+1 queries) where the transaction
   * tells us WHERE the issue occurs and the SQL tells us WHAT models.
   */
  private resolveFromTransaction(
    issue: NormalizedIssue,
    workspacePath: string,
  ): Map<string, number> {
    const results = new Map<string, number>();

    // Extract transaction name from tags (e.g., "GraphqlController#execute")
    const transaction =
      issue.tags?.transaction ?? issue.tags?.["transaction.name"] ?? "";
    const description = issue.description ?? "";

    // --- Parse the transaction to find the entry point ---
    if (transaction) {
      // Rails-style: "SomeController#action"
      const railsMatch = transaction.match(/([A-Z][a-zA-Z]+Controller)#(\w+)/);
      if (railsMatch) {
        const controllerName = railsMatch[1];
        // Convert CamelCase to snake_case for file lookup
        const snakeName = controllerName
          .replace(/([A-Z])/g, "_$1")
          .toLowerCase()
          .replace(/^_/, "");
        this.findFilesByName(snakeName + ".rb", workspacePath, results, 15);
      }

      // Generic: extract class names and action names
      const classNames = transaction.match(/[A-Z][a-zA-Z]+/g);
      if (classNames) {
        for (const cls of classNames) {
          const snakeName = cls
            .replace(/([A-Z])/g, "_$1")
            .toLowerCase()
            .replace(/^_/, "");
          // Search for files with this name or containing this class
          this.findFilesByName(snakeName + ".rb", workspacePath, results, 8);
          this.findFilesByName(snakeName + ".ts", workspacePath, results, 8);
          this.findFilesByName(snakeName + ".py", workspacePath, results, 8);
        }
      }
    }

    // --- For N+1/performance issues, extract table names from SQL ---
    const isPerformanceIssue =
      issue.category === "performance" ||
      /N\+1|n\+1|slow.query/i.test(issue.title);

    if (isPerformanceIssue || /SELECT|INSERT|UPDATE|FROM/i.test(description)) {
      // Extract table names from SQL (FROM `table`, JOIN `table`, etc.)
      const tablePattern = /(?:FROM|JOIN|INTO|UPDATE)\s+[`"']?(\w+)[`"']?/gi;
      const tables = new Set<string>();
      let match: RegExpExecArray | null;
      while ((match = tablePattern.exec(description)) !== null) {
        tables.add(match[1]);
      }

      for (const table of tables) {
        // Convert table name to likely model file (e.g., "employees" → "employee")
        const singular = table.replace(/s$/, "");
        // Look for model files
        this.findFilesByName(singular + ".rb", workspacePath, results, 12);
        this.findFilesByName(singular + ".ts", workspacePath, results, 12);
        this.findFilesByName(singular + ".py", workspacePath, results, 12);

        // Also search for files that eagerly load this association
        // (includes, preload, eager_load in Ruby; .include() in TypeScript)
        try {
          const output = execFileSync(
            "git",
            [
              "grep",
              "-l",
              `includes.*:${singular}\\|preload.*:${singular}\\|eager_load.*:${singular}`,
              "--",
              "*.rb",
            ],
            { cwd: workspacePath, encoding: "utf-8", timeout: 5000 },
          ).trim();
          if (output) {
            for (const file of output.split("\n").slice(0, 10)) {
              const fullPath = join(workspacePath, file);
              results.set(fullPath, (results.get(fullPath) ?? 0) + 10);
            }
          }
        } catch {
          // Not found
        }

        // Find files that reference this model/table (resolvers, serializers, etc.)
        try {
          const output = execFileSync(
            "git",
            ["grep", "-rl", singular, "--", "*.rb", "*.ts", "*.py"],
            { cwd: workspacePath, encoding: "utf-8", timeout: 5000 },
          ).trim();
          if (output) {
            for (const file of output.split("\n").slice(0, 10)) {
              const fullPath = join(workspacePath, file);
              results.set(fullPath, (results.get(fullPath) ?? 0) + 5);
            }
          }
        } catch {
          // Not found
        }
      }
    }

    // --- Use the endpoint URL if available ---
    if (issue.environment?.url) {
      // Extract route segments to find controllers
      const routeParts = issue.environment.url
        .replace(/^https?:\/\/[^/]+/, "")
        .split("/")
        .filter((p) => p && !p.match(/^\d+$/));
      for (const part of routeParts.slice(0, 3)) {
        try {
          const output = execFileSync(
            "git",
            ["grep", "-rl", part, "--", "*.rb", "*.ts", "*.py"],
            { cwd: workspacePath, encoding: "utf-8", timeout: 5000 },
          ).trim();
          if (output) {
            for (const file of output.split("\n").slice(0, 5)) {
              const fullPath = join(workspacePath, file);
              results.set(fullPath, (results.get(fullPath) ?? 0) + 3);
            }
          }
        } catch {
          // Not found
        }
      }
    }

    return results;
  }

  /**
   * Find files by filename pattern, adding them to results with the given score.
   */
  private findFilesByName(
    fileName: string,
    workspacePath: string,
    results: Map<string, number>,
    score: number,
  ): void {
    try {
      const found = execFileSync(
        "find",
        [
          workspacePath,
          "-name",
          fileName,
          "-not",
          "-path",
          "*/node_modules/*",
          "-not",
          "-path",
          "*/.git/*",
          "-not",
          "-path",
          "*/vendor/*",
        ],
        { encoding: "utf-8", timeout: 5000 },
      ).trim();
      if (found) {
        for (const file of found.split("\n").filter(Boolean).slice(0, 5)) {
          results.set(file, (results.get(file) ?? 0) + score);
        }
      }
    } catch {
      // find command failed
    }
  }

  /**
   * Extract search terms from the issue for grep-based file discovery.
   */
  private extractSearchTerms(issue: NormalizedIssue): string[] {
    const terms: string[] = [];

    // Error type and message often contain class/function names
    if (issue.error?.type) {
      // For Ruby-style namespaced errors like ActionDispatch::MissingController
      const parts = issue.error.type.split("::");
      terms.push(...parts);
    }

    if (issue.error?.message) {
      // Extract identifiers from error message (CamelCase, snake_case, Ruby::Namespaced)
      const identifiers = issue.error.message.match(
        /\b[A-Z][a-zA-Z0-9]+(?:::[A-Z][a-zA-Z0-9]+)*(?:\.[a-z_][a-z0-9_]*)?/g,
      );
      if (identifiers) {
        // Also split Ruby namespaced identifiers
        for (const id of identifiers.slice(0, 8)) {
          terms.push(id);
          if (id.includes("::")) {
            terms.push(...id.split("::"));
          }
        }
      }

      // Extract snake_case identifiers (common in Ruby/Python)
      const snakeCase = issue.error.message.match(
        /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+/g,
      );
      if (snakeCase) {
        terms.push(...snakeCase.slice(0, 5));
      }
    }

    // For performance issues / N+1 queries: extract from transaction and SQL
    const transaction = issue.tags?.transaction ?? "";
    if (transaction) {
      // Extract class/module names from transaction (e.g., "GraphqlController#execute")
      const classNames = transaction.match(/[A-Z][a-zA-Z]+/g);
      if (classNames) {
        terms.push(...classNames);
      }
    }

    // Extract from Sentry performance metadata (e.g., graphql_field, action)
    const description = issue.description ?? "";
    if (/current_graphql_field='([^']+)'/.test(description)) {
      const gqlField = description.match(
        /current_graphql_field='([^']+)'/,
      )?.[1];
      if (gqlField) {
        terms.push(gqlField);
        // Convert camelCase GraphQL field to snake_case for Ruby
        const snaked = gqlField
          .replace(/([A-Z])/g, "_$1")
          .toLowerCase()
          .replace(/^_/, "");
        terms.push(snaked);
      }
    }

    // Extract model/table hints from SQL in description
    if (/SELECT|FROM|WHERE/i.test(description)) {
      const tablePattern = /(?:FROM|JOIN)\s+[`"']?(\w+)[`"']?/gi;
      let match: RegExpExecArray | null;
      while ((match = tablePattern.exec(description)) !== null) {
        const table = match[1];
        terms.push(table);
        // Singular form for model name
        terms.push(table.replace(/s$/, ""));
      }

      // Extract column-based hints (e.g., "`job_schedule_segments`.`job_id`" → job, job_schedule_segment)
      const colPattern = /[`"'](\w+)[`"']\.\s*[`"'](\w+)[`"']/g;
      while ((match = colPattern.exec(description)) !== null) {
        const table = match[1];
        if (!terms.includes(table)) {
          terms.push(table);
          terms.push(table.replace(/s$/, ""));
        }
      }
    }

    // For user-reported issues, extract potential code identifiers from title/description
    if (issue.category === "user-reported") {
      const text = `${issue.title} ${issue.description}`;
      // Look for things that look like feature names, routes, components
      const features = text.match(
        /\b(?:\/[a-z][a-z0-9/-]+|[A-Z][a-zA-Z]+(?:Page|Component|Service|Controller|Handler|Route))\b/g,
      );
      if (features) {
        terms.push(...features.slice(0, 5));
      }
    }

    // Service name from environment
    if (issue.environment?.service) {
      terms.push(issue.environment.service);
    }

    return [...new Set(terms)]; // Deduplicate
  }

  /**
   * Search the workspace using grep for files containing relevant terms.
   */
  private resolveFromGrep(
    terms: string[],
    workspacePath: string,
  ): Map<string, number> {
    const results = new Map<string, number>();

    for (const term of terms) {
      try {
        const output = execFileSync(
          "git",
          [
            "grep",
            "-l",
            term,
            "--",
            "*.ts",
            "*.js",
            "*.py",
            "*.go",
            "*.java",
            "*.rb",
            "*.rs",
            "*.php",
            "*.ex",
            "*.exs",
            "*.erb",
            "*.vue",
            "*.svelte",
          ],
          { cwd: workspacePath, encoding: "utf-8", timeout: 10000 },
        ).trim();

        if (output) {
          for (const file of output.split("\n").slice(0, 10)) {
            const fullPath = join(workspacePath, file);
            results.set(fullPath, (results.get(fullPath) ?? 0) + 3);
          }
        }
      } catch {
        // git grep failed (not a git repo or term not found)
      }
    }

    return results;
  }

  /**
   * Find files related to a given file:
   * - Test file for the source (or source for the test)
   * - Files that import this file
   * - Interface/type files
   */
  private findRelatedFiles(
    filePath: string,
    workspacePath: string,
  ): Map<string, number> {
    const results = new Map<string, number>();
    const relPath = relative(workspacePath, filePath);
    const ext = extname(filePath);
    const base = basename(filePath, ext);

    // Look for test file
    const testPatterns = [
      `${base}.test${ext}`,
      `${base}.spec${ext}`,
      `__tests__/${base}${ext}`,
    ];

    for (const pattern of testPatterns) {
      const testPath = join(filePath, "..", pattern);
      if (existsSync(testPath)) {
        results.set(testPath, 2);
        break;
      }
    }

    // Look for files that import this module
    try {
      const importPattern = basename(relPath.replace(ext, ""));
      const importers = execFileSync(
        "git",
        ["grep", "-l", `from.*${importPattern}`, "--", "*.ts", "*.js"],
        { cwd: workspacePath, encoding: "utf-8", timeout: 5000 },
      ).trim();

      if (importers) {
        for (const file of importers.split("\n").slice(0, 5)) {
          const fullPath = join(workspacePath, file);
          if (fullPath !== filePath) {
            results.set(fullPath, 2);
          }
        }
      }
    } catch {
      // grep failed
    }

    return results;
  }

  /**
   * Read a code file with truncation if needed.
   */
  private readCodeFile(
    filePath: string,
    workspacePath: string,
  ): CodeFile | null {
    try {
      const content = readFileSync(filePath, "utf-8");
      const lines = content.split("\n");
      const maxLines = this.config.context.maxLinesPerFile;

      const truncated =
        lines.length > maxLines
          ? lines.slice(0, maxLines).join("\n") +
            `\n\n// ... truncated (${lines.length - maxLines} more lines)`
          : content;

      const ext = extname(filePath);
      return {
        path: relative(workspacePath, filePath),
        content: truncated,
        language: LANGUAGE_MAP[ext] ?? ext.slice(1),
      };
    } catch {
      return null;
    }
  }

  /**
   * Check if a file path matches any exclude patterns.
   */
  private isExcluded(filePath: string, patterns: string[]): boolean {
    return patterns.some((pattern) => minimatch(filePath, pattern));
  }

  /**
   * Get recent git commits affecting the given files.
   */
  async getRecentCommits(
    files: string[],
    workspacePath: string,
    limit = 10,
  ): Promise<CommitInfo[]> {
    try {
      const format = "--format=%H|||%s|||%an|||%aI|||%d";

      const output = execFileSync(
        "git",
        ["log", `-n`, `${limit}`, format, "--", ...files],
        { cwd: workspacePath, encoding: "utf-8", timeout: 10000 },
      ).trim();

      if (!output) return [];

      return output.split("\n").map((line) => {
        const [sha, message, author, date] = line.split("|||");
        return {
          sha: sha.trim(),
          message: message.trim(),
          author: author.trim(),
          date: date.trim(),
          filesChanged: [], // Could be populated with git show --stat
        };
      });
    } catch {
      return [];
    }
  }
}
