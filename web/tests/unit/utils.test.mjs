import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  FILLER_REGEX,
  parseJsonSafe,
  buildEvaluationPayload,
  buildCallerSystemPrompt,
} from '../../server/utils.js';

describe('Server Utils & Prompt Builder Unit Tests', () => {
  it('FILLER_REGEX matches short backchannels with punctuation', () => {
    for (const f of ['hmm', 'hmmm.', 'um', 'uh-huh!', 'yeah,', 'mm-hmm', 'ok', 'okay', 'right', 'sure']) {
      assert.equal(FILLER_REGEX.test(f), true, `Expected filler match for "${f}"`);
    }
  });

  it('FILLER_REGEX rejects meaningful caseworker utterances', () => {
    for (const s of [
      'Hello, how can I help?',
      'Yeah, let me check your Universal Credit claim.',
      'Okay, can you confirm your National Insurance number?',
      'Right, I will update your address now.',
    ]) {
      assert.equal(FILLER_REGEX.test(s), false, `False positive filler match for "${s}"`);
    }
  });

  it('parseJsonSafe strips markdown fences and extracts JSON surrounded by prose', () => {
    const raw = 'Sure! Here is the output:\n```json\n{"screen":"income_action","completedIndices":[0,2]}\n```\nHope that helps.';
    const parsed = parseJsonSafe(raw);
    assert.equal(parsed.screen, 'income_action');
    assert.deepEqual(parsed.completedIndices, [0, 2]);
  });

  it('parseJsonSafe throws on malformed or empty input', () => {
    assert.throws(() => parseJsonSafe('not json at all'));
    assert.throws(() => parseJsonSafe(''));
  });

  it('buildEvaluationPayload strips numerical overallScore and enforces developmental arrays (Sec 6)', () => {
    const payload = buildEvaluationPayload(
      {
        overallSummary: 'Good empathy and clear explanation.',
        strengths: [{ point: 'Empathy', quote: 'I understand', whyItWorked: 'De-escalated caller' }],
        areasForImprovement: [{ point: 'Verification', quote: 'Missed DOB', suggestedAlternative: 'Ask DOB first' }],
        criteria: [{ id: 'clarity', name: 'Clarity', status: 'Strong', evidence: 'Plain English', coachingTip: 'Keep it up' }],
        overallScore: 4.5,
      },
      'Gary'
    );
    assert.equal(payload.overallScore, undefined);
    assert.equal(payload.strengths.length, 1);
    assert.equal(payload.areasForImprovement.length, 1);
    assert.equal(payload.criteria.length, 1);
    assert.match(payload.callerFeedback.narrative, /Gary/);
  });

  it('buildEvaluationPayload handles null/empty result safely', () => {
    const payload = buildEvaluationPayload(null, 'Priya');
    assert.equal(payload.overallSummary, '');
    assert.deepEqual(payload.strengths, []);
    assert.deepEqual(payload.areasForImprovement, []);
    assert.deepEqual(payload.criteria, []);
    assert.match(payload.callerFeedback.narrative, /Priya/);
  });

  it('buildCallerSystemPrompt includes synthetic fictional framing, no-swearing rule, and difficulty guidance', () => {
    const sc = {
      caller: { name: 'Gary Henderson', tone: 'angry', background: 'Delivery driver on break' },
      caseData: { ref: 'CMS-2024-0551908', dob: '03-August-1984' },
    };
    const std = buildCallerSystemPrompt(sc, 'standard');
    const comp = buildCallerSystemPrompt(sc, 'complex');
    assert.match(std, /100% synthetic fictional data/);
    assert.match(std, /NEVER use profanity/);
    assert.match(std, /Gary Henderson/);
    assert.match(std, /CMS-2024-0551908/);
    assert.match(comp, /withhold unasked details/);
  });

  it('buildCallerSystemPrompt falls back cleanly on empty scenario', () => {
    const p = buildCallerSystemPrompt({}, 'unknown_diff');
    assert.match(p, /Name: Caller/);
    assert.match(p, /Tone: neutral/);
  });
});
