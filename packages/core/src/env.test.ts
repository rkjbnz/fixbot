import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { resolveEnvVar } from './env.js';

describe('resolveEnvVar', () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    process.env.TEST_API_KEY = 'sk-test-123';
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it('resolves ${VAR} to environment variable value', () => {
    expect(resolveEnvVar('${TEST_API_KEY}')).toBe('sk-test-123');
  });

  it('returns literal strings unchanged', () => {
    expect(resolveEnvVar('just-a-string')).toBe('just-a-string');
  });

  it('returns strings with partial ${} syntax unchanged', () => {
    expect(resolveEnvVar('prefix-${TEST_API_KEY}-suffix')).toBe('prefix-${TEST_API_KEY}-suffix');
  });

  it('throws when required env var is missing', () => {
    expect(() => resolveEnvVar('${MISSING_VAR}')).toThrow('MISSING_VAR');
  });

  it('returns empty string when optional env var is missing', () => {
    expect(resolveEnvVar('${MISSING_VAR}', false)).toBe('');
  });

  it('returns value when optional env var is present', () => {
    expect(resolveEnvVar('${TEST_API_KEY}', false)).toBe('sk-test-123');
  });
});
