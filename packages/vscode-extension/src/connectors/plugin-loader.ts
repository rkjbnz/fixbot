import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { promisify } from "node:util";
import type { ErrorConnector } from "@fixbot/core";
import {
  KNOWN_CONNECTORS,
  findConnectorByType,
  type ConnectorInfo,
} from "./registry.js";

const execFileAsync = promisify(execFile);

const CONNECTORS_DIR = join(homedir(), ".fixbot", "connectors");
const PACKAGE_JSON_PATH = join(CONNECTORS_DIR, "package.json");

interface InstalledConnector {
  packageName: string;
  version: string;
  info?: ConnectorInfo;
}

export class PluginLoader {
  private log: (msg: string) => void = () => {};
  private devModulePaths: string[] = [];

  setLogger(fn: (msg: string) => void): void {
    this.log = fn;
  }

  /**
   * Add paths to check before the production ~/.fixbot/connectors/ directory.
   * In development, pass the monorepo's node_modules path so workspace-linked
   * connectors are found without needing to npm-install them globally.
   */
  setDevModulePaths(paths: string[]): void {
    this.devModulePaths = paths;
  }

  getConnectorsDir(): string {
    return CONNECTORS_DIR;
  }

  ensureConnectorsDir(): void {
    if (!existsSync(CONNECTORS_DIR)) {
      mkdirSync(CONNECTORS_DIR, { recursive: true });
    }

    if (!existsSync(PACKAGE_JSON_PATH)) {
      writeFileSync(
        PACKAGE_JSON_PATH,
        JSON.stringify(
          {
            name: "fixbot-connectors",
            private: true,
            description: "Managed by FixBot — installed connector plugins",
            dependencies: {},
          },
          null,
          2,
        ),
      );
    }
  }

  async install(
    packageNames: string[],
  ): Promise<{ ok: boolean; error?: string }> {
    this.ensureConnectorsDir();
    this.log(`[fixbot] Installing connectors: ${packageNames.join(", ")}`);

    try {
      const { stdout, stderr } = await execFileAsync(
        "npm",
        ["install", "--save", ...packageNames],
        { cwd: CONNECTORS_DIR, timeout: 120_000 },
      );
      if (stdout) this.log(`[fixbot] npm: ${stdout.trim()}`);
      if (stderr) this.log(`[fixbot] npm stderr: ${stderr.trim()}`);
      return { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log(`[fixbot] Install failed: ${message}`);
      return { ok: false, error: message };
    }
  }

  async uninstall(
    packageNames: string[],
  ): Promise<{ ok: boolean; error?: string }> {
    this.ensureConnectorsDir();
    this.log(`[fixbot] Uninstalling connectors: ${packageNames.join(", ")}`);

    try {
      await execFileAsync("npm", ["uninstall", ...packageNames], {
        cwd: CONNECTORS_DIR,
        timeout: 60_000,
      });
      return { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: message };
    }
  }

  getInstalled(): InstalledConnector[] {
    this.ensureConnectorsDir();

    try {
      const pkg = JSON.parse(readFileSync(PACKAGE_JSON_PATH, "utf-8"));
      const deps: Record<string, string> = pkg.dependencies ?? {};

      return Object.entries(deps).map(([name, version]) => ({
        packageName: name,
        version,
        info: KNOWN_CONNECTORS.find((c) => c.packageName === name),
      }));
    } catch {
      return [];
    }
  }

  isInstalled(packageName: string): boolean {
    const installed = this.getInstalled();
    return installed.some((c) => c.packageName === packageName);
  }

  isTypeInstalled(type: string): boolean {
    const info = findConnectorByType(type);
    if (!info) {
      return this.getInstalled().some((c) => c.info?.type === type);
    }
    return this.isInstalled(info.packageName);
  }

  async loadConnector(type: string): Promise<ErrorConnector> {
    const info = findConnectorByType(type);
    const packageName = info?.packageName ?? type;

    const resolvedPath = this.resolveModulePath(packageName);
    if (!resolvedPath) {
      throw new Error(
        `Connector "${type}" is not installed. ` +
          `Run the "FixBot: Setup Connectors" command to install it.`,
      );
    }

    try {
      this.log(`[fixbot] Loading connector "${type}" from ${resolvedPath}`);
      const mod = await import(resolvedPath);
      const ConnectorClass = mod.default ?? mod[Object.keys(mod)[0]];

      if (!ConnectorClass || typeof ConnectorClass !== "function") {
        throw new Error(
          `Package "${packageName}" does not export a connector class`,
        );
      }

      const instance = new ConnectorClass();
      if (
        typeof instance.initialize !== "function" ||
        typeof instance.poll !== "function"
      ) {
        throw new Error(
          `Package "${packageName}" does not implement the ErrorConnector interface`,
        );
      }

      return instance as ErrorConnector;
    } catch (err) {
      if (err instanceof Error && err.message.includes("is not installed")) {
        throw err;
      }
      throw new Error(
        `Failed to load connector "${type}" from "${packageName}": ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  private resolveModulePath(packageName: string): string | null {
    // Check dev paths first (monorepo workspace symlinks)
    for (const devPath of this.devModulePaths) {
      const candidate = join(devPath, packageName);
      if (existsSync(candidate)) {
        return candidate;
      }
    }

    // Production: check ~/.fixbot/connectors/node_modules/
    const prodPath = join(CONNECTORS_DIR, "node_modules", packageName);
    if (existsSync(prodPath)) {
      return prodPath;
    }

    return null;
  }

  getAvailableConnectors(): ConnectorInfo[] {
    return KNOWN_CONNECTORS;
  }

  getUninstalledConnectors(): ConnectorInfo[] {
    const installed = this.getInstalled();
    const installedNames = new Set(installed.map((c) => c.packageName));
    return KNOWN_CONNECTORS.filter((c) => !installedNames.has(c.packageName));
  }
}
