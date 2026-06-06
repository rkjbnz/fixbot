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
   * Prefers Claude models, then falls back to any available model.
   */
  private async selectModel(): Promise<vscode.LanguageModelChat> {
    // Try Claude first (best for code tasks)
    let models = await vscode.lm.selectChatModels({ family: "claude-sonnet" });

    if (models.length === 0) {
      // Try any Claude model
      models = await vscode.lm.selectChatModels({ vendor: "copilot" });
    }

    if (models.length === 0) {
      // Fall back to any available model
      models = await vscode.lm.selectChatModels();
    }

    if (models.length === 0) {
      throw new Error(
        "No language models available in VS Code. " +
          "Install GitHub Copilot or the Claude extension, " +
          "or configure a direct API key in .fixbot/config.yml",
      );
    }

    // Pick the model with the highest maxInputTokens (best for code context)
    const sorted = [...models].sort(
      (a, b) => (b.maxInputTokens ?? 0) - (a.maxInputTokens ?? 0),
    );
    return sorted[0];
  }

  /**
   * Parse the AI response text into a FixResult.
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

      const result: FixResult = JSON.parse(cleaned);

      // Validate the response shape
      if (
        typeof result.success !== "boolean" ||
        !Array.isArray(result.changes)
      ) {
        throw new Error("Invalid response shape");
      }

      return result;
    } catch (parseErr) {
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
}
