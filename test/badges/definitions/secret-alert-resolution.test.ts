import { describe, expect, it, vi } from "vitest";

import { secretAlertResolutionBadge } from "../../../src/badges/default-branch-rules.js";
import { toShieldsJson } from "../../../src/badges/shields-json.js";
import { renderBadgeSvg } from "../../../src/badges/svg.js";
import { GitHubApiError } from "../../../src/github/errors.js";
import { evaluateWithMock, mockGitHub } from "../../support/mock-github.js";

const ruleType = "require_secret_scanning_alert_resolution";

describe("secret alert resolution badge", () => {
  it.each(
    [
      ["provider_patterns"],
      ["generic_patterns"],
      ["custom_patterns"],
      ["provider_patterns", "generic_patterns", "custom_patterns"]
    ].map((secretTypes) => ({ secretTypes }))
  )("preserves the selection $secretTypes", async ({ secretTypes }) => {
    const rule = { type: ruleType, parameters: { secret_types: secretTypes } };
    const getBranchRules = vi.fn(async () => [rule]);
    const result = await evaluateWithMock(
      secretAlertResolutionBadge,
      mockGitHub({
        getRepository: async () => ({ id: 1, default_branch: "release/stable" }),
        getBranchRules
      })
    );

    expect(getBranchRules).toHaveBeenCalledWith("OWNER", "REPO", "release/stable");
    expect(result).toMatchObject({
      badgeId: "secret-alert-resolution",
      result: "enabled",
      source: { endpoint: "GET /repos/{owner}/{repo}/rules/branches/{branch}" },
      details: {
        default_branch: "release/stable",
        required_rule_type: ruleType,
        matching_rules: [rule],
        limitations: { bypass_actors_evaluated: false }
      }
    });
  });

  it("retains separate selections from multiple applicable rules", async () => {
    const rules = [
      { type: ruleType, parameters: { secret_types: ["provider_patterns"] } },
      { type: ruleType, parameters: { secret_types: ["custom_patterns", "generic_patterns"] } }
    ];
    const result = await evaluateWithMock(
      secretAlertResolutionBadge,
      mockGitHub({
        getRepository: async () => ({ id: 1, default_branch: "main" }),
        getBranchRules: async () => rules
      })
    );

    expect(result.result).toBe("enabled");
    expect(result.details.matching_rules).toEqual(rules);
    expect(result.details.active_rule_types).toEqual([ruleType]);
  });

  it.each([[], [{ type: "pull_request" }]].map((rules) => ({ rules })))(
    "reports unknown when the rule is absent, even with scanning enabled: $rules",
    async ({ rules }) => {
      const result = await evaluateWithMock(
        secretAlertResolutionBadge,
        mockGitHub({
          getRepository: async () => ({
            id: 1,
            default_branch: "main",
            security_and_analysis: {
              secret_scanning: { status: "enabled" },
              secret_scanning_push_protection: { status: "enabled" }
            }
          }),
          getBranchRules: async () => rules
        })
      );

      expect(result.result).toBe("unknown");
      expect(result.details.matching_rules).toEqual([]);
      expect(result.details.reason).toBe(
        "No active rule was returned; feature availability cannot be determined."
      );
      expect(result.error).toBeUndefined();
      expect(toShieldsJson(secretAlertResolutionBadge, result)).toEqual({
        schemaVersion: 1,
        label: "secret alert resolution",
        message: "unknown",
        color: "lightgrey"
      });
      const svg = renderBadgeSvg(secretAlertResolutionBadge, result);
      expect(svg).toContain('aria-label="secret alert resolution: unknown"');
      expect(svg).toContain('fill="#9f9f9f"');
    }
  );

  it.each([undefined, {}, [{ parameters: {} }]].map((rules) => ({ rules })))(
    "reports unknown for an inconclusive rules response $rules",
    async ({ rules }) => {
      const result = await evaluateWithMock(
        secretAlertResolutionBadge,
        mockGitHub({
          getRepository: async () => ({ id: 1, default_branch: "main" }),
          getBranchRules: async () => rules
        })
      );

      expect(result.result).toBe("unknown");
      expect(result.error?.kind).toBe("unexpected_response");
    }
  );

  it("reports unknown when branch rules cannot be read", async () => {
    const result = await evaluateWithMock(
      secretAlertResolutionBadge,
      mockGitHub({
        getRepository: async () => ({ id: 1, default_branch: "main" }),
        getBranchRules: async () => {
          throw new GitHubApiError("Forbidden", { status: 403, kind: "forbidden" });
        }
      })
    );

    expect(result.result).toBe("unknown");
    expect(result.error?.kind).toBe("forbidden");
  });
});
