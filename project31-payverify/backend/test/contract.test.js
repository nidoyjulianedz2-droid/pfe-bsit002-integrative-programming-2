// CT-*: documentation matches implementation - every implemented route is in docs/openapi.yaml and vice versa.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createApp } from '../src/app.js';

test('CT-01 OpenAPI paths and methods match the implemented router', () => {
  const yaml = fs.readFileSync(new URL('../../docs/openapi.yaml', import.meta.url), 'utf8');
  const documented = new Set();
  let current = null;
  let inPaths = false;
  for (const line of yaml.split('\n')) {
    if (/^paths:/.test(line)) { inPaths = true; continue; }
    if (/^components:/.test(line)) inPaths = false;
    if (!inPaths) continue;
    const p = line.match(/^ {2}(\/\S+):\s*$/);
    if (p) { current = p[1]; continue; }
    const m = line.match(/^ {4}(get|post|put|patch|delete):\s*$/);
    if (m && current) documented.add(`${m[1].toUpperCase()} ${current.replace(/\{(\w+)\}/g, ':$1')}`);
  }
  const fakeCtx = { db: { prepare: () => ({ get: () => ({}), all: () => [] }) }, cfg: { corsOrigins: [] }, log: { info() {}, warn() {}, error() {} } };
  const implemented = new Set(createApp(fakeCtx).router.routes.map((r) => `${r.method} ${r.pattern}`));
  assert.deepEqual([...implemented].filter((r) => !documented.has(r)), [], 'implemented but not documented');
  assert.deepEqual([...documented].filter((r) => !implemented.has(r)), [], 'documented but not implemented');
});
