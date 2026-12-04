import { communityHealthBadge } from "./community-health.js";
import { coverageMinimumBadge } from "./coverage-minimum.js";
import {
  defaultBranchDeletionBlockedBadge,
  defaultBranchForcePushesBlockedBadge,
  defaultBranchLinearHistoryRequiredBadge,
  defaultBranchPullRequestRequiredBadge,
  defaultBranchSignedCommitsRequiredBadge,
  defaultBranchStatusChecksRequiredBadge,
  secretAlertResolutionBadge
} from "./default-branch-rules.js";
import { immutableReleasesBadge } from "./immutable-releases.js";
import {
  secretPushProtectionEnabledBadge,
  secretScanningEnabledBadge
} from "./secret-protection.js";
import { shaPinningRequiredBadge } from "./sha-pinning-required.js";
import type { BadgeDefinition } from "./types.js";
import { webCommitSignoffRequiredBadge } from "./web-commit-signoff.js";

const definitions = [
  immutableReleasesBadge,
  shaPinningRequiredBadge,
  webCommitSignoffRequiredBadge,
  communityHealthBadge,
  coverageMinimumBadge,
  secretScanningEnabledBadge,
  secretPushProtectionEnabledBadge,
  secretAlertResolutionBadge,
  defaultBranchForcePushesBlockedBadge,
  defaultBranchSignedCommitsRequiredBadge,
  defaultBranchLinearHistoryRequiredBadge,
  defaultBranchDeletionBlockedBadge,
  defaultBranchPullRequestRequiredBadge,
  defaultBranchStatusChecksRequiredBadge
] satisfies BadgeDefinition[];

export const badgeDefinitions: readonly BadgeDefinition[] = definitions;

export function getBadgeDefinition(badgeId: string): BadgeDefinition | undefined {
  return definitions.find((definition) => definition.id === badgeId);
}
