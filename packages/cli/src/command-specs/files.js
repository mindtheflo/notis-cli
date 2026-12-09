import { uploadNativeRecordFileWithCliRuntime } from '../runtime/native-record-files.js';
import { listDriveFilesWithCliRuntime, uploadDriveFileWithCliRuntime } from '../runtime/drive-files.js';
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
  examples: ['notis files upload ./report.html --target \'{"database_id":"<database-id>"}\' --record-key <record-key> --schema-revision 1 --request-id <uuid>'],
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
  summary: 'Put a local file of any size, up to 50 GB, in your Notis drive.',
  when_to_use: 'Send a big file such as a video to your drive and get its Notis file link. Sent in 8 MB parts; run the same command again to resume a cut upload.',
  args_schema: { arguments: [{ token: '<file>', key: 'file', description: 'Local regular file up to 50 GB.' }], options: [
    { flags: '--folder <folder>', description: 'Folder in your drive, for example videos/2026.' },
    { flags: '--name <name>', description: 'File name in the drive; defaults to the local basename.' },
    { flags: '--content-type <mime>', description: 'File MIME type; inferred from the name when left out.' },
  ] },
  examples: ['notis files put ./interview.mp4 --folder videos'],
  mutates: true, idempotent: false, require_auth: true,
  backend_call: { type: 'http', path: '/files/uploads' },
  async handler(ctx) {
    const file = await uploadDriveFileWithCliRuntime({ runtime: ctx.runtime, filePath: ctx.args.file,
      name: ctx.options.name, folder: ctx.options.folder, contentType: ctx.options.contentType,
      onProgress: ({ sent, count }) => { if (process.stderr.isTTY) process.stderr.write(`\rSent ${sent} of ${count} parts`); } });
    if (process.stderr.isTTY) process.stderr.write('\n');
    return ctx.output.emitSuccess({ command: 'files put', data: { file },
      humanSummary: `Stored ${file.name} in your drive: ${file.link}`, meta: { mutating: true } });
  },
}, {
  command_path: ['files', 'list'],
  summary: 'List the newest files in your Notis drive and the storage you use.',
  when_to_use: 'Find a file you stored and its link, or check how much of your drive is used.',
  args_schema: { arguments: [], options: [] },
  examples: ['notis files list'],
  mutates: false, idempotent: true, require_auth: true,
  backend_call: { type: 'http', path: '/files' },
  async handler(ctx) {
    const data = await listDriveFilesWithCliRuntime({ runtime: ctx.runtime });
    const used = Number(data?.used_bytes || 0) / 1e9;
    return ctx.output.emitSuccess({ command: 'files list', data,
      humanSummary: `${(data?.files || []).length} newest files, ${used.toFixed(2)} GB used.`, meta: { mutating: false } });
  },
}];
