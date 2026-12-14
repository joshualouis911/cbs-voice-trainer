import 'dotenv/config';
import express from 'express';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { readFile, writeFile, mkdir, readdir, unlink } from 'fs/promises';
import {
  BedrockRuntimeClient,
  ConverseCommand,
} from '@aws-sdk/client-bedrock-runtime';
import multer from 'multer';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const AWS_REGION = process.env.AWS_REGION || 'eu-west-2';
const GPU_SERVER_URL = process.env.GPU_SERVER_URL || 'ws://localhost:8000/ws/voice';
const GPU_HEALTH_URL = process.env.GPU_HEALTH_URL || 'http://localhost:8000/health';

const awsCredentials = process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY
  ? { credentials: { accessKeyId: process.env.AWS_ACCESS_KEY_ID, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY } }
  : {};
const bedrockClient = new BedrockRuntimeClient({ region: AWS_REGION, ...awsCredentials });

const app = express();
app.use(express.json({ limit: '50mb' }));
app.use(express.static(join(__dirname, 'dist')));

// ── Scenario storage ──
const SCENARIOS_FILE = join(__dirname, 'custom-scenarios.json');
async function loadScenarios() { try { return JSON.parse(await readFile(SCENARIOS_FILE, 'utf-8')); } catch { return []; } }
async function saveScenarios(s) { await writeFile(SCENARIOS_FILE, JSON.stringify(s, null, 2)); }

app.get('/api/scenarios', async (req, res) => { res.json({ scenarios: await loadScenarios() }); });
app.post('/api/scenarios', async (req, res) => {
  const sc = req.body; sc.id = sc.id || 'custom-' + Date.now(); sc.custom = true;
  const all = await loadScenarios(); const idx = all.findIndex(s => s.id === sc.id);
  if (idx >= 0) all[idx] = sc; else all.push(sc); await saveScenarios(all);
  res.json({ scenario: sc, total: all.length });
});
app.delete('/api/scenarios/:id', async (req, res) => {
  const all = await loadScenarios(); const f = all.filter(s => s.id !== req.params.id);
  await saveScenarios(f); res.json({ deleted: req.params.id });
});

// ── Health ──
app.get('/api/health', (req, res) => res.json({ status: 'ok', version: '5.0.0', engine: 'opensource', region: AWS_REGION }));

// ── GPU Voice Health ──
app.get('/api/voice-health', async (req, res) => {
  try {
    const r = await fetch(GPU_HEALTH_URL, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return res.json({ status: 'unavailable', error: `HTTP ${r.status}` });
    res.json(await r.json());
  }
  catch (e) { res.json({ status: 'unavailable', error: e.message }); }
});

// ── Classify & Live Checklist Guidance ──
app.post('/api/classify', async (req, res) => {
  const { transcript, steps, currentStep } = req.body;
  if (!transcript) return res.status(400).json({ error: 'No transcript' });
  try {
    const cmd = new ConverseCommand({
      modelId: process.env.CLASSIFY_MODEL_ID || 'amazon.nova-pro-v1:0',
      messages: [{ role: 'user', content: [{ text: `You are a CMS caseworker training system. Review the ENTIRE conversation transcript below and determine:
1. Which screen the caseworker should be viewing.
2. ALL step indices (0-based integers) from the training steps that the caseworker has clearly completed or addressed so far.
3. A brief 1-sentence coaching hint for the next uncompleted step.

Available screens: case_overview, income_details, income_action, payment_history, notes_screen, security_questions, change_address, new_roc
Training steps (0-based):
${(steps || []).map((s, i) => `${i}: ${s.label} — ${s.hint}`).join('\n')}
Current step: ${currentStep}

Conversation transcript:
${transcript}

Respond ONLY with JSON: {"screen":"screen_id","step":0,"completedIndices":[0],"highlight":["field1"],"guidance":"one sentence"}` }] }],
      inferenceConfig: { maxTokens: 250, temperature: 0.1 },
    });
    const r = await bedrockClient.send(cmd);
    const text = r.output?.message?.content?.[0]?.text || '{}';
    const cleaned = text.replace(/```json|```/g, '').trim();
    const s = cleaned.indexOf('{');
    const e = cleaned.lastIndexOf('}');
    res.json(JSON.parse(s >= 0 && e > s ? cleaned.slice(s, e + 1) : cleaned));
  } catch (e) { console.error('[Classify]', e.message); res.status(500).json({ error: 'Classification failed' }); }
});

// ── Text / Assistive Mode Turn (Agreed Scope Section 8) ──
app.post('/api/chat-turn', async (req, res) => {
  const { systemPrompt, messages } = req.body;
  if (!systemPrompt || !Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'Missing systemPrompt or messages' });
  }
  try {
    const cmd = new ConverseCommand({
      modelId: process.env.EVALUATE_MODEL_ID || 'amazon.nova-pro-v1:0',
      system: [{ text: systemPrompt }],
      messages: messages.map((m) => ({ role: m.role, content: [{ text: m.text }] })),
      inferenceConfig: { maxTokens: 220, temperature: 0.7 },
    });
    const r = await bedrockClient.send(cmd);
    const reply = r.output?.message?.content?.[0]?.text?.trim() || '';
    res.json({ text: reply });
  } catch (e) {
    console.error('[ChatTurn]', e.message);
    res.status(500).json({ error: 'Text turn failed: ' + e.message });
  }
});

// ── Evaluate (Agreed Scope Sections 6 & 7 — Developmental, No Pass/Fail) ──
app.post('/api/evaluate', async (req, res) => {
  const { transcript, steps, callerName, scenarioTitle, criteria } = req.body;
  console.log('[Evaluate] Received:', { transcriptLen: transcript?.length, stepsLen: steps?.length, callerName });
  if (!steps) return res.status(400).json({ error: 'Missing steps' });
  if (!transcript || transcript.length < 10) {
    return res.json({
      overallSummary: 'The call was too short to generate detailed developmental feedback. Try completing a few more turns before ending the call.',
      strengths: [],
      areasForImprovement: [{ point: 'Extend the practice conversation', quote: 'Call ended early', suggestedAlternative: 'Greet the caller, verify identity, and explore their query before wrapping up.' }],
      criteria: [],
      callerFeedback: { narrative: `Hi, it's ${callerName || 'the caller'} here. To be honest the call was quite short so there isn't much to go on.`, positives: [], improvements: ['Try having a longer conversation before ending the call.'] },
    });
  }
  try {
    const cl = criteria || [
      { key: "activeListen", label: "Active Listening", description: "Demonstrating understanding and capturing details accurately." },
      { key: "toneEmpathy", label: "Empathy & Tone", description: "Calm, respectful, non-defensive voice, especially with frustrated or angry callers." },
      { key: "clarity", label: "Clarity of Explanation", description: "Explaining solutions in plain English without jargon." },
      { key: "flow", label: "Call Control & Process", description: "Guiding the pace logically from security verification to next steps." },
    ];
    const cp = cl.map(c => `- ${c.id || c.key} (${c.label}): ${c.description}`).join('\n');
    const sd = steps.map((s, i) => `Step ${i+1}: ${s.label} - ${s.hint}`).join('\n');
    const truncatedTranscript = transcript.length > 6000 ? transcript.slice(-6000) : transcript;
    const cmd = new ConverseCommand({
      modelId: process.env.EVALUATE_MODEL_ID || 'amazon.nova-pro-v1:0',
      messages: [{ role: 'user', content: [{ text: `You are an expert UK public-sector telephony learning & development coach.
Evaluate the learner's communication skills in this practice call.

CRITICAL RULES (Agreed Scope Section 6 & 15):
1. Feedback MUST be developmental and constructive — NEVER issue a formal pass/fail verdict or numerical score (do NOT use 1-5 scores or percentages).
2. ONLY reference things that ACTUALLY happened in the transcript. Quote verbatim from the learner's turns.
3. Explain concretely how the learner could approach similar parts of the call differently next time.

SCENARIO: "${scenarioTitle}"
CALLER: ${callerName}
STEPS:\n${sd}
CRITERIA:\n${cp}

TRANSCRIPT:\n${truncatedTranscript}

Respond ONLY with valid JSON matching this exact structure:
{
  "overallSummary": "2-3 sentence encouraging, developmental summary referencing only what happened.",
  "strengths": [
    { "point": "What the learner did well", "quote": "Exact quote from learner turn", "whyItWorked": "Positive impact on caller" }
  ],
  "areasForImprovement": [
    { "point": "Area to develop", "quote": "Exact quote or missed opportunity", "suggestedAlternative": "Concrete example of what to say instead" }
  ],
  "criteria": [
    { "id": "activeListen", "name": "Active Listening", "status": "Strong | Developing | Needs focus", "evidence": "Specific example from transcript", "coachingTip": "One practical tip for next attempt" }
  ],
  "callerFeedback": {
    "narrative": "Hi, it's ${callerName} here. [honest 3-4 sentence first-person feedback referencing actual moments from the call]",
    "positives": ["specific thing done well"],
    "improvements": ["specific actionable suggestion"]
  }
}` }] }],
      inferenceConfig: { maxTokens: 3200, temperature: 0.25 },
    });
    const r = await bedrockClient.send(cmd);
    const text = r.output?.message?.content?.[0]?.text || '{}';
    const cleaned = text.replace(/```json\s*|```/g, '').trim();
    const startIdx = cleaned.indexOf('{');
    const endIdx = cleaned.lastIndexOf('}');
    const jsonSlice = startIdx >= 0 && endIdx > startIdx ? cleaned.slice(startIdx, endIdx + 1) : cleaned;
    let result;
    try { result = JSON.parse(jsonSlice); } catch {
      result = { overallSummary: 'Evaluation could not be parsed — please retry.', strengths: [], areasForImprovement: [], criteria: [], callerFeedback: { narrative: '', positives: [], improvements: [] } };
    }
    res.json({
      overallSummary: result.overallSummary || '',
      strengths: result.strengths || [],
      areasForImprovement: result.areasForImprovement || [],
      criteria: result.criteria || [],
      callerFeedback: result.callerFeedback || { narrative: '', positives: [], improvements: [] },
    });
  } catch (e) { console.error('[Evaluate]', e.message); res.status(500).json({ error: 'Evaluation failed' }); }
});

// ── Metrics ──
const METRICS_FILE = join(__dirname, 'call-metrics.json');
async function loadMetrics() { try { return JSON.parse(await readFile(METRICS_FILE, 'utf-8')); } catch { return []; } }
async function saveMetrics(m) { await writeFile(METRICS_FILE, JSON.stringify(m, null, 2)); }
app.post('/api/metrics', async (req, res) => { const m = await loadMetrics(); m.push({ id: Date.now().toString(), timestamp: new Date().toISOString(), ...req.body }); if (m.length > 100) m.splice(0, m.length - 100); await saveMetrics(m); res.json({ saved: true }); });
app.get('/api/metrics', async (req, res) => { res.json({ metrics: await loadMetrics() }); });
app.delete('/api/metrics/:id', async (req, res) => { const m = await loadMetrics(); await saveMetrics(m.filter(x => x.id !== req.params.id)); res.json({ deleted: req.params.id }); });

// ── Recordings ──
const RECORDINGS_DIR = join(__dirname, 'recordings');
try { await mkdir(RECORDINGS_DIR, { recursive: true }); } catch {}
app.post('/api/recordings', async (req, res) => { const { callId, micAudio, scenarioTitle, callerName, duration } = req.body; const id = callId || Date.now().toString(); try { if (micAudio) await writeFile(join(RECORDINGS_DIR, `${id}-caseworker.webm`), Buffer.from(micAudio, 'base64')); await writeFile(join(RECORDINGS_DIR, `${id}-meta.json`), JSON.stringify({ id, timestamp: new Date().toISOString(), scenarioTitle, callerName, duration }, null, 2)); res.json({ id, saved: true }); } catch (e) { res.status(500).json({ error: 'Save failed' }); } });
app.get('/api/recordings/:id/:track', async (req, res) => { try { const d = await readFile(join(RECORDINGS_DIR, `${req.params.id}-${req.params.track}.webm`)); res.setHeader('Content-Type', 'audio/webm'); res.send(d); } catch { res.status(404).json({ error: 'Not found' }); } });
app.get('/api/recordings', async (req, res) => { try { const f = await readdir(RECORDINGS_DIR); const m = []; for (const x of f.filter(x => x.endsWith('-meta.json'))) { try { m.push(JSON.parse(await readFile(join(RECORDINGS_DIR, x), 'utf-8'))); } catch {} } res.json({ recordings: m.sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || '')) }); } catch { res.json({ recordings: [] }); } });

// ── Criteria ──
const CRITERIA_FILE = join(__dirname, 'evaluation-criteria.json');
app.get('/api/criteria', async (req, res) => { try { res.json({ criteria: JSON.parse(await readFile(CRITERIA_FILE, 'utf-8')) }); } catch { res.json({ criteria: [] }); } });
app.post('/api/criteria', async (req, res) => { await writeFile(CRITERIA_FILE, JSON.stringify(req.body.criteria, null, 2)); res.json({ saved: true }); });

// ── TTS Narration (proxy to GPU server or remote CloudFront) ──
app.post('/api/narrate', async (req, res) => {
  try {
    const { text, voiceKey, ttsEngine, elevenVoiceId, pollyVoiceId, deepgramVoiceId } = req.body;
    if (!text) return res.status(400).json({ error: 'No text' });
    const payload = JSON.stringify({
      text,
      voiceKey: voiceKey || 'british_male',
      ttsEngine: ttsEngine || 'chatterbox',
      elevenVoiceId: elevenVoiceId || '',
      pollyVoiceId: pollyVoiceId || '',
      deepgramVoiceId: deepgramVoiceId || '',
    });

    const isRemoteWebProxy = GPU_HEALTH_URL.includes('/api/voice-health');
    const targetUrl = isRemoteWebProxy
      ? GPU_HEALTH_URL.replace('/api/voice-health', '/api/narrate')
      : GPU_HEALTH_URL.replace('/health', '/narrate');

    const r = await fetch(targetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    });

    if (isRemoteWebProxy) {
      if (!r.ok) return res.status(r.status).json({ error: 'Remote narration failed' });
      const pcm = Buffer.from(await r.arrayBuffer());
      res.set({
        'Content-Type': 'application/octet-stream',
        'X-Sample-Rate': r.headers.get('x-sample-rate') || '24000',
        'Content-Length': pcm.length,
      });
      return res.end(pcm);
    }

    const data = await r.json();
    if (!r.ok || !data.audio) return res.status(r.status === 200 ? 502 : r.status).json({ error: data.detail || 'No audio' });
    const pcm = Buffer.from(data.audio, 'base64');
    res.set({ 'Content-Type': 'application/octet-stream', 'X-Sample-Rate': String(data.sampleRate || 24000), 'Content-Length': pcm.length });
    res.end(pcm);
  } catch (e) {
    res.status(500).json({ error: 'Narration failed: ' + e.message });
  }
});

// ── Voice config (proxy to GPU server) ──
app.get('/api/voice-config', async (req, res) => {
  try {
    const targetUrl = GPU_HEALTH_URL.includes('/api/voice-health')
      ? GPU_HEALTH_URL.replace('/api/voice-health', '/api/voice-config')
      : GPU_HEALTH_URL.replace('/health', '/config');
    const r = await fetch(targetUrl, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    res.json(await r.json());
  } catch (e) {
    res.json({ silenceDurationMs: 500, vadThreshold: 0.5, minAudioBytes: 12000, aiCooldownMs: 200 });
  }
});

app.post('/api/voice-config', async (req, res) => {
  try {
    const r = await fetch(GPU_HEALTH_URL.replace('/health', '/config'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body),
    });
    res.json(await r.json());
  } catch (e) {
    res.status(500).json({ error: 'GPU server unreachable: ' + e.message });
  }
});

// ── Voice list (read from disk) ──
app.get('/api/voices', async (req, res) => {
  try {
    const voicesDir = process.env.VOICES_DIR || '/home/ubuntu/gpu-voice-server/voices';
    const files = await readdir(voicesDir);
    const voices = [];
    for (const f of files.filter(f => f.endsWith('.wav'))) {
      voices.push({ key: f.replace('.wav', ''), filename: f });
    }
    res.json({ voices });
  } catch (e) { res.json({ voices: [] }); }
});

app.get('/api/voices/:key/play', async (req, res) => {
  try {
    const voicesDir = process.env.VOICES_DIR || '/home/ubuntu/gpu-voice-server/voices';
    const data = await readFile(join(voicesDir, `${req.params.key}.wav`));
    res.setHeader('Content-Type', 'audio/wav');
    res.send(data);
  } catch { res.status(404).json({ error: 'Not found' }); }
});

app.delete('/api/voices/:key', async (req, res) => {
  try {
    const voicesDir = process.env.VOICES_DIR || '/home/ubuntu/gpu-voice-server/voices';
    await unlink(join(voicesDir, `${req.params.key}.wav`));
    res.json({ deleted: req.params.key });
  } catch { res.status(404).json({ error: 'Not found' }); }
});




// ── Voice management proxy ──


// Voice upload — save directly to voices directory
const voicesUpload = multer({ dest: '/tmp/voice-uploads/' });
app.post('/api/voices/upload', voicesUpload.single('file'), async (req, res) => {
  try {
    const key = req.body.key;
    if (!key || !req.file) return res.status(400).json({ error: 'Missing key or file' });
    const destDir = process.env.VOICES_DIR || '/home/ubuntu/gpu-voice-server/voices';
    const dest = join(destDir, `${key}.wav`);
    const fileData = await readFile(req.file.path);
    await writeFile(dest, fileData);
    try { await unlink(req.file.path); } catch {}
    res.json({ uploaded: key, path: dest });
  } catch (e) {
    console.error('[Upload] Error:', e);
    res.status(500).json({ error: e.message });
  }
});

// ── SLM Hint ──
const SLM_BASE_URL = process.env.SLM_BASE_URL || 'https://d10bzytogleulp.cloudfront.net';
app.post('/api/slm-hint', async (req, res) => {
  try { const r = await fetch(`${SLM_BASE_URL}/api/query/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': process.env.SLM_API_KEY || 'DUMMY' }, body: JSON.stringify({ model: req.body.model || 'mistral_tuned', query: req.body.query, use_rag: req.body.useRag !== false }) }); res.json(await r.json()); }
  catch (e) { res.status(500).json({ error: 'SLM failed' }); }
});



// ── SPA fallback ──
app.get('*', (req, res) => res.sendFile(join(__dirname, 'dist', 'index.html')));

// ── WebSocket Proxy to GPU Voice Server ──
const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/voice' });

wss.on('connection', (clientWs) => {
  console.log('[WSProxy] Client connected → GPU server');
  const gpuWs = new WebSocket(GPU_SERVER_URL);
  let gpuReady = false;
  const pending = [];

  gpuWs.on('open', () => { console.log('[WSProxy] GPU connected'); gpuReady = true; for (const { data, isBinary } of pending) gpuWs.send(isBinary ? data : data.toString(), { binary: isBinary }); pending.length = 0; });
  gpuWs.on('message', (data, isBinary) => { if (clientWs.readyState === WebSocket.OPEN) clientWs.send(isBinary ? data : data.toString(), { binary: isBinary }); });
  clientWs.on('message', (data, isBinary) => { if (gpuReady && gpuWs.readyState === WebSocket.OPEN) gpuWs.send(isBinary ? data : data.toString(), { binary: isBinary }); else pending.push({ data, isBinary }); });
  clientWs.on('close', () => { if (gpuWs.readyState === WebSocket.OPEN) gpuWs.close(); });
  gpuWs.on('close', () => { if (clientWs.readyState === WebSocket.OPEN) clientWs.close(); });
  clientWs.on('error', (e) => { console.error('[WSProxy] Client err:', e.message); if (gpuWs.readyState === WebSocket.OPEN) gpuWs.close(); });
  gpuWs.on('error', (e) => { console.error('[WSProxy] GPU err:', e.message); if (clientWs.readyState === WebSocket.OPEN) clientWs.close(); });
});

export { app, server };

if (process.env.NODE_ENV !== 'test') {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`
  ┌─────────────────────────────────────────────────┐
  │  CBS Voice Training v5 — Open Source             │
  │  http://0.0.0.0:${String(PORT).padEnd(33)}│
  │  Voice:  Chatterbox-Turbo + Whisper              │
  │  GPU:    ${GPU_SERVER_URL.padEnd(39)}│
  │  Eval:   Bedrock Nova Pro                        │
  └─────────────────────────────────────────────────┘`);
  });
}
