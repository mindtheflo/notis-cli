'use client';

import { useCallback } from 'react';
import { useQuery } from './useQuery';
import { useNotisRuntime } from '../provider';
import { SPACE_VAULT_KEY_NAME, type SpaceVaultKeyAnswer } from '../space';

export type VaultKeyStatus = 'loading' | 'ok' | 'missing' | 'site_disabled' | 'unavailable' | 'error';

export interface UseVaultKeyResult {
  status: VaultKeyStatus;
  /** The key value when `status === 'ok'`, otherwise null. Never logged or persisted by the SDK. */
  value: string | null;
  /** Description from the Space's `keys` declaration (empty when unavailable). */
  description: string;
  /** True while reading the key from the host. */
  loading: boolean;
  error: Error | null;
  /** Re-read the key from the host (for instance after adding it in Settings › Vault). */
  refresh: () => Promise<void>;
}

/**
 * Read a `page: true` Vault key declared in this Space's `defineSpace({ keys })`.
 *
 * ```tsx
 * const stripePk = useVaultKey('STRIPE_PUBLISHABLE_KEY');
 * if (stripePk.status === 'missing' || stripePk.status === 'site_disabled') {
 *   return <MissingVaultKey name="STRIPE_PUBLISHABLE_KEY" description={stripePk.description} siteDisabled={stripePk.status === 'site_disabled'} />;
 * }
 * ```
 *
 * Server-only keys (`page` absent or `false`) are refused by the backend so they never reach the browser.
 * On public Sites, the server returns `status: 'site_disabled'` until an Editor enables Public Site access on
 * the key's Vault page.
 */
export function useVaultKey(name: string): UseVaultKeyResult {
  const runtime = useNotisRuntime();
  const cleanName = typeof name === 'string' ? name.trim() : '';
  const valid = SPACE_VAULT_KEY_NAME.test(cleanName);
  const transport = valid ? runtime?.spaceVault : undefined;

  const query = useQuery<SpaceVaultKeyAnswer | null>(
    ['vault-key', cleanName],
    async () => (transport ? transport.readKey(cleanName) : null),
    { readOnly: true, staleTimeMs: 30_000 },
  );

  const refresh = useCallback(async () => {
    await query.refetch();
  }, [query.refetch]);

  if (!transport) {
    return {
      status: 'unavailable',
      value: null,
      description: '',
      loading: false,
      error: null,
      refresh,
    };
  }

  if (query.loading && !query.data) {
    return {
      status: 'loading',
      value: null,
      description: '',
      loading: true,
      error: null,
      refresh,
    };
  }

  if (query.error) {
    return {
      status: 'error',
      value: null,
      description: '',
      loading: query.loading,
      error: query.error,
      refresh,
    };
  }

  const answer = query.data;
  if (!answer) {
    return {
      status: 'unavailable',
      value: null,
      description: '',
      loading: query.loading,
      error: null,
      refresh,
    };
  }

  return {
    status: answer.status,
    value: answer.status === 'ok' && typeof answer.value === 'string' ? answer.value : null,
    description: answer.description || '',
    loading: query.loading,
    error: null,
    refresh,
  };
}
