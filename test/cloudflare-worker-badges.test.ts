import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type workerModule from "../cloudflare/policychecks-worker.js";

// Generate a disposable key so the integration exercises real JWT signing and
// installation authentication without storing a private key in the repository.
const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" }
});
const env = {
  GITHUB_APP_ID: "123",
  GITHUB_PRIVATE_KEY_BASE64: Buffer.from(privateKey).toString("base64"),
  GITHUB_WEBHOOK_SECRET: "test-secret",
  GITHUB_API_BASE_URL: "https://github.example.test",
  GITHUB_API_VERSION: "2026-03-10"
};
const repository = {
  id: 1,
  default_branch: "main",
  web_commit_signoff_required: true,
  security_and_analysis: {
    secret_scanning: { status: "enabled" },
    secret_scanning_push_protection: { status: "enabled" }
  }
};
const ruleTypes = [
  "non_fast_forward",
  "required_signatures",
  "required_linear_history",
  "deletion",
  "pull_request",
  "required_status_checks",
  "require_secret_scanning_alert_resolution"
];
const responses: Record<string, unknown> = {
  "/repos/OWNER/REPO/installation": { id: 42 },
  "/repos/OWNER/REPO": repository,
  "/repos/OWNER/REPO/immutable-releases": { enabled: true },
  "/repos/OWNER/REPO/actions/permissions": { sha_pinning_required: true },
  "/repos/OWNER/REPO/community/profile": { health_percentage: 87 },
  "/repos/OWNER/REPO/rules/branches/main": [
    ...ruleTypes.map((type) => ({ type })),
    { type: "code_coverage", parameters: { minimum_coverage: 95, max_coverage_drop: 1 } }
  ]
};
let worker: typeof workerModule;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
let expectedApiBaseUrl: string;

beforeEach(async () => {
  expectedApiBaseUrl = env.GITHUB_API_BASE_URL;
  // The deployed worker intentionally retains its runtime between requests;
  // each test starts with a fresh isolate, while requests within a test share it.
  vi.resetModules();
  worker = (await import("../cloudflare/policychecks-worker.js")).default;
  const { defaultRateLimitPolicy } = await import("../src/github/rate-limit.js");
  vi.spyOn(defaultRateLimitPolicy, "sleep").mockResolvedValue(undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe(expectedApiBaseUrl);
    const headers = new Headers(init?.headers);
    expect(headers.get("x-github-api-version")).toBe(env.GITHUB_API_VERSION);
    if (url.pathname === "/app/installations/42/access_tokens") {
      expect(init?.method).toBe("POST");
      expect(headers.get("authorization")).toMatch(/^bearer ey/i);
      return Response.json({
        token: "installation-token",
        expires_at: new Date(Date.now() + 3_600_000).toISOString()
      });
    }
    expect(init?.method).toBe("GET");
    expect(headers.get("authorization")).toMatch(
      url.pathname.endsWith("/installation") ? /^Bearer ey/ : /^Bearer installation-token$/
    );
    if (!(url.pathname in responses)) {
      throw new Error(`Unexpected GitHub request: ${url.pathname}`);
    }
    return Response.json(responses[url.pathname]);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function badgeRequest(suffix: string, method = "GET") {
  return new Request(`https://policychecks.example.test/github/OWNER/REPO/${suffix}`, { method });
}

function expectBadgeHeaders(response: Response, contentType: string) {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe(contentType);
  expect(response.headers.get("cache-control")).toBe(
    "public, max-age=300, stale-while-revalidate=300"
  );
  expect(response.headers.get("strict-transport-security")).toBe("max-age=86400");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
}

describe("Cloudflare Worker badge integration", () => {
  it("uses the default GitHub endpoint and API version when overrides are omitted", async () => {
    expectedApiBaseUrl = "https://api.github.com";
    const { GITHUB_API_BASE_URL, GITHUB_API_VERSION, ...defaultEnv } = env;
    const response = await worker.fetch(
      badgeRequest("web-commit-signoff-required.json"),
      defaultEnv
    );

    expectBadgeHeaders(response, "application/json; charset=utf-8");
    await expect(response.json()).resolves.toMatchObject({ message: "enabled" });
    expect(fetchMock).toHaveBeenCalled();
    for (const [input, init] of fetchMock.mock.calls) {
      expect(new URL(String(input)).origin).toBe("https://api.github.com");
      expect(new Headers(init?.headers).get("x-github-api-version")).toBe("2026-03-10");
    }
  });

  it("renders SVG, Shields, and details responses from the same cached evaluation", async () => {
    const svg = await worker.fetch(badgeRequest("web-commit-signoff-required.svg"), env);
    expectBadgeHeaders(svg, "image/svg+xml; charset=utf-8");
    expect(await svg.text()).toContain("web signoff: enabled");
    const requestsAfterEvaluation = fetchMock.mock.calls.length;
    expect(requestsAfterEvaluation).toBe(4);

    const shields = await worker.fetch(badgeRequest("web-commit-signoff-required.json"), env);
    expectBadgeHeaders(shields, "application/json; charset=utf-8");
    await expect(shields.json()).resolves.toEqual({
      schemaVersion: 1,
      label: "web signoff",
      message: "enabled",
      color: "brightgreen"
    });
    const details = await worker.fetch(
      badgeRequest("web-commit-signoff-required/details.json"),
      env
    );
    expectBadgeHeaders(details, "application/json; charset=utf-8");
    await expect(details.json()).resolves.toMatchObject({
      badgeId: "web-commit-signoff-required",
      owner: "OWNER",
      repo: "REPO",
      result: "enabled",
      details: { web_commit_signoff_required: true }
    });
    expect(fetchMock).toHaveBeenCalledTimes(requestsAfterEvaluation);
  });

  it("evaluates a successful HEAD request and preserves GET headers without a body", async () => {
    const head = await worker.fetch(badgeRequest("secret-alert-resolution.svg", "HEAD"), env);
    expectBadgeHeaders(head, "image/svg+xml; charset=utf-8");
    expect(await head.text()).toBe("");
    const requestCount = fetchMock.mock.calls.length;
    expect(requestCount).toBeGreaterThan(0);
    const get = await worker.fetch(badgeRequest("secret-alert-resolution.svg"), env);
    expect([...head.headers]).toEqual([...get.headers]);
    expect(await get.text()).toContain("secret alert resolution: enabled");
    expect(fetchMock).toHaveBeenCalledTimes(requestCount);
  });

  it("returns all badges while sharing repository and branch-rule requests", async () => {
    const response = await worker.fetch(badgeRequest("info.json"), env);
    expectBadgeHeaders(response, "application/json; charset=utf-8");
    const body = (await response.json()) as {
      owner: string;
      repo: string;
      badges: Array<{ badgeId: string; result: string; details: Record<string, unknown> }>;
    };
    expect(body).toMatchObject({ owner: "OWNER", repo: "REPO" });
    expect(body.badges).toHaveLength(14);
    expect(body.badges.map((badge) => [badge.badgeId, badge.result])).toEqual([
      ["immutable-releases", "enabled"],
      ["sha-pinning-required", "enabled"],
      ["web-commit-signoff-required", "enabled"],
      ["community-health", "87/100"],
      ["coverage-minimum", "95%"],
      ["secret-scanning-enabled", "enabled"],
      ["secret-push-protection-enabled", "enabled"],
      ["secret-alert-resolution", "enabled"],
      ["default-branch-force-pushes-blocked", "enabled"],
      ["default-branch-signed-commits-required", "enabled"],
      ["default-branch-linear-history-required", "enabled"],
      ["default-branch-deletion-blocked", "enabled"],
      ["default-branch-pull-request-required", "enabled"],
      ["default-branch-status-checks-required", "enabled"]
    ]);
    expect(
      body.badges.find((badge) => badge.badgeId === "community-health")?.details
    ).toMatchObject({
      health_percentage: 87
    });
    expect(
      body.badges.find((badge) => badge.badgeId === "coverage-minimum")?.details
    ).toMatchObject({
      default_branch: "main",
      minimum_coverage: 95,
      matching_rules: [
        { type: "code_coverage", parameters: { minimum_coverage: 95, max_coverage_drop: 1 } }
      ]
    });
    const paths = fetchMock.mock.calls.map(([input]) => new URL(String(input)).pathname);
    expect(paths.filter((path) => path === "/repos/OWNER/REPO")).toHaveLength(2);
    expect(paths.filter((path) => path === "/repos/OWNER/REPO/rules/branches/main")).toHaveLength(
      1
    );
    const requestCount = paths.length;
    await worker.fetch(badgeRequest("info.json"), env);
    expect(fetchMock).toHaveBeenCalledTimes(requestCount);
  });

  it("returns an unknown badge and public details when GitHub rejects access", async () => {
    const normalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) =>
      new URL(String(input)).pathname.endsWith("/actions/permissions")
        ? Response.json({ message: "private upstream diagnostic" }, { status: 403 })
        : normalFetch(input, init)
    );
    const details = await worker.fetch(badgeRequest("sha-pinning-required/details.json"), env);
    expectBadgeHeaders(details, "application/json; charset=utf-8");
    const body = await details.json();
    expect(body).toMatchObject({ result: "unknown", error: { kind: "forbidden" } });
    expect(JSON.stringify(body)).not.toContain("private upstream diagnostic");
    const shields = await worker.fetch(badgeRequest("sha-pinning-required.json"), env);
    await expect(shields.json()).resolves.toMatchObject({ message: "unknown", color: "lightgrey" });
  });

  it("loads an escaped PEM key and honors the configured cache lifetime", async () => {
    const currentTime = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(currentTime);
    const customEnv = {
      ...env,
      GITHUB_PRIVATE_KEY_BASE64: undefined,
      GITHUB_PRIVATE_KEY: privateKey.replaceAll("\n", "\\n"),
      CACHE_TTL_SECONDS: "1"
    };
    const first = await worker.fetch(badgeRequest("web-commit-signoff-required.json"), customEnv);
    await expect(first.json()).resolves.toMatchObject({ message: "enabled" });
    const requestCount = fetchMock.mock.calls.length;
    await worker.fetch(badgeRequest("web-commit-signoff-required.json"), customEnv);
    expect(fetchMock).toHaveBeenCalledTimes(requestCount);
    clock.mockReturnValue(currentTime + 1_000);
    await worker.fetch(badgeRequest("web-commit-signoff-required.json"), customEnv);
    expect(fetchMock).toHaveBeenCalledTimes(requestCount + 1);
  });

  it.each([
    { GITHUB_APP_ID: "" },
    { GITHUB_APP_ID: "-1" },
    { GITHUB_APP_ID: "9007199254740992" },
    { GITHUB_PRIVATE_KEY_BASE64: undefined, GITHUB_PRIVATE_KEY: "" },
    { CACHE_TTL_SECONDS: "0" }
  ])("rejects invalid runtime configuration before contacting GitHub: %j", async (override) => {
    const response = await worker.fetch(badgeRequest("immutable-releases.json"), {
      ...env,
      ...override
    });
    expect(response.status).toBe(500);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    await expect(response.json()).resolves.toEqual({
      error: "internal_error",
      message: "The request failed before the badge could be evaluated."
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
