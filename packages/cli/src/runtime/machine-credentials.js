// Machine credentials (`~/.notis/machine.json`, mode 0600) and OS background-service
// definitions (macOS launchd / Linux systemd --user) for `notis computer register`,
// `notis computer start`, `notis computer disconnect`, and `notis computer install`.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolveCliConfigFile, withConfigFileWriteLock } from './config-lock.js';

export const MACHINE_CREDENTIALS_VERSION = 1;
export const LAUNCHD_LABEL = 'ai.notis.machine-daemon';
export const SYSTEMD_SERVICE_NAME = 'notis-machine-daemon.service';

export function machineCredentialsFile(configFile = resolveCliConfigFile()) {
  return join(dirname(configFile), 'machine.json');
}

export function normalizeApiOrigin(apiBase) {
  const raw = String(apiBase || '').trim().replace(/\/+$/, '');
  if (!raw) return 'default';
  try {
    const parsed = new URL(raw);
    return `${parsed.protocol}//${parsed.host}`.toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
}

function readRawStore(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.version === MACHINE_CREDENTIALS_VERSION) {
      return {
        version: MACHINE_CREDENTIALS_VERSION,
        entries: parsed.entries && typeof parsed.entries === 'object' && !Array.isArray(parsed.entries)
          ? parsed.entries
          : {},
      };
    }
  } catch {
    // Missing or unreadable file: start empty.
  }
  return { version: MACHINE_CREDENTIALS_VERSION, entries: {} };
}

function writeRawStore(file, store) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(temp, 0o600);
  } catch {
    // Best effort on platforms where chmod differs.
  }
  renameSync(temp, file);
}

export function readMachineCredentials({ configFile = resolveCliConfigFile(), apiBase } = {}) {
  const file = machineCredentialsFile(configFile);
  const store = readRawStore(file);
  const key = normalizeApiOrigin(apiBase);
  if (store.entries[key]) {
    return { ...store.entries[key], api_origin: key };
  }
  if (!apiBase) {
    const keys = Object.keys(store.entries);
    if (keys.length === 1) {
      return { ...store.entries[keys[0]], api_origin: keys[0] };
    }
  }
  return null;
}

export function listMachineCredentials({ configFile = resolveCliConfigFile() } = {}) {
  const file = machineCredentialsFile(configFile);
  const store = readRawStore(file);
  return Object.entries(store.entries).map(([origin, entry]) => ({ ...entry, api_origin: origin }));
}

export function writeMachineCredentials(record, { configFile = resolveCliConfigFile() } = {}) {
  const file = machineCredentialsFile(configFile);
  const key = normalizeApiOrigin(record.api_base || record.api_origin);
  return withConfigFileWriteLock(configFile, () => {
    const store = readRawStore(file);
    store.entries[key] = {
      computer_id: record.computer_id,
      computer_name: record.computer_name,
      machine_token: record.machine_token,
      api_base: String(record.api_base || '').trim().replace(/\/+$/, ''),
      registration_source: record.registration_source || 'cli',
      privilege_mode: record.privilege_mode || 'sandboxed',
      use_central_ai_proxy: record.use_central_ai_proxy !== false,
      local_endpoint_port: record.local_endpoint_port ?? null,
      registered_at: record.registered_at || new Date().toISOString(),
    };
    writeRawStore(file, store);
    return { ...store.entries[key], api_origin: key };
  });
}

export function removeMachineCredentials({ configFile = resolveCliConfigFile(), apiBase, computerId } = {}) {
  const file = machineCredentialsFile(configFile);
  return withConfigFileWriteLock(configFile, () => {
    const store = readRawStore(file);
    let removed = false;
    const targetOrigin = apiBase ? normalizeApiOrigin(apiBase) : null;
    for (const [origin, entry] of Object.entries(store.entries)) {
      const originMatches = !targetOrigin || origin === targetOrigin;
      const idMatches = !computerId || entry?.computer_id === computerId;
      if (originMatches && idMatches) {
        delete store.entries[origin];
        removed = true;
      }
    }
    if (removed) {
      writeRawStore(file, store);
    }
    return removed;
  });
}

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function renderLaunchdPlist({
  nodePath = process.execPath,
  cliPath = process.argv[1],
  profileName,
  configFile,
  logDir = join(homedir(), '.notis', 'logs'),
} = {}) {
  const programArgs = [nodePath, cliPath];
  if (profileName) {
    programArgs.push('--profile', profileName);
  }
  programArgs.push('computer', 'start');
  const envEntries = [];
  if (configFile) {
    envEntries.push(`    <key>NOTIS_CLI_CONFIG_FILE</key>\n    <string>${xmlEscape(configFile)}</string>`);
  }
  const envSection = envEntries.length
    ? `  <key>EnvironmentVariables</key>\n  <dict>\n${envEntries.join('\n')}\n  </dict>\n`
    : '';
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key>`,
    `  <string>${LAUNCHD_LABEL}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...programArgs.map((arg) => `    <string>${xmlEscape(arg)}</string>`),
    '  </array>',
    envSection.trimEnd(),
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    `  <key>StandardOutPath</key>`,
    `  <string>${xmlEscape(join(logDir, 'machine-daemon.out.log'))}</string>`,
    `  <key>StandardErrorPath</key>`,
    `  <string>${xmlEscape(join(logDir, 'machine-daemon.err.log'))}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].filter((line) => line !== '').join('\n') + '\n';
}

export function renderSystemdUnit({
  nodePath = process.execPath,
  cliPath = process.argv[1],
  profileName,
  configFile,
} = {}) {
  const quoteArg = (arg) => `"${String(arg).replace(/(["\\])/g, '\\$1')}"`;
  const args = [nodePath, cliPath];
  if (profileName) {
    args.push('--profile', profileName);
  }
  args.push('computer', 'start');
  return [
    '[Unit]',
    'Description=Notis Local Computer Environment Daemon',
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    ...(configFile ? [`Environment=NOTIS_CLI_CONFIG_FILE=${quoteArg(configFile)}`] : []),
    `ExecStart=${args.map(quoteArg).join(' ')}`,
    'Restart=always',
    'RestartSec=3',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

export function serviceDefinitionPath({ platform = process.platform, home = homedir() } = {}) {
  if (platform === 'darwin') {
    return join(home, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
  }
  if (platform === 'linux') {
    return join(home, '.config', 'systemd', 'user', SYSTEMD_SERVICE_NAME);
  }
  return null;
}

export function installMachineService({
  platform = process.platform,
  home = homedir(),
  nodePath = process.execPath,
  cliPath = process.argv[1],
  profileName,
  configFile,
} = {}) {
  const target = serviceDefinitionPath({ platform, home });
  if (!target) {
    return { supported: false, path: null, manager: null };
  }
  mkdirSync(dirname(target), { recursive: true });
  const logDir = join(home, '.notis', 'logs');
  mkdirSync(logDir, { recursive: true, mode: 0o700 });
  const content = platform === 'darwin'
    ? renderLaunchdPlist({ nodePath, cliPath, profileName, configFile, logDir })
    : renderSystemdUnit({ nodePath, cliPath, profileName, configFile });
  writeFileSync(target, content, { mode: 0o644 });
  return {
    supported: true,
    path: target,
    manager: platform === 'darwin' ? 'launchd' : 'systemd',
    activationCommand: platform === 'darwin'
      ? `launchctl unload ${target} 2>/dev/null || true; launchctl load -w ${target}`
      : `systemctl --user daemon-reload && systemctl --user enable --now ${SYSTEMD_SERVICE_NAME}`,
  };
}

export function uninstallMachineService({ platform = process.platform, home = homedir() } = {}) {
  const target = serviceDefinitionPath({ platform, home });
  if (!target) return { supported: false, removed: false, path: null };
  if (existsSync(target)) {
    unlinkSync(target);
    return { supported: true, removed: true, path: target };
  }
  return { supported: true, removed: false, path: target };
}
