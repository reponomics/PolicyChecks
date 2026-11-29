import { publicMessage, toPublicBadgeError } from "../github/errors.js";
import { isRecord, makeBadgeResult, makeUnknownResult, resultInput } from "./result.js";
import type { BadgeDefinition, BadgeEvaluationInput } from "./types.js";

const ruleType = "code_coverage";

export const coverageMinimumBadge: BadgeDefinition = {
  id: "coverage-minimum",
  label: "coverage minimum",
  source: {
    provider: "github",
    api: "REST",
    endpoint: "GET /repos/{owner}/{repo}/rules/branches/{branch}",
    fields: ["type", "parameters.minimum_coverage", "parameters.max_coverage_drop"]
  },
  async evaluate(input: BadgeEvaluationInput) {
    try {
      const repository = await input.github.getRepository(input.owner, input.repo);
      const defaultBranch = repository.default_branch;

      if (typeof defaultBranch !== "string" || defaultBranch.trim() === "") {
        return unexpectedResponse(input, { default_branch: defaultBranch ?? null });
      }

      const rules = await input.github.getBranchRules(input.owner, input.repo, defaultBranch);
      return evaluateRules(input, defaultBranch, rules);
    } catch (error) {
      return makeUnknownResult(coverageMinimumBadge, resultInput(input), toPublicBadgeError(error));
    }
  }
};

function evaluateRules(input: BadgeEvaluationInput, defaultBranch: string, rules: unknown) {
  const context = { default_branch: defaultBranch, required_rule_type: ruleType };
  if (!Array.isArray(rules) || !rules.every(isRule)) {
    return unexpectedResponse(input, context);
  }

  const matchingRules = rules.filter((rule) => rule.type === ruleType);
  const details = {
    ...context,
    active_rule_types: [...new Set(rules.map((rule) => rule.type))].sort(),
    matching_rules: matchingRules.map(selectedRuleDetails),
    limitations: {
      measured_coverage_evaluated: false,
      external_coverage_policies_evaluated: false,
      coverage_upload_checks_evaluated: false,
      classic_branch_protection_evaluated: false,
      bypass_actors_evaluated: false
    }
  };

  if (matchingRules.length === 0) {
    return makeBadgeResult(coverageMinimumBadge, resultInput(input), "unknown", {
      ...details,
      reason: "No active coverage rule was returned; feature availability cannot be determined."
    });
  }

  const minimums = matchingRules.map(minimumFromRule);
  if (!minimums.every(isValidMinimum)) {
    return unexpectedResponse(input, details);
  }

  // Applicable rules are layered by GitHub; the most restrictive minimum wins.
  const minimum = minimums.reduce((highest, value) => Math.max(highest, value), 0);
  return makeBadgeResult(
    coverageMinimumBadge,
    resultInput(input),
    minimum === 0 ? "disabled" : `${minimum}%`,
    { ...details, minimum_coverage: minimum }
  );
}

function isRule(value: unknown): value is Record<string, unknown> & { type: string } {
  return isRecord(value) && typeof value.type === "string";
}

function minimumFromRule(rule: Record<string, unknown>): unknown {
  return isRecord(rule.parameters) ? rule.parameters.minimum_coverage : undefined;
}

function isValidMinimum(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

function selectedRuleDetails(rule: Record<string, unknown>) {
  const parameters = rule.parameters;
  return {
    type: rule.type,
    parameters: isRecord(parameters)
      ? {
          minimum_coverage: parameters.minimum_coverage ?? null,
          max_coverage_drop: parameters.max_coverage_drop ?? null
        }
      : null
  };
}

function unexpectedResponse(input: BadgeEvaluationInput, details: Record<string, unknown>) {
  return makeUnknownResult(
    coverageMinimumBadge,
    resultInput(input),
    { kind: "unexpected_response", message: publicMessage("unexpected_response") },
    details
  );
}
