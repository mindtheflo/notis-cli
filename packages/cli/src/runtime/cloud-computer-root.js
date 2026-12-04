/**
 * Where Notis keeps everything on a Cloud Computer: the boat user's home
 * folder. Every Cloud Computer path the CLI builds, shows or checks comes from
 * CLOUD_COMPUTER_ROOT (server twin: server/lib/sandbox_root.py).
 *
 * Until 2026-12 the root was the Vercel-era /vercel/sandbox. A machine moved
 * since keeps it as a link to the home folder, and older scripts, skills and
 * docs still pass it, so canonicalCloudPath maps it onto the home folder
 * before a path is checked. It is never used to build a new path.
 */

import { existsSync } from 'node:fs';

export const CLOUD_COMPUTER_ROOT = '/home/user';
export const LEGACY_CLOUD_COMPUTER_ROOT = '/vercel/sandbox';
// Installed by the Cloud Computer image (infra/sandbox-notis/boat_image.py,
// IMAGE_MANIFEST) on every Notis Cloud Computer and nowhere else: the home
// folder alone also exists on other boat machines.
export const CLOUD_COMPUTER_MARKER = '/opt/notis/image.json';

/** `/vercel/sandbox[/rest]` as `/home/user[/rest]`; anything else unchanged. */
export function canonicalCloudPath(path) {
  if (typeof path !== 'string') return path;
  if (path === LEGACY_CLOUD_COMPUTER_ROOT) return CLOUD_COMPUTER_ROOT;
  if (path.startsWith(`${LEGACY_CLOUD_COMPUTER_ROOT}/`)) {
    return CLOUD_COMPUTER_ROOT + path.slice(LEGACY_CLOUD_COMPUTER_ROOT.length);
  }
  return path;
}

/** True for the root itself or a path below it (after mapping the legacy root). */
export function isCloudComputerPath(path, { allowRoot = true } = {}) {
  const value = canonicalCloudPath(path);
  if (typeof value !== 'string') return false;
  return (allowRoot && value === CLOUD_COMPUTER_ROOT) || value.startsWith(`${CLOUD_COMPUTER_ROOT}/`);
}

/** Whether this process runs on a Notis Cloud Computer. */
export function cloudComputerMarkerExists(fileExists = existsSync) {
  return Boolean(fileExists(CLOUD_COMPUTER_MARKER));
}
