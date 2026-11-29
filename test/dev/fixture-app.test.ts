import request from "supertest";
import { describe, expect, it } from "vitest";

import { createFixtureApp } from "../../src/dev/fixture-app.js";

describe("fixture development app", () => {
  const app = createFixtureApp(3_600_000);

  it("starts without GitHub credentials", async () => {
    await request(app).get("/healthz").expect(200).expect({ ok: true });
  });

  it("evaluates badges through deterministic GitHub fixtures", async () => {
    const response = await request(app).get("/github/example/project/info.json").expect(200);

    expect(response.body.badges).toHaveLength(14);
    expect(response.body.badges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ badgeId: "immutable-releases", result: "enabled" }),
        expect.objectContaining({ badgeId: "secret-push-protection-enabled", result: "disabled" }),
        expect.objectContaining({ badgeId: "secret-alert-resolution", result: "enabled" }),
        expect.objectContaining({ badgeId: "community-health", result: "75/100" }),
        expect.objectContaining({ badgeId: "coverage-minimum", result: "95%" })
      ])
    );
  });

  it("renders fixture badge SVGs", async () => {
    const response = await request(app)
      .get("/github/example/project/sha-pinning-required.svg")
      .expect(200)
      .expect("Content-Type", /image\/svg\+xml/);

    const svg = response.text ?? response.body.toString("utf8");
    expect(svg).toContain("SHA pinning");
    expect(svg).toContain("enabled");
  });

  it("serves secret alert resolution in SVG, Shields JSON, and details JSON", async () => {
    const base = "/github/example/project/secret-alert-resolution";
    const svgResponse = await request(app).get(`${base}.svg`).expect(200);
    const svg = svgResponse.text ?? svgResponse.body.toString("utf8");
    expect(svg).toContain('aria-label="secret alert resolution: enabled"');

    const shields = await request(app).get(`${base}.json`).expect(200);
    expect(shields.body).toEqual({
      schemaVersion: 1,
      label: "secret alert resolution",
      message: "enabled",
      color: "brightgreen"
    });

    const details = await request(app).get(`${base}/details.json`).expect(200);
    expect(details.body).toMatchObject({
      badgeId: "secret-alert-resolution",
      result: "enabled",
      details: {
        default_branch: "main",
        matching_rules: [
          {
            type: "require_secret_scanning_alert_resolution",
            parameters: {
              secret_types: ["provider_patterns", "generic_patterns", "custom_patterns"]
            }
          }
        ]
      }
    });
  });

  it("does not expose the authenticated webhook route", async () => {
    await request(app)
      .post("/github/webhook")
      .send({ zen: "Keep it logically awesome." })
      .expect(404);
  });

  it("serves the configured coverage minimum in SVG, Shields JSON, and details JSON", async () => {
    const base = "/github/example/project/coverage-minimum";
    const svgResponse = await request(app).get(`${base}.svg`).expect(200);
    const svg = svgResponse.text ?? svgResponse.body.toString("utf8");
    expect(svg).toContain('aria-label="coverage minimum: 95%"');
    expect(svg).toContain('fill="#4c1"');

    const shields = await request(app).get(`${base}.json`).expect(200);
    expect(shields.body).toEqual({
      schemaVersion: 1,
      label: "coverage minimum",
      message: "95%",
      color: "brightgreen"
    });

    const details = await request(app).get(`${base}/details.json`).expect(200);
    expect(details.body).toMatchObject({
      badgeId: "coverage-minimum",
      result: "95%",
      source: {
        endpoint: "GET /repos/{owner}/{repo}/rules/branches/{branch}"
      },
      details: {
        default_branch: "main",
        minimum_coverage: 95,
        matching_rules: [
          {
            type: "code_coverage",
            parameters: { minimum_coverage: 95 }
          }
        ]
      }
    });
    expect(JSON.stringify(details.body)).not.toContain("max_coverage_drop");
  });
});
