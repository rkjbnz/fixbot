/**
 * Anthropic AI Provider
 *
 * Implements the AIProvider interface using the Anthropic Messages API.
 * This is the default provider for fixbot.
 */

import { AIProvider, FixRequest, FixResult } from '../types/index.js';
import { AIConfig } from '../types/config.js';
import { buildSystemPrompt, buildUserPrompt } from '../prompts/builder.js';
import { resolveEnvVar } from '../env.js';

export class AnthropicProvider implements AIProvider {
  readonly name = 'anthropic';
  private apiKey: string;
  private model: string;
  private maxTokens: number;
  private temperature: number;
  private baseUrl: string;

  constructor(config: AIConfig) {
    this.apiKey = resolveEnvVar(config.apiKey);
    this.model = config.model;
    this.maxTokens = config.maxTokens ?? 8192;
    this.temperature = config.temperature ?? 0.2;
    this.baseUrl = config.baseUrl ?? 'https://api.anthropic.com';
  }

  async generateFix(request: FixRequest): Promise<FixResult> {
    const systemPrompt = buildSystemPrompt(request.projectContext);
    const userPrompt = buildUserPrompt(request);

    const response = await fetch(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: this.maxTokens,
        temperature: this.temperature,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
      }),
    });

    if (!response.ok) {
      const errorBody = await response.text();
      throw new Error(
        `Anthropic API error (${response.status}): ${errorBody}`
      );
    }

    const data: any = await response.json();

    // Extract text content from the response
    const textContent = data.content
      ?.filter((block: any) => block.type === 'text')
      .map((block: any) => block.text)
      .join('');

    if (!textContent) {
      return {
        success: false,
        analysis: 'AI returned an empty response.',
        changes: [],
        confidence: 'low',
        commitMessage: '',
        warnings: ['The AI did not produce any output. Try again or adjust the context.'],
      };
    }

    // Parse the JSON response
    try {
      const cleaned = textContent
        .replace(/^```json\s*\n?/, '')
        .replace(/\n?```\s*$/, '')
        .trim();

      const raw = JSON.parse(cleaned);
      return normalizeFixResponse(raw);
    } catch (parseErr) {
      // Try to extract JSON from mixed text
      const jsonMatch = textContent.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          const raw = JSON.parse(jsonMatch[0]);
          return normalizeFixResponse(raw);
        } catch {
          // Fall through
        }
      }

      return {
        success: false,
        analysis: `Failed to parse AI response: ${parseErr}. Raw output: ${textContent.slice(0, 500)}`,
        changes: [],
        confidence: 'low',
        commitMessage: '',
        warnings: ['The AI response was not valid JSON. This may indicate the prompt needs adjustment.'],
      };
    }
  }
}

/**
 * OpenAI-compatible provider (works with OpenAI, Ollama, LM Studio, etc.)
 */
export class OpenAICompatibleProvider implements AIProvider {
  readonly name: string;
  private apiKey: string;
  private model: string;
  private maxTokens: number;
  private temperature: number;
  private baseUrl: string;

  constructor(config: AIConfig) {
    this.name = config.provider;
    this.apiKey = resolveEnvVar(config.apiKey);
    this.model = config.model;
    this.maxTokens = config.maxTokens ?? 8192;
    this.temperature = config.temperature ?? 0.2;
    this.baseUrl = config.baseUrl ?? 'https://api.openai.com';
  }

  async generateFix(request: FixRequest): Promise<FixResult> {
    const systemPrompt = buildSystemPrompt(request.projectContext);
    const userPrompt = buildUserPrompt(request);

    const response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: this.maxTokens,
        temperature: this.temperature,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });

    if (!response.ok) {
      const errorBody = await response.text();
      throw new Error(`API error (${response.status}): ${errorBody}`);
    }

    const data: any = await response.json();
    const textContent = data.choices?.[0]?.message?.content;

    if (!textContent) {
      return {
        success: false,
        analysis: 'AI returned an empty response.',
        changes: [],
        confidence: 'low',
        commitMessage: '',
      };
    }

    try {
      const raw = JSON.parse(textContent);
      return normalizeFixResponse(raw);
    } catch (parseErr) {
      return {
        success: false,
        analysis: `Failed to parse AI response: ${parseErr}`,
        changes: [],
        confidence: 'low',
        commitMessage: '',
        warnings: ['The AI response was not valid JSON.'],
      };
    }
  }
}

/**
 * Normalize a parsed JSON response into a FixResult, handling alternative
 * field names that different models may produce.
 */
function normalizeFixResponse(raw: any): FixResult {
  if (typeof raw.success === 'boolean' && Array.isArray(raw.changes)) {
    return raw as FixResult;
  }

  const hasChanges = Array.isArray(raw.changes) && raw.changes.length > 0;

  const analysis =
    raw.analysis ??
    ([raw.summary, raw.root_cause].filter(Boolean).join('\n\n') ||
    'No analysis provided.');

  const confidence =
    raw.confidence === 'high' || raw.confidence === 'medium' || raw.confidence === 'low'
      ? raw.confidence
      : hasChanges ? 'medium' : 'low';

  const warnings: string[] = raw.warnings ?? [];
  if (typeof raw.success !== 'boolean') {
    warnings.push(
      'The AI response used a non-standard format and was normalized automatically. Review carefully.',
    );
  }

  const changes = hasChanges
    ? raw.changes.map((c: any) => ({
        path: c.path ?? c.file ?? '',
        action: c.action ?? (c.content !== undefined ? 'modify' : 'delete'),
        content: c.content,
        description: c.description ?? c.summary ?? c.reason ?? '',
      }))
    : [];

  return {
    success: typeof raw.success === 'boolean' ? raw.success : hasChanges,
    analysis,
    changes,
    confidence,
    commitMessage: raw.commitMessage ?? raw.commit_message ?? '',
    warnings,
  };
}

/**
 * Factory: create the right AI provider based on config.
 *
 * Note: 'vscode-lm' is handled by the VS Code extension directly
 * (VSCodeLMProvider), not by this factory, because it depends on
 * the vscode API which isn't available in the core package.
 */
export function createAIProvider(config: AIConfig): AIProvider {
  switch (config.provider) {
    case 'anthropic':
      return new AnthropicProvider(config);
    case 'openai':
    case 'ollama':
    case 'custom':
      return new OpenAICompatibleProvider(config);
    case 'vscode-lm':
      throw new Error(
        'The vscode-lm provider is only available inside VS Code. ' +
          'Use the VSCodeLMProvider from the vscode-extension package, ' +
          'or configure a direct API provider (anthropic, openai, ollama).'
      );
    default:
      throw new Error(`Unknown AI provider: ${config.provider}`);
  }
}

