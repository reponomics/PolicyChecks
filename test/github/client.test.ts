import { describe, expect, it, vi } from "vitest";

import { GitHubRestClient, type GitHubRequest } from "../../src/github/client.js";
import { GitHubApiError } from "../../src/github/errors.js";

function clientReturning(data: unknown): {
  client: GitHubRestClient;
  request: ReturnType<typeof vi.fn>;
} {
  const request = vi.fn(async () => ({ data, status: 200 }));
  return { client: new GitHubRestClient(request as unknown as GitHubRequest), request };
}

describe("GitHubRestClient", () => {
  it("getRepository requests the repo route and returns data", async () => {
    const { client, request } = clientReturning({ id: 7, default_branch: "main" });

    const repo = await client.getRepository("OWNER", "REPO");

    expect(repo).toEqual({ id: 7, default_branch: "main" });
    expect(request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}", {
      owner: "OWNER",
      repo: "REPO"
    });
  });

  it("getImmutableReleases requests the immutable-releases route", async () => {
    const { client, request } = clientReturning({ enabled: true });

    await expect(client.getImmutableReleases("OWNER", "REPO")).resolves.toEqual({ enabled: true });
    expect(request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/immutable-releases", {
      owner: "OWNER",
      repo: "REPO"
    });
  });

  it("getActionsPermissions requests the actions permissions route", async () => {
    const { client, request } = clientReturning({ sha_pinning_required: true });

    await expect(client.getActionsPermissions("OWNER", "REPO")).resolves.toEqual({
      sha_pinning_required: true
    });
    expect(request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/actions/permissions", {
      owner: "OWNER",
      repo: "REPO"
    });
  });

  it("getBranchRules requests the branch rules route", async () => {
    const { client, request } = clientReturning([{ type: "non_fast_forward" }]);

    await expect(client.getBranchRules("OWNER", "REPO", "main")).resolves.toEqual([
      { type: "non_fast_forward" }
    ]);
    expect(request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/rules/branches/{branch}", {
      owner: "OWNER",
      repo: "REPO",
      branch: "main",
      per_page: 100,
      page: 1
    });
    expect(request).toHaveBeenCalledOnce();
  });

  it("collects branch rules beyond the first page", async () => {
    const firstPage = Array.from({ length: 100 }, (_, id) => ({
      type: "pull_request",
      ruleset_id: id
    }));
    const secretRule = {
      type: "require_secret_scanning_alert_resolution",
      parameters: { secret_types: ["provider_patterns"] }
    };
    const request = vi
      .fn()
      .mockResolvedValueOnce({ data: firstPage })
      .mockResolvedValueOnce({ data: [secretRule] });
    const client = new GitHubRestClient(request as unknown as GitHubRequest);

    await expect(client.getBranchRules("OWNER", "REPO", "release/main")).resolves.toEqual([
      ...firstPage,
      secretRule
    ]);
    expect(request).toHaveBeenNthCalledWith(
      2,
      "GET /repos/{owner}/{repo}/rules/branches/{branch}",
      { owner: "OWNER", repo: "REPO", branch: "release/main", per_page: 100, page: 2 }
    );
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("finishes a full last page after an empty next page", async () => {
    const rules = Array.from({ length: 100 }, () => ({ type: "required_signatures" }));
    const request = vi
      .fn()
      .mockResolvedValueOnce({ data: rules })
      .mockResolvedValueOnce({ data: [] });
    const client = new GitHubRestClient(request as unknown as GitHubRequest);

    await expect(client.getBranchRules("OWNER", "REPO", "main")).resolves.toEqual(rules);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([null, { message: "unexpected response" }])(
    "preserves malformed later pages instead of returning partial rules: %j",
    async (malformed) => {
      const request = vi
        .fn()
        .mockResolvedValueOnce({
          data: Array.from({ length: 100 }, () => ({ type: "pull_request" }))
        })
        .mockResolvedValueOnce({ data: malformed });
      const client = new GitHubRestClient(request as unknown as GitHubRequest);

      await expect(client.getBranchRules("OWNER", "REPO", "main")).resolves.toEqual(malformed);
      expect(request).toHaveBeenCalledTimes(2);
    }
  );

  it("rejects later-page failures rather than returning partial branch rules", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({
        data: Array.from({ length: 100 }, () => ({ type: "pull_request" }))
      })
      .mockRejectedValueOnce({ status: 403, message: "Forbidden" });
    const client = new GitHubRestClient(request as unknown as GitHubRequest);

    await expect(client.getBranchRules("OWNER", "REPO", "main")).rejects.toMatchObject({
      status: 403,
      kind: "forbidden"
    });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("getCommunityProfile requests the community profile route", async () => {
    const { client, request } = clientReturning({ health_percentage: 87 });

    await expect(client.getCommunityProfile("OWNER", "REPO")).resolves.toEqual({
      health_percentage: 87
    });
    expect(request).toHaveBeenCalledWith("GET /repos/{owner}/{repo}/community/profile", {
      owner: "OWNER",
      repo: "REPO"
    });
  });

  it("translates request failures into a GitHubApiError", async () => {
    const request = vi.fn(async () => {
      throw { status: 404, message: "nope" };
    });
    const client = new GitHubRestClient(request as unknown as GitHubRequest);
    const call = client.getRepository("OWNER", "REPO");

    await expect(call).rejects.toBeInstanceOf(GitHubApiError);
    await expect(call).rejects.toMatchObject({
      status: 404,
      kind: "not_found"
    });
    expect(request).toHaveBeenCalledOnce();
  });
});
