export const EXTERNAL_AGENT_DEFS = [
  { id: 'claude_code', label: 'Claude Code', skillsSegments: ['.claude', 'skills'], scanLabel: 'claude', scanPriority: 5 },
  { id: 'codex', label: 'Codex', skillsSegments: ['.codex', 'skills'], scanLabel: 'codex', scanPriority: 3 },
  { id: 'opencode', label: 'OpenCode', skillsSegments: ['.config', 'opencode', 'skills'], scanLabel: 'opencode', scanPriority: 6 },
  { id: 'grok_build', label: 'Grok Build', skillsSegments: ['.grok', 'skills'], scanLabel: 'grok-build', scanPriority: 7 },
  { id: 'pi', label: 'Pi', skillsSegments: ['.pi', 'agent', 'skills'], scanLabel: 'pi', scanPriority: 8 },
  { id: 'fx', label: 'fx', skillsSegments: ['.agents', 'skills'], scanLabel: 'agents', scanPriority: 2 },
  { id: 'cursor', label: 'Cursor', skillsSegments: ['.cursor', 'skills'], scanLabel: 'cursor', scanPriority: 4 },
  { id: 'muse', label: 'Muse Code', skillsSegments: ['.config', 'muse', 'skills'], scanLabel: 'muse', scanPriority: 9 },
  { id: 'antigravity', label: 'Antigravity', skillsSegments: ['.gemini', 'config', 'skills'], scanLabel: 'antigravity', scanPriority: 10 },
  { id: 'kiro', label: 'Kiro', skillsSegments: ['.kiro', 'skills'], scanLabel: 'kiro', scanPriority: 11 },
] as const;

export type ExternalAgent = (typeof EXTERNAL_AGENT_DEFS)[number]['id'];

export const EXTERNAL_AGENT_IDS: readonly ExternalAgent[] = EXTERNAL_AGENT_DEFS.map((agent) => agent.id);

export type AgentTargets = { notis: boolean } & Record<ExternalAgent, boolean>;

export const ALL_AGENT_TARGET_KEYS: ReadonlyArray<keyof AgentTargets> = ['notis', ...EXTERNAL_AGENT_IDS];

/**
 * Per-agent evidence of a readable managed link. `true` means the link carries the
 * skill's folder name. A string means the link carries that name instead: a native
 * skill's mirror folder is `native-<id>`, but its agent link carries its readable
 * skill name. Older clients only act on `true`, so they never read a renamed link
 * as a missing one.
 */
export type VerifiedAgentLinks = Partial<Record<keyof AgentTargets, boolean | string>>;

export interface NativeSkillReference {
  kind: 'native_standalone_skill';
  skill_id: string;
  access_revision: number;
  version: { revision: number; digest: string };
}

export interface SyncedSkill {
  cloudId: string;
  nativeReference?: NativeSkillReference;
  nativeDisplayName?: string;
  nativeScope?: string;
  nativeSettingsRevision?: number;
  /** Retain managed provenance even when its cloud access is removed. */
  nativeUnavailable?: boolean;
  folderHash: string;
  agentTargets: AgentTargets;
  /** Actual readable managed links, never inferred from desired targets. */
  verifiedAgentLinks?: VerifiedAgentLinks;
  cloudUpdatedAt?: string;
  /** Content accepted on disk; independent of server-specific folder hash formats. */
  cloudContentHash?: string;
  /** Relative paths the last successful write put in this folder. Anything else in
   * the folder was created locally (a running skill's output) and survives the next
   * cloud write; anything listed here that the cloud later drops is deleted. */
  appliedFiles?: string[];
  /** `skill_folder_hash` of the cloud revision a successful write actually applied.
   * The server may compute that hash with a different construction than the local
   * folder hash (bundle-entry hashes do), so only cloud-to-cloud comparison tells
   * "the cloud moved" apart from "the two sides hash differently". */
  appliedCloudFolderHash?: string;
  syncedAt: string;
}

export interface NotisSyncState {
  version: 1;
  lastSyncedAt: string | null;
  skills: Record<string, SyncedSkill>;
  /** Historical folder aliases are provenance, never authority or write pins. */
  nativeHistory?: Record<string, { names: string[] }>;
  /** Server snapshot version from the last complete, error-free sync pull. */
  lastPullSnapshotVersion?: string;
  /** Whether the last pull linked external agent folders (switching requires a full sync). */
  lastPullLinkAgentFolders?: boolean;
  /** Curated skill names from the last full pull, used to protect curated skills during local-change checks. */
  curatedSkillNames?: string[];
}

/** A successful write, plus the paths it put on disk so the next one can tell
 * cloud-managed files apart from whatever ran inside the folder since. */
export interface SkillWriteOutcome {
  written: true;
  appliedFiles: string[];
}

export interface LocalSkill {
  name: string;
  skillMd: string;
  description: string;
  folderHash: string;
  directoryPath: string;
  sourceUrl?: string;
  bundleFiles?: BundleFile[];
  cloudId?: string;
  nativeReference?: NativeSkillReference;
  displayName?: string;
  nativeScope?: string;
  nativeFilesCurrent?: boolean;
  nativeBaseFolderHash?: string;
  /** Every file the identity marker says the last native write applied, the marker included. */
  nativeManagedFiles?: string[];
}

export interface BundleFile {
  path: string;
  content_b64: string;
}

export interface CloudSkill {
  updated_at?: string;
  id: string;
  name: string;
  description: string | null;
  skill_md: string | null;
  agent_targets?: Partial<AgentTargets> | null;
  skill_folder_hash?: string | null;
  /** Where the Skill came from. Provenance only: sync never downloads it (SKL-059). */
  skill_source_url?: string | null;
  bundle_files?: BundleFile[] | null;
  bundle_hydration_failed?: boolean | null;
  source: string;
  status: string;
  native_reference?: NativeSkillReference;
  display_name?: string;
  native_scope?: string;
  native_settings?: { revision: number; enabled: boolean; agent_targets: AgentTargets; updated_at: string };
}

export interface SyncSettings {
  skill_sync_protocol?: number;
  sync_scope?: string;
  sync_namespace?: string | null;
  agent_targets_conditional_updates?: boolean;
  /** Server-verified canonical Notis account id used to scope local mirrors. */
  user_id?: string;
  sync_enabled: boolean;
  last_synced_at: string | null;
}

export interface EntitlementAccessDetail {
  status: "error";
  code: "entitlement_upgrade_required";
  upgrade_required: true;
  entitlement: string;
  required_plan: string;
  upgrade_url: string;
  message: string;
  next_action: Record<string, unknown>;
}

export interface SyncPullResponse {
  skill_sync_protocol?: number;
  sync_scope?: string;
  sync_namespace?: string | null;
  skills: CloudSkill[];
  sync_enabled: boolean;
  last_synced_at: string | null;
  /** Server-computed fingerprint of the full pull inventory. */
  snapshot_version?: string | null;
  /** True when `known_snapshot_version` matched and the server omitted the unchanged skill payloads. */
  unchanged?: boolean;
  /** Legacy servers could return a successful empty denial. Current servers
   * return HTTP 403; either form must preserve existing local state. */
  entitlement_access?: EntitlementAccessDetail;
}

/** A skill the server could not sync, with a user-facing reason (e.g. an invalid
 * SKILL.md description rejected by OpenAI). One bad skill no longer fails the batch. */
export interface SkillSyncFailure {
  name: string;
  error: string;
  /** HTTP status of a refused upload, when the push itself was answered non-2xx. */
  status?: number;
  /** Classified cause (e.g. `edge_blocked`, `http_413`, `skill_too_large`); never a response body. */
  code?: string;
  /** `skill_too_large`: the Skill's upload size and the largest size the server accepts. */
  size_bytes?: number;
  limit_bytes?: number;
}

export interface SyncPushResponse {
  skills: unknown[];
  failed?: SkillSyncFailure[];
}

export const DEFAULT_AGENT_TARGETS: AgentTargets = {
  notis: true,
  claude_code: true,
  codex: true,
  opencode: true,
  grok_build: true,
  pi: true,
  fx: true,
  cursor: true,
  muse: true,
  antigravity: true,
  kiro: true,
};

export function normalizeAgentTargets(targets?: Partial<AgentTargets> | null): AgentTargets {
  const normalized = {} as AgentTargets;
  for (const key of ALL_AGENT_TARGET_KEYS) {
    normalized[key] = Boolean(targets?.[key] ?? DEFAULT_AGENT_TARGETS[key]);
  }
  return normalized;
}
