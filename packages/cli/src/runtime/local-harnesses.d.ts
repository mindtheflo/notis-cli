export type LocalHarnessId =
  | 'claude_code'
  | 'codex'
  | 'opencode'
  | 'grok_build'
  | 'pi'
  | 'fx'
  | 'cursor'
  | 'muse'
  | 'antigravity'
  | 'kiro';

export type LocalHarnessCliId =
  | 'claude-code'
  | 'codex'
  | 'opencode'
  | 'grok-build'
  | 'pi'
  | 'fx'
  | 'cursor'
  | 'muse'
  | 'antigravity'
  | 'kiro';

export interface LocalHarnessSpec {
  readonly id: LocalHarnessId;
  readonly cliId: LocalHarnessCliId;
  readonly label: string;
  readonly rootSegments: readonly string[];
  readonly skillsSegments: readonly string[];
  readonly instructionsSegments: readonly string[];
  readonly instructionsFormat: 'markdown' | 'codex' | 'cursor_mdc';
  readonly settingsSegments?: readonly string[];
  readonly hooksSegments: readonly string[] | null;
  readonly memoryHooks: 'claude' | 'codex' | null;
  readonly scanLabel: string;
  readonly scanPriority: number;
}

export declare const LOCAL_HARNESSES: readonly LocalHarnessSpec[];
export declare const LOCAL_HARNESS_IDS: readonly LocalHarnessId[];
export declare const LOCAL_HARNESS_CLI_IDS: readonly LocalHarnessCliId[];
export declare const MEMORY_HOOK_CLI_IDS: readonly LocalHarnessCliId[];

export declare function localHarnessById(id: string): LocalHarnessSpec | null;
export declare function localHarnessByCliId(cliId: string): LocalHarnessSpec | null;
export declare function extraAntigravitySkillDirs(home?: string): string[];
export declare function localHarnessSkillDirs(home?: string): Record<LocalHarnessId, string>;
export declare function allLocalHarnessSkillDirs(home?: string): string[];
