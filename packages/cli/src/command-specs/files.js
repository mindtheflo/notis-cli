import { uploadNativeRecordFileWithCliRuntime } from '../runtime/native-record-files.js';
import {
  createUploadLinkWithCliRuntime,
  deleteDriveFileWithCliRuntime,
  downloadDriveFileWithCliRuntime,
  fetchUrlToDriveWithCliRuntime,
  getStorageUsageWithCliRuntime,
  listBinWithCliRuntime,
  listDriveFilesWithCliRuntime,
  listShareLinksWithCliRuntime,
  restoreDriveFileWithCliRuntime,
  revokeShareLinkWithCliRuntime,
  shareDriveFileWithCliRuntime,
  uploadDriveFileWithCliRuntime,
} from '../runtime/drive-files.js';
import { parseJson } from './helpers.js';
import { usageError } from '../runtime/errors.js';

export const filesCommandSpecs = [{
  command_path: ['files', 'upload'],
  summary: 'Upload a local file for one native record you can edit.',
  when_to_use: 'Save file bytes without a cloud computer; attach the returned file reference through a normal revision-checked row update.',
  args_schema: { arguments: [{ token: '<file>', key: 'file', description: 'Local regular file up to 8 MB.' }], options: [
    { flags: '--target <json>', description: 'Exact native target returned by schema discovery.' },
    { flags: '--record-key <id>', description: 'Stable record key to attach this file to.' },
    { flags: '--schema-revision <number>', description: 'Current native schema revision.' },
    { flags: '--request-id <uuid>', description: 'Stable UUID; reuse with identical bytes after an uncertain response.' },
    { flags: '--name <name>', description: 'Attachment name; defaults to the local basename.' },
    { flags: '--content-type <mime>', description: 'File MIME type; inferred from known extensions.' },
  ] },
  examples: ['notis files upload ./report.pdf --target \'{"database_id":"<database-id>"}\' --record-key <record-key> --schema-revision 1 --request-id <uuid>'],
  mutates: true, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: '/portal_native_files/upload' },
  async handler(ctx) {
    if (!ctx.options.target || ctx.options.schemaRevision === undefined) throw usageError('Pass the discovered native --target and --schema-revision.');
    const result = await uploadNativeRecordFileWithCliRuntime({ runtime: ctx.runtime, filePath: ctx.args.file,
      target: parseJson(ctx.options.target, '--target'), recordKey: ctx.options.recordKey,
      schemaRevision: Number(ctx.options.schemaRevision), requestId: ctx.options.requestId,
      ...(ctx.options.name ? { name: ctx.options.name } : {}), ...(ctx.options.contentType ? { contentType: ctx.options.contentType } : {}) });
    return ctx.output.emitSuccess({ command: 'files upload', data: result,
      humanSummary: 'Uploaded and verified the file. Attach the returned file reference with a revision-checked record update.', meta: { mutating: true } });
  },
}, {
  command_path: ['files', 'put'],
  summary: 'Put a local file of any size, up to 50 GB, in your Notis drive or a Space drive.',
  when_to_use: 'Send a big file such as a video to your drive (or a Space drive with --space) and get its Notis file link. Sent in 8 MB parts; run the same command again to resume a cut upload.',
  args_schema: { arguments: [{ token: '<file>', key: 'file', description: 'Local regular file up to 50 GB.' }], options: [
    { flags: '--folder <folder>', description: 'Folder in your drive, for example videos/2026.' },
    { flags: '--space <spaceId>', description: 'Target Space id to store the file in that Space drive.' },
    { flags: '--name <name>', description: 'File name in the drive; defaults to the local basename.' },
    { flags: '--content-type <mime>', description: 'File MIME type; inferred from the name when left out.' },
  ] },
  examples: ['notis files put ./interview.mp4 --folder videos', 'notis files put ./rush.mov --space <space-id> --folder rushes'],
  mutates: true, idempotent: false, require_auth: true,
  backend_call: { type: 'http', path: '/files/uploads' },
  async handler(ctx) {
    const file = await uploadDriveFileWithCliRuntime({ runtime: ctx.runtime, filePath: ctx.args.file,
      name: ctx.options.name, folder: ctx.options.folder, spaceId: ctx.options.space, contentType: ctx.options.contentType,
      onProgress: ({ sent, count }) => { if (process.stderr.isTTY) process.stderr.write(`\rSent ${sent} of ${count} parts`); } });
    if (process.stderr.isTTY) process.stderr.write('\n');
    return ctx.output.emitSuccess({ command: 'files put', data: { file },
      humanSummary: `Stored ${file.name} in your drive: ${file.link}`, meta: { mutating: true } });
  },
}, {
  command_path: ['files', 'fetch'],
  summary: 'Download a public http(s) URL directly into your Notis drive or a Space drive.',
  when_to_use: 'Save a remote file directly to your drive without downloading it locally first.',
  args_schema: { arguments: [{ token: '<url>', key: 'url', description: 'Public http(s) URL to fetch.' }], options: [
    { flags: '--folder <folder>', description: 'Destination folder.' },
    { flags: '--space <spaceId>', description: 'Target Space id.' },
    { flags: '--name <name>', description: 'Override the stored file name.' },
  ] },
  examples: ['notis files fetch https://example.com/report.pdf --folder docs'],
  mutates: true, idempotent: false, require_auth: true,
  backend_call: { type: 'http', path: '/files/fetch' },
  async handler(ctx) {
    const file = await fetchUrlToDriveWithCliRuntime({
      runtime: ctx.runtime, url: ctx.args.url, name: ctx.options.name, folder: ctx.options.folder, spaceId: ctx.options.space,
    });
    return ctx.output.emitSuccess({ command: 'files fetch', data: { file },
      humanSummary: `Fetched ${file.name} into your drive: ${file.link}`, meta: { mutating: true } });
  },
}, {
  command_path: ['files', 'list'],
  summary: 'List files in your Notis drive or a Space drive and the storage used.',
  when_to_use: 'Find a file you stored and its link, or filter by folder, query, or Space. Excludes internal app-managed files by default; pass --include-internal to inspect them.',
  args_schema: { arguments: [], options: [
    { flags: '--space <spaceId>', description: 'List files inside one Space drive.' },
    { flags: '--folder <folder>', description: 'Filter by folder path.' },
    { flags: '--query <text>', description: 'Filter by file name substring.' },
    { flags: '--limit <number>', description: 'Maximum rows to return (default 50, max 200).' },
    { flags: '--include-internal', description: 'Include internal app-managed files (record attachments, voice caches).' },
  ] },
  examples: ['notis files list', 'notis files list --space <space-id> --folder rushes', 'notis files list --include-internal'],
  mutates: false, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: '/files' },
  async handler(ctx) {
    const data = await listDriveFilesWithCliRuntime({
      runtime: ctx.runtime, spaceId: ctx.options.space, folder: ctx.options.folder, query: ctx.options.query,
      includeInternal: Boolean(ctx.options.includeInternal),
      ...(ctx.options.limit !== undefined ? { limit: Number(ctx.options.limit) } : {}),
    });
    const used = Number(data?.used_bytes || 0) / 1e9;
    return ctx.output.emitSuccess({ command: 'files list', data,
      humanSummary: `${(data?.files || []).length} files, ${used.toFixed(2)} GB used.`, meta: { mutating: false } });
  },
}, {
  command_path: ['files', 'download'],
  summary: 'Download a file from your Notis drive to disk.',
  when_to_use: 'Fetch a stored drive file by id using an authenticated 5-minute presigned link.',
  args_schema: { arguments: [{ token: '<fileId>', key: 'fileId', description: 'Drive file UUID.' }], options: [
    { flags: '--out <path>', description: 'Local destination file path (defaults to the file name).' },
  ] },
  examples: ['notis files download <file-id> --out ./clip.mp4'],
  mutates: false, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: '/files/<id>/open' },
  async handler(ctx) {
    const result = await downloadDriveFileWithCliRuntime({ runtime: ctx.runtime, fileId: ctx.args.fileId, outputPath: ctx.options.out });
    return ctx.output.emitSuccess({ command: 'files download', data: result,
      humanSummary: `Downloaded ${result.size_bytes} bytes to ${result.path}.`, meta: { mutating: false } });
  },
}, {
  command_path: ['files', 'delete'],
  summary: 'Move a drive file to the 30-day bin.',
  when_to_use: 'Soft-delete a file so it can still be restored for 30 days.',
  args_schema: { arguments: [{ token: '<fileId>', key: 'fileId', description: 'Drive file UUID.' }], options: [] },
  examples: ['notis files delete <file-id>'],
  mutates: true, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: '/files/<id>' },
  async handler(ctx) {
    const data = await deleteDriveFileWithCliRuntime({ runtime: ctx.runtime, fileId: ctx.args.fileId });
    return ctx.output.emitSuccess({ command: 'files delete', data,
      humanSummary: 'Moved file to the 30-day bin.', meta: { mutating: true } });
  },
}, {
  command_path: ['files', 'restore'],
  summary: 'Restore a file from the 30-day bin.',
  when_to_use: 'Bring back a deleted file before its 30-day bin expiry.',
  args_schema: { arguments: [{ token: '<fileId>', key: 'fileId', description: 'Drive file UUID.' }], options: [] },
  examples: ['notis files restore <file-id>'],
  mutates: true, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: '/files/<id>/restore' },
  async handler(ctx) {
    const data = await restoreDriveFileWithCliRuntime({ runtime: ctx.runtime, fileId: ctx.args.fileId });
    return ctx.output.emitSuccess({ command: 'files restore', data,
      humanSummary: `Restored ${data?.file?.name || ctx.args.fileId}.`, meta: { mutating: true } });
  },
}, {
  command_path: ['files', 'share'],
  summary: 'Create a revocable expiring share link (default 7 days) for a drive file.',
  when_to_use: 'Share a file externally with an expiring link you can revoke anytime.',
  args_schema: { arguments: [{ token: '<fileId>', key: 'fileId', description: 'Drive file UUID.' }], options: [
    { flags: '--days <number>', description: 'Expiry in days (default 7; pass 0 for no expiry).' },
  ] },
  examples: ['notis files share <file-id>', 'notis files share <file-id> --days 7'],
  mutates: true, idempotent: false, require_auth: true,
  backend_call: { type: 'http', path: '/files/<id>/share' },
  async handler(ctx) {
    const data = await shareDriveFileWithCliRuntime({
      runtime: ctx.runtime, fileId: ctx.args.fileId,
      ...(ctx.options.days !== undefined ? { expiryDays: Number(ctx.options.days) } : {}),
    });
    return ctx.output.emitSuccess({ command: 'files share', data,
      humanSummary: `Share link created: ${data?.link?.url || ''}`, meta: { mutating: true } });
  },
}, {
  command_path: ['files', 'links'],
  summary: 'List active share links without exposing raw tokens.',
  when_to_use: 'Audit which files currently have active share links.',
  args_schema: { arguments: [], options: [
    { flags: '--file <fileId>', description: 'Filter by file UUID.' },
    { flags: '--space <spaceId>', description: 'Filter by Space UUID.' },
  ] },
  examples: ['notis files links'],
  mutates: false, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: '/files/links' },
  async handler(ctx) {
    const data = await listShareLinksWithCliRuntime({ runtime: ctx.runtime, fileId: ctx.options.file, spaceId: ctx.options.space });
    return ctx.output.emitSuccess({ command: 'files links', data,
      humanSummary: `${(data?.links || []).length} active share link(s).`, meta: { mutating: false } });
  },
}, {
  command_path: ['files', 'revoke'],
  summary: 'Revoke one share link or all links for a drive file.',
  when_to_use: 'Immediately end external access via a share link.',
  args_schema: { arguments: [{ token: '[fileId]', key: 'fileId', description: 'Drive file UUID (revokes all links for this file).' }], options: [
    { flags: '--link <linkId>', description: 'Specific share link UUID to revoke.' },
  ] },
  examples: ['notis files revoke --link <link-id>', 'notis files revoke <file-id>'],
  mutates: true, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: '/files/links/<id>/revoke' },
  async handler(ctx) {
    const data = await revokeShareLinkWithCliRuntime({ runtime: ctx.runtime, linkId: ctx.options.link, fileId: ctx.args.fileId });
    return ctx.output.emitSuccess({ command: 'files revoke', data,
      humanSummary: 'Share link revoked.', meta: { mutating: true } });
  },
}, {
  command_path: ['files', 'usage'],
  summary: 'Show your storage usage, plan allowance, per-Space breakdown, and estimated overage.',
  when_to_use: 'Check how much storage you use across your personal drive, Spaces, and 30-day bin.',
  args_schema: { arguments: [], options: [] },
  examples: ['notis files usage'],
  mutates: false, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: '/files/usage' },
  async handler(ctx) {
    const data = await getStorageUsageWithCliRuntime({ runtime: ctx.runtime });
    const usedGb = Number(data?.total_bytes || 0) / 1e9;
    const allowanceGb = Number(data?.allowance_bytes || 0) / 1e9;
    return ctx.output.emitSuccess({ command: 'files usage', data,
      humanSummary: `${usedGb.toFixed(2)} GB used of ${allowanceGb.toFixed(0)} GB included.`, meta: { mutating: false } });
  },
}, {
  command_path: ['files', 'bin'],
  summary: 'List files in the 30-day bin.',
  when_to_use: 'See deleted files that can still be restored before permanent purge.',
  args_schema: { arguments: [], options: [
    { flags: '--space <spaceId>', description: 'Filter bin entries to one Space.' },
  ] },
  examples: ['notis files bin'],
  mutates: false, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: '/files/bin' },
  async handler(ctx) {
    const data = await listBinWithCliRuntime({ runtime: ctx.runtime, spaceId: ctx.options.space });
    return ctx.output.emitSuccess({ command: 'files bin', data,
      humanSummary: `${(data?.files || []).length} file(s) in the 30-day bin.`, meta: { mutating: false } });
  },
}, {
  command_path: ['files', 'upload-link'],
  summary: 'Create a 24-hour public upload link into a folder or Space.',
  when_to_use: 'Let someone send you large files directly into a folder or Space without signing in.',
  args_schema: { arguments: [], options: [
    { flags: '--folder <folder>', description: 'Destination folder.' },
    { flags: '--space <spaceId>', description: 'Destination Space id.' },
    { flags: '--hours <number>', description: 'Expiry in hours (default 24, max 168).' },
  ] },
  examples: ['notis files upload-link --folder client-rushes'],
  mutates: true, idempotent: false, require_auth: true,
  backend_call: { type: 'http', path: '/files/upload-links' },
  async handler(ctx) {
    const data = await createUploadLinkWithCliRuntime({
      runtime: ctx.runtime, folder: ctx.options.folder, spaceId: ctx.options.space,
      ...(ctx.options.hours !== undefined ? { expiresHours: Number(ctx.options.hours) } : {}),
    });
    return ctx.output.emitSuccess({ command: 'files upload-link', data,
      humanSummary: `Upload link created (expires ${data?.upload_link?.expires_at || ''}): ${data?.upload_link?.url || ''}`, meta: { mutating: true } });
  },
}];
