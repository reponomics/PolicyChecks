import { describe, expect, it, vi } from "vitest";

import { coverageMinimumBadge } from "../../../src/badges/coverage-minimum.js";
import { toShieldsJson } from "../../../src/badges/shields-json.js";
import { renderBadgeSvg } from "../../../src/badges/svg.js";
import { GitHubRestClient, type GitHubRequest } from "../../../src/github/client.js";
import { evaluateWithMock, mockGitHub } from "../../support/mock-github.js";

function coverageRule(minimum: unknown, drop: unknown = 1) {
  return {
    type: "code_coverage",
    parameters: { minimum_coverage: minimum, max_coverage_drop: drop }
  };
}

function evaluateRules(rules: unknown) {
  return evaluateWithMock(
    coverageMinimumBadge,
    mockGitHub({
      getRepository: async () => ({ id: 1, default_branch: "main" }),
      getBranchRules: async () => rules
    })
  );
}

describe("coverage minimum badge", () => {
  it.each([0.1, 20, 95, 95.5, 100])(
    "reports the configured minimum %s without grading its color",
    async (minimum) => {
      const result = await evaluateRules([coverageRule(minimum)]);

      expect(result.result).toBe(`${minimum}%`);
      expect(result.details.minimum_coverage).toBe(minimum);
      expect(result.error).toBeUndefined();
      expect(toShieldsJson(coverageMinimumBadge, result)).toEqual({
        schemaVersion: 1,
        label: "coverage minimum",
        message: `${minimum}%`,
        color: "brightgreen"
      });
      const svg = renderBadgeSvg(coverageMinimumBadge, result);
      expect(svg).toContain(`aria-label="coverage minimum: ${minimum}%"`);
      expect(svg).toContain('fill="#4c1"');
    }
  );

  it("uses the repository's default branch and exposes only the minimum coverage parameter", async () => {
    const getBranchRules = vi.fn(async () => [
      {
        ...coverageRule(95, 2),
        ruleset_id: 42,
        parameters: { minimum_coverage: 95, max_coverage_drop: 2, unrelated: "not published" }
      },
      { type: "pull_request" }
    ]);
    const result = await evaluateWithMock(
      coverageMinimumBadge,
      mockGitHub({
        getRepository: async () => ({ id: 1, default_branch: "release/stable" }),
        getBranchRules
      })
    );

    expect(getBranchRules).toHaveBeenCalledWith("OWNER", "REPO", "release/stable");
    expect(result).toMatchObject({
      badgeId: "coverage-minimum",
      result: "95%",
      source: {
        endpoint: "GET /repos/{owner}/{repo}/rules/branches/{branch}",
        fields: ["type", "parameters.minimum_coverage"]
      },
      details: {
        default_branch: "release/stable",
        required_rule_type: "code_coverage",
        active_rule_types: ["code_coverage", "pull_request"],
        minimum_coverage: 95,
        matching_rules: [{ type: "code_coverage", parameters: { minimum_coverage: 95 } }],
        limitations: { bypass_actors_evaluated: false }
      }
    });
    expect(result.details.matching_rules).toEqual([
      { type: "code_coverage", parameters: { minimum_coverage: 95 } }
    ]);
    expect(JSON.stringify(result)).not.toContain("max_coverage_drop");
  });

  it.each(
    [
      [80, 95, 0],
      [0, 95, 80],
      [95, 80, 95]
    ].map((minimums) => ({ minimums }))
  )("uses the highest applicable minimum regardless of order: $minimums", async ({ minimums }) => {
    const rules = minimums.map((minimum) => coverageRule(minimum));
    const result = await evaluateRules(rules);

    expect(result.result).toBe("95%");
    expect(result.details.minimum_coverage).toBe(95);
    expect(result.details.matching_rules).toEqual(
      minimums.map((minimum) => ({
        type: "code_coverage",
        parameters: { minimum_coverage: minimum }
      }))
    );
  });

  it.each(
    [[coverageRule(0)], [coverageRule(0, 1), coverageRule(0, 0)]].map((rules) => ({ rules }))
  )("reports disabled only when all explicit minima are zero: $rules", async ({ rules }) => {
    const result = await evaluateRules(rules);

    expect(result.result).toBe("disabled");
    expect(result.details.minimum_coverage).toBe(0);
    expect(result.error).toBeUndefined();
    expect(toShieldsJson(coverageMinimumBadge, result)).toMatchObject({
      message: "disabled",
      color: "red"
    });
    const svg = renderBadgeSvg(coverageMinimumBadge, result);
    expect(svg).toContain('aria-label="coverage minimum: disabled"');
    expect(svg).toContain('fill="#e05d44"');
  });

  it("does not use maximum coverage drop to alter the absolute minimum", async () => {
    const result = await evaluateRules([coverageRule(80, 0), coverageRule(95, 10)]);

    expect(result.result).toBe("95%");
    expect(result.details.matching_rules).toEqual([
      { type: "code_coverage", parameters: { minimum_coverage: 80 } },
      { type: "code_coverage", parameters: { minimum_coverage: 95 } }
    ]);
  });

  it("accepts a minimum when the independent maximum-drop setting is absent", async () => {
    const result = await evaluateRules([
      { type: "code_coverage", parameters: { minimum_coverage: 95 } }
    ]);

    expect(result.result).toBe("95%");
    expect(result.details.matching_rules).toEqual([
      { type: "code_coverage", parameters: { minimum_coverage: 95 } }
    ]);
    expect(result.error).toBeUndefined();
  });

  it.each(
    [[], [{ type: "pull_request", parameters: { minimum_coverage: 95 } }]].map((rules) => ({
      rules
    }))
  )(
    "reports unknown without an error when no coverage rule is returned: $rules",
    async ({ rules }) => {
      const result = await evaluateRules(rules);

      expect(result.result).toBe("unknown");
      expect(result.error).toBeUndefined();
      expect(result.details.matching_rules).toEqual([]);
      expect(result.details.reason).toEqual(expect.any(String));
      expect(toShieldsJson(coverageMinimumBadge, result)).toMatchObject({
        message: "unknown",
        color: "lightgrey"
      });
      const svg = renderBadgeSvg(coverageMinimumBadge, result);
      expect(svg).toContain('aria-label="coverage minimum: unknown"');
      expect(svg).toContain('fill="#9f9f9f"');
    }
  );

  it.each([undefined, null, "95", false, -1, 101, NaN, Infinity, -Infinity])(
    "rejects a missing or invalid minimum, including beside a valid rule: %s",
    async (minimum) => {
      const result = await evaluateRules([coverageRule(100), coverageRule(minimum)]);

      expect(result.result).toBe("unknown");
      expect(result.error?.kind).toBe("unexpected_response");
    }
  );

  it.each([undefined, null, [], "invalid", {}, { max_coverage_drop: 1 }])(
    "does not infer a minimum from missing or malformed parameters: %j",
    async (parameters) => {
      const result = await evaluateRules([{ type: "code_coverage", parameters }]);

      expect(result.result).toBe("unknown");
      expect(result.error?.kind).toBe("unexpected_response");
    }
  );

  it.each(
    [undefined, null, {}, [null], [{ parameters: {} }], [{ type: 1 }]].map((rules) => ({ rules }))
  )("reports malformed rule collections as unknown: $rules", async ({ rules }) => {
    const result = await evaluateRules(rules);

    expect(result.result).toBe("unknown");
    expect(result.error?.kind).toBe("unexpected_response");
  });

  it.each([undefined, null, "", "   "])(
    "does not request rules for an invalid default branch: %s",
    async (branch) => {
      const getBranchRules = vi.fn(async () => [coverageRule(95)]);
      const result = await evaluateWithMock(
        coverageMinimumBadge,
        mockGitHub({
          getRepository: async () => ({ id: 1, default_branch: branch }),
          getBranchRules
        })
      );

      expect(result.result).toBe("unknown");
      expect(result.error?.kind).toBe("unexpected_response");
      expect(getBranchRules).not.toHaveBeenCalled();
    }
  );

  it.each(["repository", "rules"] as const)(
    "returns a public error when the %s request fails",
    async (stage) => {
      const failure = { status: 403, message: "private upstream diagnostic" };
      const result = await evaluateWithMock(
        coverageMinimumBadge,
        mockGitHub({
          getRepository: async () => {
            if (stage === "repository") throw failure;
            return { id: 1, default_branch: "main" };
          },
          getBranchRules: async () => {
            throw failure;
          }
        })
      );

      expect(result.result).toBe("unknown");
      expect(result.error).toEqual({ kind: "forbidden", message: "GitHub authorization failed." });
      expect(JSON.stringify(result)).not.toContain("private upstream diagnostic");
    }
  );

  it("includes stricter coverage rules from subsequent API pages", async () => {
    const firstPage = [
      coverageRule(80),
      ...Array.from({ length: 99 }, () => ({ type: "pull_request" }))
    ];
    const request = vi
      .fn()
      .mockResolvedValueOnce({ data: { id: 1, default_branch: "main" } })
      .mockResolvedValueOnce({ data: firstPage })
      .mockResolvedValueOnce({ data: [coverageRule(95)] });
    const github = new GitHubRestClient(request as unknown as GitHubRequest);

    const result = await evaluateWithMock(coverageMinimumBadge, github);

    expect(result.result).toBe("95%");
    expect(result.details.matching_rules).toEqual([
      { type: "code_coverage", parameters: { minimum_coverage: 80 } },
      { type: "code_coverage", parameters: { minimum_coverage: 95 } }
    ]);
    expect(request).toHaveBeenLastCalledWith("GET /repos/{owner}/{repo}/rules/branches/{branch}", {
      owner: "OWNER",
      repo: "REPO",
      branch: "main",
      per_page: 100,
      page: 2
    });
  });

  it("does not display a partial minimum when a later rules page fails", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ data: { id: 1, default_branch: "main" } })
      .mockResolvedValueOnce({ data: Array.from({ length: 100 }, () => coverageRule(95)) })
      .mockRejectedValueOnce({ status: 500 });
    const result = await evaluateWithMock(
      coverageMinimumBadge,
      new GitHubRestClient(request as unknown as GitHubRequest)
    );

    expect(result.result).toBe("unknown");
    expect(result.error?.kind).toBe("github_error");
  });
});
