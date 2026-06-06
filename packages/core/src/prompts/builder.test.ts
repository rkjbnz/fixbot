import { describe, it, expect } from 'vitest';
import { buildSystemPrompt, buildUserPrompt } from './builder.js';
import type { NormalizedIssue, FixRequest } from '../types/index.js';

function makeIssue(overrides: Partial<NormalizedIssue> = {}): NormalizedIssue {
  return {
    id: 'test-1',
    sourceId: 'ISSUE-42',
    source: 'sentry',
    severity: 'high',
    category: 'runtime-error',
    title: 'TypeError: Cannot read property "name" of undefined',
    description: 'Crash in user profile page',
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z',
    status: 'new',
    ...overrides,
  };
}

describe('buildSystemPrompt', () => {
  it('includes fix instructions and JSON schema', () => {
    const prompt = buildSystemPrompt();
    expect(prompt).toContain('FixBot');
    expect(prompt).toContain('"success"');
    expect(prompt).toContain('"changes"');
    expect(prompt).toContain('"confidence"');
  });

  it('appends project context when provided', () => {
    const prompt = buildSystemPrompt('Use Result<T, E> for errors');
    expect(prompt).toContain('Project Context');
    expect(prompt).toContain('Result<T, E>');
  });

  it('omits project context section when not provided', () => {
    const prompt = buildSystemPrompt();
    expect(prompt).not.toContain('Project Context');
  });
});

describe('buildUserPrompt', () => {
  it('includes issue metadata', () => {
    const request: FixRequest = {
      issue: makeIssue(),
      codeContext: [{ path: 'src/user.ts', content: 'const x = 1;', language: 'typescript' }],
    };
    const prompt = buildUserPrompt(request);
    expect(prompt).toContain('sentry');
    expect(prompt).toContain('high');
    expect(prompt).toContain('runtime-error');
    expect(prompt).toContain('TypeError');
  });

  it('includes error details and stack trace', () => {
    const request: FixRequest = {
      issue: makeIssue({
        error: {
          type: 'TypeError',
          message: 'Cannot read property "name"',
          stackTrace: {
            raw: '  at getUser (src/user.ts:42:5)',
            frames: [
              { file: 'src/user.ts', line: 42, column: 5, function: 'getUser', inApp: true },
            ],
          },
        },
      }),
      codeContext: [{ path: 'src/user.ts', content: 'export function getUser() {}', language: 'typescript' }],
    };
    const prompt = buildUserPrompt(request);
    expect(prompt).toContain('Stack Trace');
    expect(prompt).toContain('getUser');
    expect(prompt).toContain('src/user.ts');
  });

  it('includes code context as fenced blocks', () => {
    const request: FixRequest = {
      issue: makeIssue(),
      codeContext: [
        { path: 'src/app.ts', content: 'console.log("hello");', language: 'typescript' },
        { path: 'src/db.py', content: 'import sqlite3', language: 'python' },
      ],
    };
    const prompt = buildUserPrompt(request);
    expect(prompt).toContain('```typescript');
    expect(prompt).toContain('```python');
    expect(prompt).toContain('src/app.ts');
    expect(prompt).toContain('src/db.py');
  });

  it('includes breadcrumbs when present', () => {
    const request: FixRequest = {
      issue: makeIssue({
        breadcrumbs: [
          { timestamp: '2025-01-01T00:00:00Z', category: 'http', message: 'GET /api/user', level: 'info' },
        ],
      }),
      codeContext: [],
    };
    const prompt = buildUserPrompt(request);
    expect(prompt).toContain('breadcrumbs');
    expect(prompt).toContain('GET /api/user');
  });

  it('includes recent commits when provided', () => {
    const request: FixRequest = {
      issue: makeIssue(),
      codeContext: [],
      recentCommits: [
        { sha: 'abc12345def', message: 'fix: handle null user', author: 'dev', date: '2025-01-01', filesChanged: [] },
      ],
    };
    const prompt = buildUserPrompt(request);
    expect(prompt).toContain('Recent Commits');
    expect(prompt).toContain('abc12345');
    expect(prompt).toContain('fix: handle null user');
  });

  it('includes impact data when present', () => {
    const request: FixRequest = {
      issue: makeIssue({ occurrences: 1500, affectedUsers: 200 }),
      codeContext: [],
    };
    const prompt = buildUserPrompt(request);
    expect(prompt).toContain('1500');
    expect(prompt).toContain('200');
  });
});
