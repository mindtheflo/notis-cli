import type { BaseSkillReconcileResult } from './base-skills.js';

export interface ReconcileAllSkillsResult {
  baseSkills: string[];
  baseInstalled: number;
  /** Base skills left as installed because that copy is newer. */
  baseKept: number;
  baseLinked: number;
  baseBackups: string[];
}

export interface SkillSyncLockOptions {
  home?: string;
  timeoutMs?: number;
  staleMs?: number;
  deadPidGraceMs?: number;
  pollMs?: number;
  now?: () => number;
  pidNamespace?: string | null;
  isProcessAlive?: (pid: number) => boolean;
}

export function withSkillSyncLock<T>(
  callback: () => Promise<T> | T,
  options?: SkillSyncLockOptions,
): Promise<T>;

export function reconcileAllSkills<T extends object>(options: {
  serverUrl: string;
  jwt: string;
  honorSyncEnabled: boolean;
  userId?: string | null;
  home?: string;
  runAccountSync: (
    serverUrl: string,
    jwt: string,
    dependencies: Record<string, never>,
    options: { honorSyncEnabled: boolean; syncHome?: string; linkAgentFolders?: boolean },
  ) => Promise<T>;
  reconcileBase?: (options: { userId?: string | null; home?: string }) => BaseSkillReconcileResult;
  lockOptions?: Omit<SkillSyncLockOptions, 'home'>;
  /** False syncs the account's own folder only; another account owns the agent folders. */
  linkAgentFolders?: boolean;
}): Promise<T & ReconcileAllSkillsResult>;
