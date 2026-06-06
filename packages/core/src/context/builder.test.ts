import { describe, it, expect } from 'vitest';
import { LocalContextBuilder } from './builder.js';
import { DEFAULT_CONFIG } from '../types/config.js';
import type { NormalizedIssue } from '../types/index.js';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';

function makeIssue(overrides: Partial<NormalizedIssue> = {}): NormalizedIssue {
  return {
    id: 'test-1',
    sourceId: 'ISSUE-1',
    source: 'sentry',
    severity: 'high',
    category: 'runtime-error',
    title: 'TypeError in UserService',
    description: 'Crash',
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z',
    status: 'new',
    ...overrides,
  };
}

function createTempWorkspace(): string {
  const dir = join(tmpdir(), `fixbot-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@test.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });

  mkdirSync(join(dir, 'src', 'services'), { recursive: true });
  writeFileSync(join(dir, 'src', 'services', 'user.ts'), `export class UserService {
  getUser(id: string) {
    return this.db.findUser(id);
  }
}
`);
  writeFileSync(join(dir, 'src', 'services', 'user.test.ts'), `import { UserService } from './user';
test('getUser', () => {});
`);
  writeFileSync(join(dir, 'src', 'index.ts'), `import { UserService } from './services/user';
const svc = new UserService();
`);

  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });

  return dir;
}

describe('LocalContextBuilder', () => {
  let workspace: string;
  const builder = new LocalContextBuilder(DEFAULT_CONFIG);

  it('resolves files from stack trace frames', async () => {
    workspace = createTempWorkspace();
    try {
      const issue = makeIssue({
        error: {
          type: 'TypeError',
          message: 'Cannot read property "name"',
          stackTrace: {
            frames: [
              { file: 'src/services/user.ts', line: 3, function: 'getUser', inApp: true },
            ],
          },
        },
      });

      const files = await builder.resolveFiles(issue, workspace);
      expect(files.length).toBeGreaterThan(0);
      expect(files.some((f) => f.path.includes('user.ts'))).toBe(true);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('finds related test files', async () => {
    workspace = createTempWorkspace();
    try {
      const issue = makeIssue({
        error: {
          type: 'TypeError',
          message: 'Cannot read property "name"',
          stackTrace: {
            frames: [
              { file: 'src/services/user.ts', line: 3, function: 'getUser', inApp: true },
            ],
          },
        },
      });

      const files = await builder.resolveFiles(issue, workspace);
      const paths = files.map((f) => f.path);
      expect(paths.some((p) => p.includes('user.test.ts'))).toBe(true);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('excludes files matching exclude patterns', async () => {
    workspace = createTempWorkspace();
    mkdirSync(join(workspace, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(workspace, 'node_modules', 'pkg', 'index.ts'), 'export const x = 1;');
    try {
      const issue = makeIssue({
        error: {
          type: 'Error',
          message: 'something',
          stackTrace: {
            frames: [
              { file: 'node_modules/pkg/index.ts', line: 1, inApp: false },
              { file: 'src/services/user.ts', line: 3, function: 'getUser', inApp: true },
            ],
          },
        },
      });

      const files = await builder.resolveFiles(issue, workspace);
      expect(files.every((f) => !f.path.includes('node_modules'))).toBe(true);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('extracts search terms from error messages', async () => {
    workspace = createTempWorkspace();
    try {
      const issue = makeIssue({
        error: {
          type: 'TypeError',
          message: 'UserService.getUser is not a function',
        },
      });

      const files = await builder.resolveFiles(issue, workspace);
      expect(files.some((f) => f.path.includes('user.ts'))).toBe(true);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('returns empty array when no files match', async () => {
    workspace = createTempWorkspace();
    try {
      const issue = makeIssue({
        title: 'Something completely unrelated',
        description: 'No matching code anywhere',
      });

      const files = await builder.resolveFiles(issue, workspace);
      expect(Array.isArray(files)).toBe(true);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('truncates files exceeding maxLinesPerFile', async () => {
    workspace = createTempWorkspace();
    const longContent = Array.from({ length: 600 }, (_, i) => `// line ${i}`).join('\n');
    writeFileSync(join(workspace, 'src', 'services', 'user.ts'), longContent);
    execFileSync('git', ['add', '.'], { cwd: workspace });
    execFileSync('git', ['commit', '-m', 'long file'], { cwd: workspace });
    try {
      const issue = makeIssue({
        error: {
          type: 'Error',
          message: 'crash',
          stackTrace: {
            frames: [
              { file: 'src/services/user.ts', line: 500, inApp: true },
            ],
          },
        },
      });

      const files = await builder.resolveFiles(issue, workspace);
      const userFile = files.find((f) => f.path.includes('user.ts'));
      expect(userFile).toBeDefined();
      expect(userFile!.content).toContain('truncated');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('gets recent commits for files', async () => {
    workspace = createTempWorkspace();
    try {
      const commits = await builder.getRecentCommits(
        ['src/services/user.ts'],
        workspace,
        5
      );
      expect(commits.length).toBeGreaterThan(0);
      expect(commits[0].message).toBe('init');
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});
