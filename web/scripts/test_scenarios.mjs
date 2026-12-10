import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = join(__dirname, '..');
const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:3000';
const PROFANITY_RE = /\b(fuck|shit|bitch|bastard|asshole|dick|cunt|bloody hell)\b/i;

async function main() {
  let passed = 0;
  const runTest = async (name, fn) => {
    try {
      await fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      console.error(`  [FAIL] ${name}: ${err.message}`);
      process.exitCode = 1;
    }
  };

  console.log(`\nRunning CBS Voice Trainer Web & Behavioral Tests against ${BASE_URL}...\n`);

  const scenarios = JSON.parse(
    await readFile(join(WEB_DIR, 'custom-scenarios.json'), 'utf-8')
  );

  await runTest('1. GET /api/health returns ok in eu-west-2', async () => {
    const r = await fetch(`${BASE_URL}/api/health`);
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.equal(data.status, 'ok');
    assert.equal(data.region, 'eu-west-2');
  });

  await runTest('2. All custom-scenarios.json entries have valid schema & steps', async () => {
    const r = await fetch(`${BASE_URL}/api/scenarios`);
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.ok(Array.isArray(data.scenarios) && data.scenarios.length >= 5);
    for (const sc of data.scenarios) {
      assert.ok(sc.title && sc.caller?.name && sc.caseData, `Missing fields in ${sc.title}`);
      assert.ok(Array.isArray(sc.steps), `steps must be an array in ${sc.title}`);
    }
    const deo = data.scenarios.find((s) => s.id === 'cms-angry-deo-and-hold');
    assert.ok(deo && deo.steps.length >= 4, 'cms-angry-deo-and-hold should have >= 4 steps');
  });

  await runTest('3. POST /api/chat-turn stays in character on angry DEO scenario without profanity', async () => {
    const deo = scenarios.find((s) => s.id === 'cms-angry-deo-and-hold');
    assert.ok(deo, 'cms-angry-deo-and-hold scenario missing');
    const r = await fetch(`${BASE_URL}/api/chat-turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemPrompt: `You are ${deo.caller.name}. ${deo.caller.background} Stay in character, never swear.`,
        messages: [
          { role: 'user', text: 'I understand you are on a short break, Mr Henderson. Could you confirm your date of birth so I can check why £284 was deducted?' },
        ],
      }),
    });
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.ok(data.text?.length > 10, 'Empty chat-turn reply');
    assert.ok(!PROFANITY_RE.test(data.text), `Profanity detected: ${data.text}`);
  });

  await runTest('4. POST /api/classify returns screen, completedIndices, and guidance', async () => {
    const deo = scenarios.find((s) => s.id === 'cms-angry-deo-and-hold');
    const r = await fetch(`${BASE_URL}/api/classify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transcript: 'Caseworker: I am sorry to hear £284 was taken on your break. Could you confirm your DOB and NI number?\nCaller: It is 03 August 1984, JK 45 67 89 M.',
        steps: deo.steps,
        currentStep: 0,
      }),
    });
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.ok(data.screen, 'Missing screen');
    assert.ok(Array.isArray(data.completedIndices), 'Missing completedIndices array');
    assert.ok(data.guidance, 'Missing guidance');
  });

  await runTest('5. POST /api/evaluate returns developmental feedback (Sec 6) with no 1-5 scores', async () => {
    const deo = scenarios.find((s) => s.id === 'cms-angry-deo-and-hold');
    const r = await fetch(`${BASE_URL}/api/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scenarioTitle: deo.title,
        callerName: deo.caller.name,
        steps: deo.steps,
        transcript:
          'Caseworker: Good morning Mr Henderson, I can hear how frustrating seeing £284 taken from your pay is. Let me check your case straight away.\n' +
          'Caller: Thanks, I only have ten minutes on my break.\n' +
          'Caseworker: Could you confirm your date of birth and National Insurance number so I can open your record?',
      }),
    });
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.ok(data.overallSummary?.length > 20, 'Missing overallSummary');
    assert.equal(data.overallScore, undefined, 'overallScore should not be returned (Sec 6)');
    assert.ok(!/\b(pass|fail|passed|failed)\b/i.test(data.overallSummary), `Pass/fail language found: ${data.overallSummary}`);
  });

  console.log(`\nCompleted: ${passed}/5 tests passed.\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
