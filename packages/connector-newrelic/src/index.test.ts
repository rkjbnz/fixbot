import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NewRelicConnector } from "./index.js";
import type { ConnectorConfig, FixReport } from "@fixbot/core";

function makeConfig(overrides?: Partial<ConnectorConfig>): ConnectorConfig {
  return {
    type: "newrelic",
    name: "Test New Relic",
    enabled: true,
    options: {
      apiKey: "NRAK-test-key-123",
      accountId: "12345",
      region: "US",
    },
    ...overrides,
  };
}

function mockFetchResponse(data: any, ok = true, status = 200) {
  return vi.fn().mockResolvedValue({
    ok,
    status,
    json: async () => data,
    text: async () => JSON.stringify(data),
  });
}

describe("NewRelicConnector", () => {
  let connector: NewRelicConnector;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    connector = new NewRelicConnector();
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe("initialize", () => {
    it("sets US NerdGraph URL by default", async () => {
      await connector.initialize(makeConfig());
      globalThis.fetch = mockFetchResponse({
        data: { actor: { user: { name: "Test", email: "t@t.com" } } },
      });

      await connector.testConnection();
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "https://api.newrelic.com/graphql",
        expect.anything(),
      );
    });

    it("sets EU NerdGraph URL when region is EU", async () => {
      await connector.initialize(
        makeConfig({ options: { apiKey: "k", accountId: "1", region: "EU" } }),
      );
      globalThis.fetch = mockFetchResponse({
        data: { actor: { user: { name: "Test", email: "t@t.com" } } },
      });

      await connector.testConnection();
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "https://api.eu.newrelic.com/graphql",
        expect.anything(),
      );
    });
  });

  describe("testConnection", () => {
    beforeEach(async () => {
      await connector.initialize(makeConfig());
    });

    it("returns ok when NerdGraph responds with user data", async () => {
      globalThis.fetch = mockFetchResponse({
        data: { actor: { user: { name: "Alice", email: "alice@test.com" } } },
      });

      const result = await connector.testConnection();
      expect(result.ok).toBe(true);
      expect(result.message).toBe("Connected as Alice");
    });

    it("returns not ok when response has no user", async () => {
      globalThis.fetch = mockFetchResponse({
        data: { actor: { user: null } },
      });

      const result = await connector.testConnection();
      expect(result.ok).toBe(false);
      expect(result.message).toContain("Unexpected response");
    });

    it("returns not ok when fetch throws", async () => {
      globalThis.fetch = vi.fn().mockRejectedValue(new Error("Network error"));

      const result = await connector.testConnection();
      expect(result.ok).toBe(false);
      expect(result.message).toContain("Connection failed");
    });

    it("sends API-Key header", async () => {
      globalThis.fetch = mockFetchResponse({
        data: { actor: { user: { name: "Test", email: "t@t.com" } } },
      });

      await connector.testConnection();
      expect(globalThis.fetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          headers: expect.objectContaining({
            "API-Key": "NRAK-test-key-123",
          }),
        }),
      );
    });
  });

  describe("poll", () => {
    beforeEach(async () => {
      await connector.initialize(makeConfig());
    });

    it("returns normalized issues from NRQL results", async () => {
      globalThis.fetch = mockFetchResponse({
        data: {
          actor: {
            account: {
              nrql: {
                results: [
                  {
                    "error.group.guid": "guid-123",
                    "error.message": "null pointer",
                    "error.class": "NullPointerException",
                    count: 42,
                    appName: "my-service",
                    firstSeen: 1700000000000,
                    lastSeen: 1700001000000,
                  },
                ],
              },
            },
          },
        },
      });

      const issues = await connector.poll();
      expect(issues).toHaveLength(1);
      expect(issues[0].id).toBe("newrelic-guid-123");
      expect(issues[0].source).toBe("newrelic");
      expect(issues[0].title).toBe("NullPointerException: null pointer");
      expect(issues[0].occurrences).toBe(42);
      expect(issues[0].error?.type).toBe("NullPointerException");
    });

    it("returns empty array when no results", async () => {
      globalThis.fetch = mockFetchResponse({
        data: { actor: { account: { nrql: { results: [] } } } },
      });

      const issues = await connector.poll();
      expect(issues).toHaveLength(0);
    });

    it("applies minSeverity filter", async () => {
      await connector.initialize(
        makeConfig({ filters: { minSeverity: "high" } }),
      );

      globalThis.fetch = mockFetchResponse({
        data: {
          actor: {
            account: {
              nrql: {
                results: [
                  {
                    "error.group.guid": "guid-1",
                    "error.message": "low severity",
                    "error.class": "Warning",
                    count: 1,
                    severity: "low",
                  },
                ],
              },
            },
          },
        },
      });

      const issues = await connector.poll();
      expect(issues).toHaveLength(0);
    });

    it("applies minOccurrences filter", async () => {
      await connector.initialize(
        makeConfig({ filters: { minOccurrences: 10 } }),
      );

      globalThis.fetch = mockFetchResponse({
        data: {
          actor: {
            account: {
              nrql: {
                results: [
                  {
                    "error.group.guid": "guid-1",
                    "error.message": "rare error",
                    "error.class": "Error",
                    count: 3,
                  },
                ],
              },
            },
          },
        },
      });

      const issues = await connector.poll();
      expect(issues).toHaveLength(0);
    });

    it("applies ignorePatterns filter", async () => {
      await connector.initialize(
        makeConfig({ filters: { ignorePatterns: ["ResizeObserver"] } }),
      );

      globalThis.fetch = mockFetchResponse({
        data: {
          actor: {
            account: {
              nrql: {
                results: [
                  {
                    "error.group.guid": "guid-1",
                    "error.message": "ResizeObserver loop limit exceeded",
                    "error.class": "Error",
                    count: 100,
                  },
                ],
              },
            },
          },
        },
      });

      const issues = await connector.poll();
      expect(issues).toHaveLength(0);
    });

    it("includes environment filter in NRQL WHERE clause", async () => {
      await connector.initialize(
        makeConfig({ filters: { environments: ["production", "staging"] } }),
      );

      globalThis.fetch = mockFetchResponse({
        data: { actor: { account: { nrql: { results: [] } } } },
      });

      await connector.poll();
      const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
      expect(body.query).toContain(
        "tags.environment IN ('production', 'staging')",
      );
    });

    it("includes services filter in NRQL WHERE clause", async () => {
      await connector.initialize(
        makeConfig({ filters: { services: ["api", "worker"] } }),
      );

      globalThis.fetch = mockFetchResponse({
        data: { actor: { account: { nrql: { results: [] } } } },
      });

      await connector.poll();
      const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
      expect(body.query).toContain("appName IN ('api', 'worker')");
    });
  });

  describe("getDetails", () => {
    beforeEach(async () => {
      await connector.initialize(makeConfig());
    });

    it("returns a detailed issue with stack trace", async () => {
      globalThis.fetch = mockFetchResponse({
        data: {
          actor: {
            account: {
              nrql: {
                results: [
                  {
                    "error.message": "Cannot read property 'x' of null",
                    "error.class": "TypeError",
                    "error.stack":
                      "  at processItem (src/handler.ts:42:10)\n  at main (src/index.ts:10:5)",
                    appName: "my-service",
                    "tags.environment": "production",
                    timestamp: 1700000000000,
                  },
                ],
              },
            },
          },
        },
      });

      const issue = await connector.getDetails("guid-123");
      expect(issue.sourceId).toBe("guid-123");
      expect(issue.error?.stackTrace?.frames).toHaveLength(2);
      expect(issue.error?.stackTrace?.frames[0].file).toBe("src/handler.ts");
      expect(issue.error?.stackTrace?.frames[0].line).toBe(42);
      expect(issue.error?.stackTrace?.frames[0].function).toBe("processItem");
      expect(issue.error?.stackTrace?.frames[0].inApp).toBe(true);
    });

    it("throws when no results found", async () => {
      globalThis.fetch = mockFetchResponse({
        data: { actor: { account: { nrql: { results: [] } } } },
      });

      await expect(connector.getDetails("missing-id")).rejects.toThrow(
        "No error occurrence found",
      );
    });

    it("sanitizes sourceId to prevent NRQL injection", async () => {
      globalThis.fetch = mockFetchResponse({
        data: { actor: { account: { nrql: { results: [] } } } },
      });

      try {
        await connector.getDetails("' OR 1=1 --");
      } catch {
        // Expected to throw because no results
      }

      const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
      // The single quote should be escaped with a backslash
      expect(body.query).toContain("\\\\' OR 1=1 --");
    });
  });

  describe("acknowledge", () => {
    beforeEach(async () => {
      await connector.initialize(makeConfig());
    });

    it("sends INVESTIGATING state mutation", async () => {
      globalThis.fetch = mockFetchResponse({
        data: { errorTrackingUpdateGroup: { state: "INVESTIGATING" } },
      });

      await connector.acknowledge("guid-123");
      const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
      expect(body.query).toContain("INVESTIGATING");
      expect(body.query).toContain("guid-123");
    });

    it("includes note when message is provided", async () => {
      globalThis.fetch = mockFetchResponse({
        data: { errorTrackingUpdateGroup: { state: "INVESTIGATING" } },
      });

      await connector.acknowledge("guid-123", "Looking into this");
      const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
      expect(body.query).toContain("Looking into this");
    });

    it("sanitizes sourceId to prevent GraphQL injection", async () => {
      globalThis.fetch = mockFetchResponse({
        data: { errorTrackingUpdateGroup: { state: "INVESTIGATING" } },
      });

      await connector.acknowledge('"; DROP TABLE errors; --');
      const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
      // The double quote should be escaped so it doesn't terminate the string
      expect(body.query).toContain('\\"');
      expect(body.query).not.toMatch(/id: "";\s*DROP TABLE/);
    });
  });

  describe("reportFix", () => {
    beforeEach(async () => {
      await connector.initialize(makeConfig());
    });

    it("sends fix details as a note", async () => {
      globalThis.fetch = mockFetchResponse({
        data: { errorTrackingUpdateGroup: { state: "INVESTIGATING" } },
      });

      const fix: FixReport = {
        branch: "fixbot/newrelic-guid-123",
        summary: "Fixed null check",
        filesChanged: ["src/handler.ts"],
        commitSha: "abc123",
      };

      await connector.reportFix("guid-123", fix);
      const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
      expect(body.query).toContain("fixbot/newrelic-guid-123");
      expect(body.query).toContain("Fixed null check");
      expect(body.query).toContain("src/handler.ts");
    });
  });

  describe("resolve", () => {
    beforeEach(async () => {
      await connector.initialize(makeConfig());
    });

    it("sends RESOLVED state mutation", async () => {
      globalThis.fetch = mockFetchResponse({
        data: { errorTrackingUpdateGroup: { state: "RESOLVED" } },
      });

      await connector.resolve("guid-123");
      const body = JSON.parse((globalThis.fetch as any).mock.calls[0][1].body);
      expect(body.query).toContain("RESOLVED");
      expect(body.query).toContain("guid-123");
    });
  });

  describe("error handling", () => {
    beforeEach(async () => {
      await connector.initialize(makeConfig());
    });

    it("throws on HTTP error from NerdGraph", async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        text: async () => "Forbidden",
      });

      await expect(connector.poll()).rejects.toThrow(
        "NerdGraph request failed (403)",
      );
    });

    it("throws on GraphQL errors in response", async () => {
      globalThis.fetch = mockFetchResponse({
        data: null,
        errors: [{ message: "Invalid query syntax" }],
      });

      await expect(connector.poll()).rejects.toThrow(
        "NerdGraph error: Invalid query syntax",
      );
    });
  });

  describe("dispose", () => {
    it("resolves without error", async () => {
      await connector.initialize(makeConfig());
      await expect(connector.dispose()).resolves.toBeUndefined();
    });
  });
});
