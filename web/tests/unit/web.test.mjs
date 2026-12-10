import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FILLER_REGEX, parseJsonSafe, buildEvaluationPayload } from '../../server/utils.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = join(__dirname, '../..');

describe('Web Server Unit Tests', () => {
  it('FILLER_REGEX matches short backchannels and rejects real speech', () => {
    for (const filler of ['hmm', 'um.', 'uh-huh', 'yeah', 'mm-hmm', 'ok']) {
      assert.equal(FILLER_REGEX.test(filler), true, `Expected filler match for "${filler}"`);
    }
    for (const speech of ['Hello, how can I help?', 'Can you confirm your date of birth?']) {
      assert.equal(FILLER_REGEX.test(speech), false, `Unexpected filler match for "${speech}"`);
    }
  });

  it('parseJsonSafe strips markdown fences and extracts JSON object', () => {
    const raw = 'Here is the result:\n```json\n{"screen":"case_overview","completedIndices":[0,1]}\n```\nDone.';
    const parsed = parseJsonSafe(raw);
    assert.equal(parsed.screen, 'case_overview');
    assert.deepEqual(parsed.completedIndices, [0, 1]);
  });

  it('buildEvaluationPayload omits overallScore and enforces developmental arrays (Sec 6)', () => {
    const payload = buildEvaluationPayload({
      overallSummary: 'Clear and empathetic opening.',
      strengths: [{ point: 'Empathy', quote: 'I understand', whyItWorked: 'Calmed caller' }],
      overallScore: 4,
    }, 'Gary');
    assert.equal(payload.overallScore, undefined);
    assert.equal(payload.strengths.length, 1);
    assert.deepEqual(payload.areasForImprovement, []);
    assert.deepEqual(payload.criteria, []);
    assert.match(payload.callerFeedback.narrative, /Gary/);
  });

  it('custom-scenarios.json has no UTF-8 BOM and parses cleanly', () => {
    const raw = readFileSync(join(WEB_DIR, 'custom-scenarios.json'), 'utf-8');
    assert.equal(raw.charCodeAt(0) === 0xfeff, false, 'UTF-8 BOM must not be present');
    const list = JSON.parse(raw);
    assert.ok(Array.isArray(list) && list.length >= 5);
    const deo = list.find((s) => s.id === 'cms-angry-deo-and-hold');
    assert.ok(deo, 'Expected cms-angry-deo-and-hold scenario');
    assert.equal(deo.caller.tone, 'angry');
  });
});
