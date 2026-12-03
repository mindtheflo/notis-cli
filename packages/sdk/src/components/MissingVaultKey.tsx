'use client';

import React from 'react';
import { useNotisRuntime } from '../provider';
import { useNotisSettings } from '../hooks/useNotisSettings';

export interface MissingVaultKeyProps {
  /** Declared Vault key name, e.g. `STRIPE_PUBLISHABLE_KEY`. */
  name: string;
  /** Optional description from the Space's `keys` declaration. */
  description?: string;
  /** True when the key exists on this Space, but Public Site access has not been switched on by an Editor. */
  siteDisabled?: boolean;
  /** Optional callback after opening Vault settings or when the viewer wants to retry. */
  onRetry?: () => void;
}

const COPY = {
  en: {
    missingTitle: (name: string) => `${name} is not set yet`,
    missingBody: 'Add this key in Notis Vault and link it to this Space to unlock this view.',
    siteDisabledEditorTitle: (name: string) => `${name} is not enabled for the public Site`,
    siteDisabledEditorBody: 'Open this key in Settings › Vault and turn on Public Site access if visitors should use it.',
    publicUnavailableTitle: 'This feature is not available right now',
    publicUnavailableBody: 'The Space owner needs to finish setting up a required key before visitors can use this part of the page.',
    openVault: 'Open Vault',
    retry: 'Check again',
  },
  fr: {
    missingTitle: (name: string) => `${name} n'est pas encore configurée`,
    missingBody: 'Ajoute cette clé dans le Coffre Notis et lie-la à cet Espace pour activer cette vue.',
    siteDisabledEditorTitle: (name: string) => `${name} n'est pas activée pour le Site public`,
    siteDisabledEditorBody: 'Ouvre cette clé dans Paramètres › Coffre et active l’accès Site public si les visiteurs doivent l’utiliser.',
    publicUnavailableTitle: 'Cette fonctionnalité n’est pas disponible pour le moment',
    publicUnavailableBody: 'Le propriétaire de l’Espace doit terminer la configuration d’une clé requise avant que les visiteurs puissent l’utiliser.',
    openVault: 'Ouvrir le Coffre',
    retry: 'Vérifier à nouveau',
  },
} as const;

/**
 * Standard empty/setup state when a `page: true` Vault key is missing or not enabled for a public Site.
 * Shows an `Open Vault` action to signed-in Editors, and a neutral non-leaking notice to public Site visitors.
 */
export function MissingVaultKey({
  name,
  description,
  siteDisabled = false,
  onRetry,
}: MissingVaultKeyProps) {
  const runtime = useNotisRuntime();
  const settings = useNotisSettings();
  const locale = runtime?.context?.locale === 'fr' ? 'fr' : 'en';
  const copy = COPY[locale];
  const isEditor = runtime?.space?.audience === 'editor' && runtime?.space?.viewAs !== 'public';

  const title = isEditor
    ? (siteDisabled ? copy.siteDisabledEditorTitle(name) : copy.missingTitle(name))
    : copy.publicUnavailableTitle;
  const body = isEditor
    ? (siteDisabled ? copy.siteDisabledEditorBody : copy.missingBody)
    : copy.publicUnavailableBody;

  const handleOpenVault = () => {
    if (!settings.available) return;
    void settings.openSettings({
      page: 'vault',
      space: runtime?.space?.id,
      key: name,
      ...(siteDisabled ? {} : { add: 'variable' as const }),
    });
  };

  return (
    <div
      role="status"
      style={{
        border: '1px solid var(--notis-border, rgba(0, 0, 0, 0.12))',
        borderRadius: '10px',
        padding: '16px',
        background: 'var(--notis-surface-subtle, rgba(0, 0, 0, 0.02))',
        color: 'var(--notis-text-primary, inherit)',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        maxWidth: '460px',
      }}
    >
      <div style={{ fontSize: '14px', fontWeight: 600 }}>{title}</div>
      {isEditor && description ? (
        <div style={{ fontSize: '13px', opacity: 0.78 }}>{description}</div>
      ) : null}
      <div style={{ fontSize: '13px', opacity: 0.72 }}>{body}</div>
      {isEditor && (settings.available || onRetry) ? (
        <div style={{ display: 'flex', gap: '8px', marginTop: '4px', flexWrap: 'wrap' }}>
          {settings.available ? (
            <button
              type="button"
              onClick={handleOpenVault}
              style={{
                fontSize: '13px',
                fontWeight: 500,
                padding: '6px 12px',
                borderRadius: '8px',
                border: '1px solid var(--notis-border, rgba(0, 0, 0, 0.16))',
                background: 'var(--notis-surface, transparent)',
                color: 'inherit',
                cursor: 'pointer',
              }}
            >
              {copy.openVault}
            </button>
          ) : null}
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              style={{
                fontSize: '13px',
                padding: '6px 12px',
                borderRadius: '8px',
                border: '1px solid transparent',
                background: 'transparent',
                color: 'inherit',
                opacity: 0.75,
                cursor: 'pointer',
              }}
            >
              {copy.retry}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
