import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { collectArtifactBoundaryViolations } from '../src/runtime/app-boundary-validator.js';

const cases = JSON.parse(readFileSync(new URL('./fixtures/artifact-css-imports.json', import.meta.url), 'utf8'));

for (const entry of cases) {
  test(`built CSS import boundary: ${entry.name}`, () => {
    const errors = collectArtifactBoundaryViolations({ 'bundle/app.css': entry.css });
    assert.equal(errors.some(error => error.includes('CSS imports')), entry.reject, JSON.stringify(entry.css));
  });
}

const encodingCases = JSON.parse(readFileSync(new URL('./fixtures/artifact-css-encoding.json', import.meta.url), 'utf8'));
for (const entry of encodingCases) {
  test(`built CSS byte boundary: ${entry.name}`, () => {
    const bytes = Buffer.from(entry.base64, 'base64');
    const before = Buffer.from(bytes);
    const errors = collectArtifactBoundaryViolations({ 'bundle/app.css': bytes });
    assert.equal(errors.some(error => error.includes('UTF-8 encoding')), entry.encoding_error);
    assert.equal(errors.some(error => error.includes('CSS imports')), entry.import_error);
    assert.deepEqual(bytes, before, 'immutable artifact bytes stay unchanged');
  });
}
