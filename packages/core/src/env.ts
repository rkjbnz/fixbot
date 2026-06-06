/**
 * Resolve environment variable references in config values.
 * Format: ${ENV_VAR_NAME}
 *
 * If `required` is true (default), throws when the env var is missing.
 * If false, returns an empty string for missing vars.
 */
export function resolveEnvVar(value: string, required = true): string {
  const match = value.match(/^\$\{(\w+)\}$/);
  if (match) {
    const envValue = process.env[match[1]];
    if (!envValue && required) {
      throw new Error(
        `Environment variable ${match[1]} is not set. ` +
          `FixBot requires this value to be configured.`
      );
    }
    return envValue ?? '';
  }
  return value;
}
