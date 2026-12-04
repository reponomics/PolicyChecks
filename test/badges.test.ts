import { describe, expect, it } from "vitest";

import { renderBadgeSvg } from "../src/badges/svg.js";
import {
  colorForResult,
  colorForResultText,
  messageForResult,
  toShieldsJson
} from "../src/badges/shields-json.js";
import { communityHealthBadge } from "../src/badges/community-health.js";
import { shaPinningRequiredBadge } from "../src/badges/sha-pinning-required.js";
import type { BadgeResult } from "../src/badges/types.js";

describe("badge renderers", () => {
  it("renders non-ASCII labels and messages with finite dimensions", () => {
    const svg = renderBadgeSvg({ ...shaPinningRequiredBadge, label: "カバレッジ" }, result("≥95%"));

    expect(svg).toContain("カバレッジ: ≥95%");
    expect(svgWidth(svg)).toBeGreaterThan(0);
    const textLengths = [...svg.matchAll(/textLength="([^"]+)"/g)].map((match) => Number(match[1]));
    expect(textLengths).toHaveLength(4);
    expect(textLengths.every((width) => Number.isFinite(width) && width > 0)).toBe(true);
    expect(svgWidth(svg)).toBeGreaterThan(textLengths[0]! + textLengths[2]!);
  });

  it("renders Shields-compatible JSON", () => {
    expect(toShieldsJson(shaPinningRequiredBadge, result("enabled"))).toEqual({
      schemaVersion: 1,
      label: "SHA pinning",
      message: "enabled",
      color: "brightgreen"
    });

    expect(toShieldsJson(shaPinningRequiredBadge, result("unknown"))).toMatchObject({
      message: "unknown",
      color: "lightgrey"
    });
  });

  it("maps default Shields colors from badge results", () => {
    expect(colorForResultText("enabled")).toBe("brightgreen");
    expect(colorForResultText("disabled")).toBe("red");
    expect(colorForResultText("unknown")).toBe("lightgrey");
    expect(colorForResultText("custom")).toBe("brightgreen");
  });

  it("uses default badge message and color when badges do not customize them", () => {
    const disabledResult = result("disabled");

    expect(messageForResult(shaPinningRequiredBadge, disabledResult)).toBe("disabled");
    expect(colorForResult(shaPinningRequiredBadge, disabledResult)).toBe("red");
  });

  it("renders custom metric badge message and color", () => {
    const communityResult: BadgeResult = {
      ...result("enabled"),
      badgeId: communityHealthBadge.id,
      source: communityHealthBadge.source,
      details: {
        health_percentage: 87
      }
    };

    expect(toShieldsJson(communityHealthBadge, communityResult)).toEqual({
      schemaVersion: 1,
      label: "community health",
      message: "87/100",
      color: "#6cc613"
    });

    expect(renderBadgeSvg(communityHealthBadge, communityResult)).toContain("#6cc613");
  });

  it("uses proportional text metrics with consistent horizontal padding", () => {
    const definition = {
      ...shaPinningRequiredBadge,
      label: "secret push protection"
    };
    const svg = renderBadgeSvg(definition, result("enabled"));

    // Label segment: 124 px of text + 10 px padding + 17 px for the logo slot.
    expect(svg).toContain('width="205" height="20"');
    expect(svg).toContain('width="151" height="20" fill="#555"');
    expect(svg).toContain('x="84" y="14" textLength="124" lengthAdjust="spacing"');
    expect(svg).toContain('x="178" y="14" textLength="44" lengthAdjust="spacing"');
  });

  it("draws the shield logo in the label with a fixed fill for every result", () => {
    for (const state of ["enabled", "disabled", "unknown"] as const) {
      const svg = renderBadgeSvg(shaPinningRequiredBadge, result(state));
      expect(svg).toContain('<g transform="translate(5 3) scale(0.02734375)"><path d="M256 56');
      expect(svg).toContain('fill="#4c1"/></g>');
    }
  });

  it("allocates more width to wider glyphs in equal-length labels", () => {
    const narrowSvg = renderBadgeSvg(
      { ...shaPinningRequiredBadge, label: "iiiiiiii" },
      result("enabled")
    );
    const wideSvg = renderBadgeSvg(
      { ...shaPinningRequiredBadge, label: "WWWWWWWW" },
      result("enabled")
    );

    expect(svgWidth(wideSvg)).toBeGreaterThan(svgWidth(narrowSvg));
  });

  it("renders unknown community health when no valid score is available", () => {
    expect(toShieldsJson(communityHealthBadge, result("unknown"))).toMatchObject({
      message: "unknown",
      color: "lightgrey"
    });
  });

  it("escapes SVG label and message text", () => {
    const definition = {
      ...shaPinningRequiredBadge,
      label: "SHA <actions>"
    };
    const svg = renderBadgeSvg(definition, {
      ...result("not & enforced"),
      details: {
        ignored: "<script>"
      }
    });

    expect(svg).toContain("SHA &lt;actions&gt;");
    expect(svg).toContain("not &amp; enforced");
    expect(svg).not.toContain("<script>");
  });
});

function result(result: BadgeResult["result"]): BadgeResult {
  return {
    badgeId: shaPinningRequiredBadge.id,
    owner: "OWNER",
    repo: "REPO",
    repository: {
      owner: "OWNER",
      repo: "REPO",
      full_name: "OWNER/REPO"
    },
    result,
    source: shaPinningRequiredBadge.source,
    checked_at: "2026-05-30T00:00:00.000Z",
    details: {}
  };
}

function svgWidth(svg: string): number {
  return Number(svg.match(/^<svg[^>]+ width="(\d+)"/)?.[1]);
}
