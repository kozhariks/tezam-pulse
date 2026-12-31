import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { analyzeAssetFrontier } from '../src/asset-frontier.mjs';

test('TEZAM derived local webclient static graph: never defer imports required by current entry', () => {
  const { manifest, encodedSizes } = JSON.parse(readFileSync(new URL('../examples/tezam-webclient-dist-sample.json', import.meta.url)));
  const report = analyzeAssetFrontier({ manifest, encodedSizes, budgetBytes: 400_000 });
  assert.equal(report.required.length, 6);
  assert.equal(report.bytes.required.knownEncodedBytes, 503_758);
  assert.equal(report.bytes.required.unknownFileCount, 0);
  assert.equal(report.budget.status, 'exceeded');
  assert.equal(report.deferred.length, 7); // catalog route candidates absent from entry static closure
  const catalogReport = analyzeAssetFrontier({ manifest, encodedSizes, actionRoots: ['assets/index-C2zLq0wi.js'] });
  assert.equal(catalogReport.required.length, 13);
  assert.equal(catalogReport.bytes.required.knownEncodedBytes, 552_752);
  assert.equal(catalogReport.deferred.length, 0); // only this derived graph
});
