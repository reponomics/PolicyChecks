import { createHmac } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import worker from "../cloudflare/policychecks-worker.js";

const webhookSecret = "test-webhook-secret";
const maxBodyBytes = 256 * 1024;
// Webhook requests must work even when badge-serving credentials are unavailable.
const env = { GITHUB_APP_ID: "", GITHUB_WEBHOOK_SECRET: webhookSecret };

function signatureFor(body: string): string {
  return `sha256=${createHmac("sha256", webhookSecret).update(body).digest("hex")}`;
}

function webhookRequest(body: string, overrides: Record<string, string | undefined> = {}) {
  const headers = new Headers({
    "content-type": "application/json",
    "x-github-event": "ping",
    "x-github-delivery": "delivery-1",
    "x-hub-signature-256": signatureFor(body)
  });
  for (const [name, value] of Object.entries(overrides)) {
    if (value === undefined) {
      headers.delete(name);
    } else {
      headers.set(name, value);
    }
  }
  return new Request("https://policychecks.example.test/github/webhook", {
    method: "POST",
    headers,
    body
  });
}

describe("Cloudflare Worker webhooks", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected network request")));
  });

  afterEach(() => {
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("accepts a signed ping without GitHub App credentials or API calls", async () => {
    const response = await worker.fetch(webhookRequest('{"zen":"hello"}'), env);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      event: "ping",
      delivery: "delivery-1"
    });
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it.each([undefined, "sha1=bad", "sha256=not-hex", `sha256=${"0".repeat(64)}`])(
    "rejects a missing, malformed, or incorrect signature: %s",
    async (signature) => {
      const response = await worker.fetch(
        webhookRequest("{}", { "x-hub-signature-256": signature }),
        env
      );

      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toEqual({ ok: false, error: "invalid_signature" });
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    }
  );

  it("rejects a signature computed over different payload bytes", async () => {
    const response = await worker.fetch(
      webhookRequest('{"action":"cancelled"}', {
        "x-hub-signature-256": signatureFor('{"action":"purchased"}')
      }),
      env
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ ok: false, error: "invalid_signature" });
  });

  it.each(["{", "null", "[]", '"text"'])("rejects invalid object payloads: %s", async (body) => {
    const response = await worker.fetch(webhookRequest(body), env);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ ok: false, error: "invalid_json" });
  });

  it.each([undefined, "   "])("rejects a missing or blank event: %s", async (event) => {
    const response = await worker.fetch(webhookRequest("{}", { "x-github-event": event }), env);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ ok: false, error: "missing_event" });
  });

  it("uses an unknown delivery ID when no delivery header was supplied", async () => {
    const response = await worker.fetch(
      webhookRequest("{}", { "x-github-delivery": undefined }),
      env
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      event: "ping",
      delivery: "unknown"
    });
  });

  it.each([
    ["marketplace_purchase", "purchased", false],
    ["marketplace_purchase", "cancelled", false],
    ["marketplace_purchase", "changed", true],
    ["installation", "created", true],
    ["marketplace_purchase", undefined, true],
    ["marketplace_purchase", "   ", true]
  ] as const)("acknowledges %s/%s with ignored=%s", async (event, action, ignored) => {
    const response = await worker.fetch(
      webhookRequest(JSON.stringify({ action }), { "x-github-event": event }),
      env
    );

    expect(response.status).toBe(202);
    const expectedAction = action?.trim() ? { action } : {};
    await expect(response.json()).resolves.toEqual({
      ok: true,
      event,
      delivery: "delivery-1",
      ...expectedAction,
      ignored
    });
  });

  it.each([true, false])("accepts exactly 256 KiB with Content-Length=%s", async (withLength) => {
    const body = JSON.stringify({ value: "x".repeat(maxBodyBytes - 12) });
    expect(Buffer.byteLength(body)).toBe(maxBodyBytes);
    const response = await worker.fetch(
      webhookRequest(body, { "content-length": withLength ? String(maxBodyBytes) : undefined }),
      env
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ ok: true, event: "ping" });
  });

  it.each([String(maxBodyBytes + 1), undefined, "1", "invalid", "9007199254740992"])(
    "rejects oversized actual bytes with Content-Length=%s",
    async (contentLength) => {
      // Multibyte characters ensure the boundary is enforced in bytes, not characters.
      const body = JSON.stringify({ value: "é".repeat(maxBodyBytes / 2) });
      expect(body.length).toBeLessThan(maxBodyBytes);
      expect(Buffer.byteLength(body)).toBeGreaterThan(maxBodyBytes);
      const response = await worker.fetch(
        webhookRequest(body, { "content-length": contentLength }),
        env
      );

      expect(response.status).toBe(413);
      await expect(response.json()).resolves.toEqual({ ok: false, error: "payload_too_large" });
    }
  );

  it("rejects an oversized declared length before consuming the body", async () => {
    const request = webhookRequest("{}", { "content-length": String(maxBodyBytes + 1) });
    const readBody = vi.spyOn(request, "arrayBuffer");
    const response = await worker.fetch(request, env);

    expect(response.status).toBe(413);
    expect(readBody).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toEqual({ ok: false, error: "payload_too_large" });
  });

  it("returns a public error when the webhook secret is missing", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await worker.fetch(webhookRequest("{}"), {
      ...env,
      GITHUB_WEBHOOK_SECRET: ""
    });

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "internal_error",
      message: "The request failed before the badge could be evaluated."
    });
    expect(log).toHaveBeenCalledOnce();
  });
});
