import { defineSpecimen } from '../../specimen';
import { MissingVaultKey, NotisProvider } from '../../../src';
import { bookRuntime } from '../../fixtures/documents/runtimes';
import { Code, Example } from '../../fixtures/documents/layout';

export const specimen = defineSpecimen({
  id: 'missing-vault-key',
  name: 'MissingVaultKey',
  group: 'documents',
  from: '@notis/sdk',
  covers: ['MissingVaultKey'],
  summary: 'Shown when a Space needs a Vault key that is not saved yet, or not turned on for its public Site.',
  states: [
    {
      id: 'missing',
      label: 'Key missing: opens Settings > Vault for this Space',
      render: ({ lang }) => (
        <Example caption={<Code>{'<MissingVaultKey name="MAPBOX_PUBLIC_TOKEN" description="Mapbox map style token" />'}</Code>}>
          <NotisProvider runtime={bookRuntime(lang)}>
            <MissingVaultKey
              name="MAPBOX_PUBLIC_TOKEN"
              description="Mapbox map style token"
            />
          </NotisProvider>
        </Example>
      ),
    },
    {
      id: 'site-disabled',
      label: 'Public Site visitor when the key is not allowed on the public Site',
      render: ({ lang }) => (
        <Example caption={<Code>{'<MissingVaultKey name="MAPBOX_PUBLIC_TOKEN" siteDisabled />'}</Code>}>
          <NotisProvider runtime={bookRuntime(lang)}>
            <MissingVaultKey
              name="MAPBOX_PUBLIC_TOKEN"
              description="Mapbox map style token"
              siteDisabled
            />
          </NotisProvider>
        </Example>
      ),
    },
  ],
});
