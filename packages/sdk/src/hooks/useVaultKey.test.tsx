import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NotisProvider } from '../provider';
import { MissingVaultKey } from '../components/MissingVaultKey';
import { settingsNavigation } from './useNotisSettings';
import { SPACE_VAULT_KEY_NAME } from '../space';
import type { NotisRuntime } from '../runtime';

function makeRuntime(overrides: Partial<NotisRuntime> = {}): NotisRuntime {
  return {
    app: { id: 'space-1', name: 'Billing Desk' },
    route: { slug: 'billing', path: '/billing', name: 'Billing Desk' },
    databases: [],
    context: { locale: 'en' },
    ui: {} as NotisRuntime['ui'],
    space: { id: 'space-1', revision: 1, cacheScope: 'test', audience: 'editor', actions: {}, bindings: {} },
    settingsAvailable: true,
    navigate: () => undefined,
    listTools: async () => [],
    callTool: async () => ({} as never),
    request: async () => ({}),
    ...overrides,
  };
}

test('SPACE_VAULT_KEY_NAME validates uppercase env var names', () => {
  assert.equal(SPACE_VAULT_KEY_NAME.test('STRIPE_PUBLISHABLE_KEY'), true);
  assert.equal(SPACE_VAULT_KEY_NAME.test('lowercase'), false);
  assert.equal(SPACE_VAULT_KEY_NAME.test('123_KEY'), false);
});

test('settingsNavigation accepts vault targets alongside cloud-computer targets', () => {
  const vaultNav = settingsNavigation({ page: 'vault', space: 'space-1', key: 'STRIPE_PK', add: 'variable' });
  assert.deepEqual(vaultNav, {
    kind: 'settings',
    page: 'vault',
    space: 'space-1',
    key: 'STRIPE_PK',
    add: 'variable',
  });
  const legacyNav = settingsNavigation({ page: 'cloud-computer', section: 'repository-secrets', repository: 'notis' });
  assert.deepEqual(legacyNav, {
    kind: 'settings',
    page: 'cloud-computer',
    section: 'repository-secrets',
    repository: 'notis',
  });
});

test('MissingVaultKey renders editor setup copy with Open Vault button in EN and FR', () => {
  const htmlEn = renderToStaticMarkup(
    <NotisProvider runtime={makeRuntime()}>
      <MissingVaultKey name="STRIPE_PK" description="Publishable checkout key" />
    </NotisProvider>,
  );
  assert.match(htmlEn, /STRIPE_PK is not set yet/);
  assert.match(htmlEn, /Publishable checkout key/);
  assert.match(htmlEn, /Open Vault/);

  const htmlFr = renderToStaticMarkup(
    <NotisProvider runtime={makeRuntime({ context: { locale: 'fr' } })}>
      <MissingVaultKey name="STRIPE_PK" siteDisabled />
    </NotisProvider>,
  );
  assert.match(htmlFr, /STRIPE_PK n&#x27;est pas activée pour le Site public/);
  assert.match(htmlFr, /Ouvrir le Coffre/);
});

test('MissingVaultKey hides internal key name and Open Vault button from public Site visitors', () => {
  const htmlPublic = renderToStaticMarkup(
    <NotisProvider
      runtime={makeRuntime({
        space: { id: 'space-1', revision: 1, cacheScope: 'pub', audience: 'public', actions: {}, bindings: {} },
        settingsAvailable: false,
      })}
    >
      <MissingVaultKey name="STRIPE_PK" description="Internal secret desc" siteDisabled />
    </NotisProvider>,
  );
  assert.doesNotMatch(htmlPublic, /STRIPE_PK/);
  assert.doesNotMatch(htmlPublic, /Open Vault/);
  assert.match(htmlPublic, /This feature is not available right now/);
});
