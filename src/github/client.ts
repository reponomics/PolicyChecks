import { request } from "@octokit/request";

import { toGitHubApiError } from "./errors.js";

export interface GitHubRepository {
  id: number;
  default_branch?: string | null;
  web_commit_signoff_required?: boolean | null;
  security_and_analysis?: GitHubRepositorySecurityAndAnalysis;
}

export interface GitHubCommunityProfile {
  health_percentage?: number | null;
  files?: Record<string, unknown> | null;
  content_reports_enabled?: boolean | null;
  updated_at?: string | null;
}

export interface GitHubRepositorySecurityAndAnalysis {
  secret_scanning?: GitHubRepositoryFeatureStatus;
  secret_scanning_push_protection?: GitHubRepositoryFeatureStatus;
  secret_scanning_delegated_bypass?: GitHubRepositoryFeatureStatus | null;
  secret_scanning_delegated_bypass_options?: unknown;
}

export interface GitHubRepositoryFeatureStatus {
  status?: string;
}

export interface GitHubClient {
  getRepository(owner: string, repo: string): Promise<GitHubRepository>;
  getImmutableReleases(owner: string, repo: string): Promise<unknown>;
  getActionsPermissions(owner: string, repo: string): Promise<unknown>;
  getBranchRules(owner: string, repo: string, branch: string): Promise<unknown>;
  getCommunityProfile(owner: string, repo: string): Promise<GitHubCommunityProfile>;
}

export type GitHubRequest = ReturnType<typeof request.defaults>;

export class GitHubRestClient implements GitHubClient {
  constructor(private readonly githubRequest: GitHubRequest) {}

  async getRepository(owner: string, repo: string): Promise<GitHubRepository> {
    return this.getJson<GitHubRepository>("GET /repos/{owner}/{repo}", {
      owner,
      repo
    });
  }

  async getImmutableReleases(owner: string, repo: string): Promise<unknown> {
    return this.getJson("GET /repos/{owner}/{repo}/immutable-releases", {
      owner,
      repo
    });
  }

  async getActionsPermissions(owner: string, repo: string): Promise<unknown> {
    return this.getJson("GET /repos/{owner}/{repo}/actions/permissions", {
      owner,
      repo
    });
  }

  async getBranchRules(owner: string, repo: string, branch: string): Promise<unknown> {
    const perPage = 100;
    const rules: unknown[] = [];

    for (let page = 1; ; page += 1) {
      const pageRules = await this.getJson<unknown>(
        "GET /repos/{owner}/{repo}/rules/branches/{branch}",
        { owner, repo, branch, per_page: perPage, page }
      );

      // Preserve malformed responses so badge evaluation reports unknown rather
      // than treating a partial collection as the complete set of active rules.
      if (!Array.isArray(pageRules)) {
        return pageRules;
      }

      rules.push(...pageRules);
      if (pageRules.length < perPage) {
        return rules;
      }
    }
  }

  async getCommunityProfile(owner: string, repo: string): Promise<GitHubCommunityProfile> {
    return this.getJson<GitHubCommunityProfile>("GET /repos/{owner}/{repo}/community/profile", {
      owner,
      repo
    });
  }

  private async getJson<T>(route: string, parameters: Record<string, string | number>): Promise<T> {
    try {
      const response = await this.githubRequest(route, parameters);
      return response.data as T;
    } catch (error) {
      throw toGitHubApiError(error);
    }
  }
}
