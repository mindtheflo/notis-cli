import { proxyTokenCommand } from './ai-proxy.js';
import { toolsCommandSpecs } from './tools.js';
import { metaCommandSpecs } from './meta.js';
import { onboardingCommandSpecs } from './onboarding.js';
import { diagnosticCommandSpecs } from './diagnostics.js';
import { smokeCommandSpecs } from './smoke.js';
import { authCommandSpecs } from './auth.js';
import { profileCommandSpecs } from './profile.js';
import { handoverCommandSpecs } from './handover.js';
import { agentsCommandSpecs } from './agents.js';
import { skillsCommandSpecs } from './skills.js';
import { spacesCommandSpecs } from './spaces.js';
import { commentsCommandSpecs } from './comments.js';
import { documentsCommandSpecs } from './documents.js';
import { viewsCommandSpecs } from './views.js';
import { filesCommandSpecs } from './files.js';
import { ccCommandSpecs } from './cc.js';
import { computerCommandSpecs } from './computer.js';
import { repositorySecretsCommandSpecs } from './repository-secrets.js';
import { vaultCommandSpecs } from './vault.js';
import { githubKeeperCommandSpecs } from './github-keeper.js';
import { infraCommandSpecs } from './infra.js';
import { envCommandSpecs } from './env.js';
import { mcpCallCommandSpecs } from './mcp-call.js';

export const GROUP_SUMMARIES = {
  'ai-proxy': 'Use your connected coding subscriptions from local clients.',
  cc: 'Run commands and background jobs on your Cloud Computer.',
  job: 'Check, read and stop background jobs.',
  computer: 'Check, restart or open SSH to your Cloud Computer.',
  vault: 'Store personal, Space and repository keys encrypted in Notis Vault and run commands with them safely.',
  github: 'Get coding credentials and check release pull requests through Key Keeper.',
  render: 'Operate approved Render services through Key Keeper.',
  supabase: 'Read the pinned Supabase project through Key Keeper.',
  cloudflare: 'Inspect allowed Cloudflare resources through Key Keeper.',
  boat: 'Manage scoped Boat sandboxes through Key Keeper.',
  env: 'Manage hosting, website, and code environment settings through the Key Keeper without reading secrets.',
  'repository-secrets': 'Keep variables and env files encrypted for your team and run commands with them as environment variables.',
  files: 'Upload local files for native records with verified byte receipts, and put files of any size in your Notis drive.',
  views: 'Discover and render the views you can open.',
  spaces: 'Build independent Spaces and their declared capabilities.',
  comments: 'List, read, answer, reply to and manage Space comment threads with Portal parity.',
  documents: 'Read, compare and restore saved document versions, and manage the documents Bin.',
  agents: 'Install Notis context into local agents.',
  handover: 'Hand the branch you are on to a Notis agent, hosted or Codex/Claude in the cloud.',
  tools: 'Discover and execute generic tools exposed through Notis.',
  skills: 'List, edit and link Notis Skills, and keep local-agent skills synchronized.',
  profile: 'Switch between signed-in accounts and their API endpoints.',
  debug: 'Inspect effective runtime context, worker identity, and trace costs.',
  smoke: 'Run deterministic connected-service smoke tests with guaranteed cleanup.',
};

export const COMMAND_SPECS = [
  proxyTokenCommand,
  ...authCommandSpecs,
  ...profileCommandSpecs,
  ...onboardingCommandSpecs,
  ...agentsCommandSpecs,
  ...skillsCommandSpecs,
  ...spacesCommandSpecs,
  ...commentsCommandSpecs,
  ...documentsCommandSpecs,
  ...viewsCommandSpecs,
  ...filesCommandSpecs,
  ...ccCommandSpecs,
  ...computerCommandSpecs,
  ...vaultCommandSpecs,
  ...envCommandSpecs,
  ...infraCommandSpecs,
  ...githubKeeperCommandSpecs,
  ...repositorySecretsCommandSpecs,
  ...handoverCommandSpecs,
  ...toolsCommandSpecs,
  ...diagnosticCommandSpecs,
  ...smokeCommandSpecs,
  ...mcpCallCommandSpecs,
  ...metaCommandSpecs,
];
