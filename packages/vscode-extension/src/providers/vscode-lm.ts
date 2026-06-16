/**
 * VS Code Language Model Provider
 *
 * Uses VS Code's built-in Language Model API (vscode.lm) to leverage
 * whatever AI models the developer already has installed — Copilot,
 * Claude extension, etc. No separate API key needed.
 *
 * This is the preferred provider when running inside VS Code.
 * Falls back to direct API providers only if vscode.lm is unavailable.
 */

import * as vscode from "vscode";
import type { AIProvider, FixRequest, FixResult } from "@fixbot/core";
import { buildSystemPrompt, buildUserPrompt } from "@fixbot/core";

export class VSCodeLMProvider implements AIProvider {
  readonly name = "vscode-lm";
  private model?: vscode.LanguageModelChat;
  private logger?: (msg: string) => void;
  private streamChannel?: vscode.OutputChannel;

  /**
   * @param model - Optional pre-selected model (e.g., from chat participant's request.model).
   *                If not provided, the best available model is discovered automatically.
   * @param logger - Optional logger for streaming progress visibility.
   * @param streamChannel - Optional output channel for live AI response streaming.
   */
  constructor(
    model?: vscode.LanguageModelChat,
    logger?: (msg: string) => void,
    streamChannel?: vscode.OutputChannel,
  ) {
    this.model = model;
    this.logger = logger;
    this.streamChannel = streamChannel;
  }

  async generateFix(request: FixRequest): Promise<FixResult> {
    const model = this.model ?? (await this.selectModel());

    const systemPrompt = buildSystemPrompt(request.projectContext);
    const userPrompt = buildUserPrompt(request);

    // VS Code LM API has no System role — pass system instructions as
    // the first User message, then the actual user prompt as a second.
    const messages = [
      vscode.LanguageModelChatMessage.User(systemPrompt),
      vscode.LanguageModelChatMessage.Assistant(
        "Understood. I will analyze the issue and respond with a JSON fix object.",
      ),
      vscode.LanguageModelChatMessage.User(userPrompt),
    ];

    let fullText = "";

    try {
      const cancellation = new vscode.CancellationTokenSource();
      // 3-minute timeout for AI generation
      const timeout = setTimeout(() => cancellation.cancel(), 180_000);

      this.logger?.(`[fixbot] Using model: ${model.name ?? model.id}`);

      const response = await model.sendRequest(
        messages,
        {
          modelOptions: {
            temperature: 0.2,
          },
        },
        cancellation.token,
      );

      let chunkCount = 0;
      if (this.streamChannel) {
        this.streamChannel.clear();
        this.streamChannel.show(true); // Show but don't steal focus
        this.streamChannel.appendLine(
          `── AI Fix Generation (${model.name ?? model.id}) ──\n`,
        );
      }
      for await (const chunk of response.text) {
        fullText += chunk;
        chunkCount++;
        // Stream to the live output channel
        if (this.streamChannel) {
          this.streamChannel.append(chunk);
        }
        // Log progress periodically to main output
        if (chunkCount === 1) {
          this.logger?.(`[fixbot] AI response streaming...`);
        } else if (chunkCount % 20 === 0) {
          this.logger?.(
            `[fixbot] AI generating... (${(fullText.length / 1024).toFixed(1)}KB received)`,
          );
        }
      }

      this.logger?.(
        `[fixbot] AI response complete (${(fullText.length / 1024).toFixed(1)}KB, ${chunkCount} chunks)`,
      );
      clearTimeout(timeout);
    } catch (err) {
      if (err instanceof vscode.LanguageModelError) {
        if (err.code === vscode.LanguageModelError.NoPermissions.name) {
          throw new Error(
            "FixBot does not have permission to use the language model. " +
              "Please approve the permission request and try again.",
          );
        }
        if (err.code === vscode.LanguageModelError.Blocked.name) {
          throw new Error(
            "The language model blocked this request. " +
              "The content may have triggered a safety filter.",
          );
        }
        if (err.code === vscode.LanguageModelError.NotFound.name) {
          throw new Error(
            "No language model found. Install GitHub Copilot or Claude extension.",
          );
        }
      }
      throw err;
    }

    return this.parseResponse(fullText);
  }

  /**
   * Discover the best available language model.
   * Strongly prefers Claude models for structured JSON output reliability.
   */
  private async selectModel(): Promise<vscode.LanguageModelChat> {
    const claudeFamilies = [
      "claude-sonnet",
      "claude-opus",
      "claude-haiku",
    ];

    // Try each Claude family in preference order
    for (const family of claudeFamilies) {
      const models = await vscode.lm.selectChatModels({ family });
      if (models.length > 0) {
        return this.pickBest(models);
      }
    }

    // Try Claude by vendor name (covers extensions that register differently)
    const byVendor = await vscode.lm.selectChatModels({ vendor: "anthropic" });
    if (byVendor.length > 0) {
      return this.pickBest(byVendor);
    }

    // Search all models for anything with "claude" in the id/name
    const allModels = await vscode.lm.selectChatModels();
    const claudeModels = allModels.filter(
      (m) =>
        m.id.toLowerCase().includes("claude") ||
        (m.name ?? "").toLowerCase().includes("claude"),
    );
    if (claudeModels.length > 0) {
      return this.pickBest(claudeModels);
    }

    // Fall back to Copilot models (GPT-based, reasonable at structured output)
    const copilotModels = allModels.filter(
      (m) =>
        m.id.toLowerCase().includes("gpt") ||
        (m.vendor ?? "").toLowerCase() === "copilot",
    );
    if (copilotModels.length > 0) {
      this.logger?.(
        `[fixbot] No Claude model found — falling back to Copilot. ` +
          `For best results, install the Claude extension or configure ` +
          `a direct API key in .fixbot/config.yml`,
      );
      return this.pickBest(copilotModels);
    }

    // Last resort: any model
    if (allModels.length > 0) {
      const picked = this.pickBest(allModels);
      this.logger?.(
        `[fixbot] Warning: using "${picked.name ?? picked.id}" which may not ` +
          `produce reliable structured JSON. Consider installing the Claude ` +
          `extension or configuring a direct API provider in .fixbot/config.yml`,
      );
      return picked;
    }

    throw new Error(
      "No language models available in VS Code. " +
        "Install GitHub Copilot or the Claude extension, " +
        "or configure a direct API key in .fixbot/config.yml",
    );
  }

  private pickBest(models: vscode.LanguageModelChat[]): vscode.LanguageModelChat {
    const sorted = [...models].sort(
      (a, b) => (b.maxInputTokens ?? 0) - (a.maxInputTokens ?? 0),
    );
    return sorted[0];
  }

  /**
   * Parse the AI response text into a FixResult.
   * Handles non-standard response shapes from models that don't follow
   * the prompt's JSON schema exactly.
   */
  private parseResponse(text: string): FixResult {
    if (!text.trim()) {
      return {
        success: false,
        analysis: "AI returned an empty response.",
        changes: [],
        confidence: "low",
        commitMessage: "",
        warnings: [
          "The AI did not produce any output. Try again or adjust the context.",
        ],
      };
    }

    try {
      // Strip markdown fences if present
      const cleaned = text
        .replace(/^```json\s*\n?/, "")
        .replace(/\n?```\s*$/, "")
        .trim();

      const raw = JSON.parse(cleaned);

      return this.normalizeResponse(raw);
    } catch (parseErr) {
      // Try to extract JSON from mixed text (some models add preamble)
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          const raw = JSON.parse(jsonMatch[0]);
          return this.normalizeResponse(raw);
        } catch {
          // Fall through to error
        }
      }

      return {
        success: false,
        analysis: `Failed to parse AI response: ${parseErr}. Raw output: ${text.slice(0, 500)}`,
        changes: [],
        confidence: "low",
        commitMessage: "",
        warnings: [
          "The AI response was not valid JSON. This may indicate the prompt needs adjustment.",
        ],
      };
    }
  }

  /**
   * Normalize a parsed JSON object into a FixResult, handling alternative
   * field names that different models may use.
   */
  private normalizeResponse(raw: any): FixResult {
    // Already valid shape
    if (typeof raw.success === "boolean" && Array.isArray(raw.changes)) {
      return raw as FixResult;
    }

    // Normalize alternative shapes: some models return
    // { summary, root_cause, changes, ... } without success/analysis
    const hasChanges = Array.isArray(raw.changes) && raw.changes.length > 0;

    const analysis =
      raw.analysis ??
      ([raw.summary, raw.root_cause].filter(Boolean).join("\n\n") ||
      "No analysis provided.");

    const confidence =
      raw.confidence === "high" || raw.confidence === "medium" || raw.confidence === "low"
        ? raw.confidence
        : hasChanges ? "medium" : "low";

    const commitMessage =
      raw.commitMessage ?? raw.commit_message ?? "";

    const warnings: string[] = raw.warnings ?? [];
    if (typeof raw.success !== "boolean") {
      warnings.push(
        "The AI response used a non-standard format and was normalized automatically. Review carefully.",
      );
    }

    const changes = hasChanges
      ? raw.changes.map((c: any) => ({
          path: c.path ?? c.file ?? "",
          action: c.action ?? (c.content !== undefined ? "modify" : "delete"),
          content: c.content,
          description: c.description ?? c.summary ?? c.reason ?? "",
        }))
      : [];

    return {
      success: typeof raw.success === "boolean" ? raw.success : hasChanges,
      analysis,
      changes,
      confidence,
      commitMessage,
      warnings,
    };
  }
}
