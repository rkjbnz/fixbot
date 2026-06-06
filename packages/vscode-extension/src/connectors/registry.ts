export interface ConnectorInfo {
  type: string;
  packageName: string;
  displayName: string;
  description: string;
  configTemplate: {
    options: Record<string, unknown>;
    filters?: Record<string, unknown>;
  };
}

export const KNOWN_CONNECTORS: ConnectorInfo[] = [
  {
    type: "sentry",
    packageName: "@fixbot/connector-sentry",
    displayName: "Sentry",
    description: "Error monitoring — pull unresolved issues from Sentry.io",
    configTemplate: {
      options: {
        authToken: "${SENTRY_AUTH_TOKEN}",
        organization: "",
        project: "",
      },
      filters: {
        minSeverity: "medium",
        environments: ["production"],
      },
    },
  },
  {
    type: "jira",
    packageName: "@fixbot/connector-jira",
    displayName: "Jira",
    description: "Issue tracking — pull bug tickets from Jira",
    configTemplate: {
      options: {
        baseUrl: "https://your-org.atlassian.net",
        email: "",
        apiToken: "${JIRA_API_TOKEN}",
        project: "",
      },
      filters: {
        minSeverity: "medium",
      },
    },
  },
  {
    type: "datadog",
    packageName: "@fixbot/connector-datadog",
    displayName: "Datadog",
    description: "APM & error tracking — pull errors from Datadog",
    configTemplate: {
      options: {
        apiKey: "${DD_API_KEY}",
        appKey: "${DD_APP_KEY}",
        site: "datadoghq.com",
      },
      filters: {
        minSeverity: "high",
        environments: ["production"],
      },
    },
  },
  {
    type: "github-issues",
    packageName: "@fixbot/connector-github-issues",
    displayName: "GitHub Issues",
    description: "Pull bug-labeled issues from GitHub repositories",
    configTemplate: {
      options: {
        token: "${GITHUB_TOKEN}",
        owner: "",
        repo: "",
        labels: ["bug"],
      },
    },
  },
  {
    type: "newrelic",
    packageName: "@fixbot/connector-newrelic",
    displayName: "New Relic",
    description: "APM error monitoring — pull error groups from New Relic",
    configTemplate: {
      options: {
        apiKey: "${NEW_RELIC_API_KEY}",
        accountId: "",
        appName: "",
      },
      filters: {
        minSeverity: "medium",
        environments: ["production"],
      },
    },
  },
];

export function findConnectorByType(type: string): ConnectorInfo | undefined {
  return KNOWN_CONNECTORS.find((c) => c.type === type);
}

export function findConnectorByPackage(
  packageName: string,
): ConnectorInfo | undefined {
  return KNOWN_CONNECTORS.find((c) => c.packageName === packageName);
}
