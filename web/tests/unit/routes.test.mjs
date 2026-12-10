import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
const { server } = await import('../../server.js');

let baseUrl = '';

describe('Express API Route Unit Tests (Offline)', () => {
  before(async () => {
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('GET /api/health returns ok, version 5.0.0, and region eu-west-2', async () => {
    const r = await fetch(`${baseUrl}/api/health`);
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.equal(data.status, 'ok');
    assert.equal(data.version, '5.0.0');
    assert.equal(data.region, 'eu-west-2');
  });

  it('GET /api/scenarios returns loaded scenarios array', async () => {
    const r = await fetch(`${baseUrl}/api/scenarios`);
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.ok(Array.isArray(data.scenarios) && data.scenarios.length >= 5);
  });

  it('GET /api/criteria returns evaluation criteria array', async () => {
    const r = await fetch(`${baseUrl}/api/criteria`);
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.ok(Array.isArray(data.criteria));
  });

  it('POST /api/classify returns 400 when transcript is missing', async () => {
    const r = await fetch(`${baseUrl}/api/classify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ steps: [] }),
    });
    assert.equal(r.status, 400);
  });

  it('POST /api/chat-turn returns 400 when systemPrompt or messages are missing', async () => {
    const r = await fetch(`${baseUrl}/api/chat-turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ systemPrompt: 'test' }),
    });
    assert.equal(r.status, 400);
  });

  it('POST /api/evaluate returns 400 when steps are missing', async () => {
    const r = await fetch(`${baseUrl}/api/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transcript: 'Hello there' }),
    });
    assert.equal(r.status, 400);
  });

  it('POST /api/evaluate handles short transcripts (<10 chars) without pass/fail scores (Sec 6)', async () => {
    const r = await fetch(`${baseUrl}/api/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transcript: 'Hi', steps: [{ label: 'Greet' }], callerName: 'Gary' }),
    });
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.ok(data.overallSummary.length > 10);
    assert.equal(data.overallScore, undefined);
    assert.match(data.callerFeedback.narrative, /Gary/);
  });

  it('POST /api/narrate returns 400 when text is missing', async () => {
    const r = await fetch(`${baseUrl}/api/narrate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(r.status, 400);
  });

  it('GET /api/voice-health and /api/voice-config handle offline GPU server gracefully', async () => {
    const vh = await fetch(`${baseUrl}/api/voice-health`);
    assert.equal(vh.status, 200);
    const vc = await fetch(`${baseUrl}/api/voice-config`);
    assert.equal(vc.status, 200);
    const vcData = await vc.json();
    assert.ok(vcData.silenceDurationMs !== undefined);
  });

  it('GET /api/voices returns voices array cleanly', async () => {
    const r = await fetch(`${baseUrl}/api/voices`);
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.ok(Array.isArray(data.voices));
  });

  it('GET /api/metrics returns metrics array', async () => {
    const r = await fetch(`${baseUrl}/api/metrics`);
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.ok(Array.isArray(data.metrics));
  });
});
