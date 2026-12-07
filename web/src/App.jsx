import { useState, useRef, useEffect, useCallback } from "react";
import { SiebelHeader, SiebelTabs, SiebelScreenRender } from "./components/SiebelUI";


// ═══════════════════════════════════════════════════
// Scenarios
// ═══════════════════════════════════════════════════
const SCENARIOS = [];

// ═══════════════════════════════════════════════════
// Context Analyzer — keyword + AI navigation
// ═══════════════════════════════════════════════════
const KEYWORD_RULES = [
  { keywords: ["name", "date of birth", "ni number", "national insurance", "verify", "security", "who am i", "case reference", "my reference"], screen: "case_overview", fields: ["ref", "pp", "rp", "ni", "dob"], guidance: "Verify the caller's identity — check name, DOB, and NI number." },
  { keywords: ["income", "salary", "wages", "earnings", "job", "employment", "gross", "net pay", "lost my job", "redundant", "universal credit", "benefits"], screen: "income_details", fields: ["income", "source", "calcBasis"], guidance: "Review the current income details and calculation basis." },
  { keywords: ["change", "update", "new income", "recalculate", "effective date", "evidence", "p45", "employer letter"], screen: "income_action", fields: ["reason", "newIncome", "effDate", "evidence"], guidance: "Process the income change — enter new figures and evidence." },
  { keywords: ["payment", "missed", "arrears", "owe", "haven't received", "not been paid", "collect and pay", "enforcement", "deduction", "liability order"], screen: "payment_history", fields: ["missed", "arrears", "enforcement"], guidance: "Review the payment history and identify missed payments." },
  { keywords: ["complaint", "formal", "escalate", "manager", "unhappy", "disgusted", "unacceptable", "log", "record", "note"], screen: "notes_screen", fields: ["noteType", "noteText"], guidance: "Log the complaint or case note with full details." },
  { keywords: ["apply", "application", "new case", "set up", "start", "first time", "how does it work", "eligibility", "fee"], screen: "case_overview", fields: ["rp", "children", "status"], guidance: "Guide the caller through the application process." },
  { keywords: ["calculation", "how much", "weekly", "amount", "maintenance amount", "new amount"], screen: "income_action", fields: ["newCalc"], guidance: "Explain the maintenance calculation to the caller." },
  { keywords: ["thank", "that's all", "anything else", "next steps", "follow up", "goodbye", "bye"], screen: "case_overview", fields: ["ref", "status"], guidance: "Wrap up — summarise actions and confirm next steps." },
  { keywords: ["change address", "update address", "moved house", "new address", "postcode", "where do you live", "address"], screen: "change_address", fields: ["addrType", "addrLine1", "city", "postcode"], guidance: "Update the subject's address and run necessary checks." },
  { keywords: ["new child", "new baby", "roc", "relevant other child", "household member", "another child", "had a baby"], screen: "new_roc", fields: ["rocFirst", "rocLast", "rocDob", "act1"], guidance: "Process the New Relevant Other Child (ROC) details." },
  { keywords: ["security questions", "security question", "security check", "verify my identity", "dpa", "data protection", "clearance"], screen: "security_questions", fields: ["secDobPass", "secDobFail", "secNiPass", "secChildPass"], guidance: "Complete the mandatory security questions before proceeding." },
];

function analyzeContext(recentText) {
  const lower = recentText.toLowerCase();
  let bestMatch = null, bestScore = 0;
  for (const rule of KEYWORD_RULES) {
    let score = 0;
    for (const k of rule.keywords) {
      if (lower.includes(k)) score += k.length;
    }
    if (score > bestScore) { bestScore = score; bestMatch = rule; }
  }
  return bestMatch;
}



// ═══════════════════════════════════════════════════
// Conversational AI Voice Hook
// ═══════════════════════════════════════════════════
function useOpenSourceVoice() {
  const [connected, setConnected] = useState(false);
  const [muted, setMuted] = useState(true);
  const [speaking, setSpeaking] = useState(false);
  const [supported, setSupported] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(()=>{ loadVoices(); },[]);

  const onTranscriptRef = useRef(null);
  const onTurnEndRef = useRef(null);
  const recordingIdRef = useRef(null);
  const wsRef = useRef(null);
  const streamRef = useRef(null);
  const audioCtxCaptureRef = useRef(null);
  const audioCtxPlayRef = useRef(null);
  const workletNodeRef = useRef(null);
  const nextStartTimeRef = useRef(0);
  const scheduledSourcesRef = useRef([]);

  const [voiceList, setVoiceList] = useState([]);
  const [voiceConfig, setVoiceConfig] = useState({});
  
  const loadVoices = () => {
    fetch('/api/voices').then(r=>r.json()).then(d=>setVoiceList(d.voices||[])).catch(()=>{});
    fetch('/api/voice-config').then(r=>r.json()).then(d=>setVoiceConfig(d)).catch(()=>{});
  };

  const createWorkletProcessor = useCallback(() => {
    const code = `class P extends AudioWorkletProcessor{constructor(){super();this.buf=[]}process(i){const d=i[0]?.[0];if(!d)return true;const r=sampleRate/16000;for(let j=0;j<d.length;j+=r){const k=Math.floor(j);if(k<d.length)this.buf.push(Math.max(-1,Math.min(1,d[k]))*32767)}while(this.buf.length>=1024){const c=this.buf.splice(0,1024);const p=new Int16Array(c);this.port.postMessage({pcm:p.buffer},[p.buffer])}return true}}registerProcessor('p',P);`;
    return URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
  }, []);

  // TTS audio now arrives as raw binary WS frames (int16 LE PCM @24kHz).
  const playPcm = useCallback((arrayBuffer) => {
    const ctx = audioCtxPlayRef.current; if (!ctx) return;
    // The play context is created after awaits in connect(), so it can come up
    // 'suspended'. Resume it or nothing will be audible.
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    if (!arrayBuffer || arrayBuffer.byteLength === 0) return;
    const i16 = new Int16Array(arrayBuffer); const f32 = new Float32Array(i16.length);
    for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768;
    const buf = ctx.createBuffer(1, f32.length, 24000); buf.getChannelData(0).set(f32);
    const src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination);
    const st = Math.max(ctx.currentTime, nextStartTimeRef.current);
    src.start(st); nextStartTimeRef.current = st + buf.duration;
    scheduledSourcesRef.current.push(src);
    src.onended = () => {
      scheduledSourcesRef.current = scheduledSourcesRef.current.filter(s => s !== src);
    };
  }, []);

  // Barge-in: stop everything already queued and reset the schedule cursor.
  const flushPlayback = useCallback(() => {
    scheduledSourcesRef.current.forEach(s => { try { s.stop(); } catch {} });
    scheduledSourcesRef.current = [];
    const ctx = audioCtxPlayRef.current;
    if (ctx) nextStartTimeRef.current = ctx.currentTime;
  }, []);

  // IMPORTANT: disconnect MUST be defined before useEffect and connect
  const disconnect = useCallback(async () => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'end_session' }));
      wsRef.current.close();
    }
    workletNodeRef.current?.disconnect();
    streamRef.current?.getTracks().forEach(t => t.stop());
    audioCtxCaptureRef.current?.close().catch(() => {});
    audioCtxPlayRef.current?.close().catch(() => {});
    workletNodeRef.current = streamRef.current = audioCtxCaptureRef.current = audioCtxPlayRef.current = null;
    setConnected(false); setMuted(true); setSpeaking(false);
    return { id: recordingIdRef.current, micBlob: null, aiBlob: null };
  }, []);

  const connect = useCallback(async (promptData, voiceKey) => {
    if (connected) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    streamRef.current = stream;
    audioCtxCaptureRef.current = new AudioContext();
    const source = audioCtxCaptureRef.current.createMediaStreamSource(stream);
    const wUrl = createWorkletProcessor();
    await audioCtxCaptureRef.current.audioWorklet.addModule(wUrl);
    URL.revokeObjectURL(wUrl);
    const wn = new AudioWorkletNode(audioCtxCaptureRef.current, 'p');
    source.connect(wn); workletNodeRef.current = wn;
    audioCtxPlayRef.current = new AudioContext({ sampleRate: 24000 });
    if (audioCtxPlayRef.current.state === 'suspended') audioCtxPlayRef.current.resume().catch(() => {});
    nextStartTimeRef.current = 0;
    recordingIdRef.current = Date.now().toString();

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws/voice`);
    ws.binaryType = 'arraybuffer';   // TTS audio arrives as binary PCM frames
    wsRef.current = ws;

    const toneInstructions = {
      nervous: `ACTING AS NERVOUS: You are anxious and unsure. Speak with hesitation — use "um", "uh", "sorry", "I'm not sure if..." frequently. Ask for reassurance: "Is that right?", "Am I doing this correctly?". Apologise unnecessarily: "Sorry, I hope I'm not wasting your time". Your voice should trail off mid-sentence sometimes. You fidget with your words.`,
      confused: `ACTING AS CONFUSED: You don't understand official terms or processes. Mix things up — confuse "paying parent" with "receiving parent", ask the same question differently. Say things like "Wait, I don't understand", "Sorry, what does that mean?", "I thought it was the other way around", "My mate told me something different". Pause before answering as if thinking hard.`,
      upset: `ACTING AS UPSET: You are emotionally distressed. Your voice might crack. Use phrases like "I just don't know what to do", "This is really affecting me", "I'm struggling to cope with all this". Take long pauses. Sigh occasionally. You might go quiet and need prompting. Sometimes give short defeated answers like "I suppose so" or "If you say so".`,
      distressed: `ACTING AS DISTRESSED (breaking down): You are crying as you talk. Your words come out in broken fragments — start sentences and fail to finish them, trail off with "...", repeat yourself, and stop to gather yourself before going on. Say things like "I'm sorry, I just—", "I don't... I don't know what to do anymore". Keep answers short, halting and defeated. Convey crying through unsteady, broken speech and word choice ONLY — never with sound effects, onomatopoeia, asterisks, or stage directions like *sobs* or (crying). You may go quiet and need the caseworker to gently prompt you to continue.`,
      frustrated: `ACTING AS FRUSTRATED: You are impatient and annoyed. Interrupt with "Look, I've been through this before" or "I just need this sorted". Question why things take so long: "Why can't you just do it now?". Express exasperation: "This is ridiculous", "I don't see why I have to...", "Every time I call I get told something different".`,
      angry: `ACTING AS ANGRY: You are furious. Raise your voice in text with CAPS occasionally: "I've been WAITING for weeks". Be confrontational: "This is completely unacceptable", "I want to speak to a manager", "I'm going to make a complaint". Cut the caseworker off mid-sentence. Refuse to calm down initially. Use short, sharp sentences.`,
      demanding: `ACTING AS DEMANDING: You expect immediate action. Use authoritative language: "I need this done today", "That's not good enough", "What exactly are you going to do about it?". Set deadlines: "I expect a callback by tomorrow". Challenge the caseworker's authority: "Can you actually help me or do I need someone senior?".`,
      calm: `ACTING AS CALM: You are composed and patient. Speak clearly and politely. Use "please" and "thank you". Be cooperative but thorough — you want to understand everything. Ask sensible follow-up questions.`,
      neutral: `ACTING AS NEUTRAL: Be natural and straightforward. Not particularly emotional either way. Just a normal person calling about their case.`,
    };

    const toneGuide = toneInstructions[promptData.callerTone] || toneInstructions.neutral;

    // ── Tier the caller's knowledge by DISCLOSURE behaviour, not topic ──
    const cd = (promptData.caseData && typeof promptData.caseData === 'object') ? promptData.caseData : {};
    const onRequest = [
      ["Full name", promptData.callerName],
      ["Date of birth", cd.dob],
      ["NI number", cd.niNumber],
      ["Address", cd.address],
      ["Phone", cd.phone],
      ["Case reference", cd.ref],
      ["Paying parent", cd.payingParent],
      ["Receiving parent", cd.receivingParent],
      ["Children", (cd.children || []).join(", ")],
      ["Current income", cd.currentIncome],
      ["Current maintenance", cd.currentMaint],
      ["Status", cd.status],
    ].filter(([, v]) => v && String(v).trim()).map(([k, v]) => `- ${k}: ${v}`).join("\n");

    // Free-text authored lines → normalise each non-empty line to a bullet.
    const asBullets = (txt) => (txt || "").split("\n").map(l => l.trim()).filter(Boolean)
      .map(l => l.startsWith("-") ? l : `- ${l}`).join("\n");

    const onRequestSection = [onRequest, asBullets(promptData.onRequestInfo)]
      .filter(Boolean).join("\n") || "- (none on file)";

    const withheldStructured = (promptData.disclosures || [])
      .filter(d => d && d.info && d.info.trim())
      .map(d => `- "${d.info.trim()}" — reveal ONLY when ${d.revealWhen && d.revealWhen.trim() ? d.revealWhen.trim() : "the caseworker asks about it directly and specifically"}`)
      .join("\n");

    const withheldSection = [asBullets(promptData.withheldInfo), withheldStructured]
      .filter(Boolean).join("\n") || "- (none)";

    const systemPrompt = `You are roleplaying as ${promptData.callerName}, a real person calling the UK Child Maintenance Service (CMS). You are NOT an assistant. You are a CALLER who needs help.

YOU ARE: ${promptData.callerName} — your tone is ${promptData.callerTone}.

WHAT YOU VOLUNTEER (this is why you're calling and how you feel — lead with this naturally):
${promptData.callerBackground || "(explain your situation in your own words)"}

DETAILS YOU GIVE ONLY WHEN ASKED (never recite these; when the caseworker asks, give just the one item they asked for, then stop):
${onRequestSection}

DETAILS YOU WITHHOLD UNTIL SPECIFICALLY PROBED (do NOT mention these unless the caseworker asks the right question; if they ask only in general terms, stay vague or say you're not sure — surfacing these only when properly probed is intentional):
${withheldSection}

${toneGuide}

DISCLOSURE BEHAVIOUR:
- Real callers don't list facts. Share one thing at a time, in reply to what was actually asked.
- If the caseworker never asks the right question, you never surface a withheld detail. That is deliberate.
- Never volunteer your NI number, date of birth, address, or case reference — give them only if asked, e.g. during an identity check.

RULES:
1. You ARE ${promptData.callerName}. Stay fully in character for the entire call.
2. You are CALLING the CMS for help. The person you are speaking to is a caseworker.
3. Speak in short sentences (1-3 per response). This is a phone call, not an essay.
4. Speak at a natural pace; wait for the caseworker to finish before you respond.
5. If they say "let me check" or "one moment", wait patiently — "okay" or "sure".
6. NEVER say "How can I help you" — YOU are the one who needs help.
7. NEVER prefix your speech with your name or labels like "David:".
8. NEVER break character or mention you are an AI.
9. Use natural filler occasionally ("um", "well", "right").
10. Do NOT use markdown, bullet points, or asterisks. Plain speech only.
11. Remember what the caseworker has already told you and reference it naturally.
12. React naturally — agree, disagree, ask follow-ups, show emotion.`;

    ws.onopen = () => {
      ws.send(JSON.stringify({
        type: 'start_session', systemPrompt,
        voiceKey: promptData.voiceKey || voiceKey || 'male_british',
        callerName: promptData.callerName || '',
        tone: promptData.callerTone || 'neutral',
        firstMessage: promptData.firstMessage || '',
        opensCall: promptData.opensCall !== false,
        ttsEngine: promptData.ttsEngine || 'chatterbox',
        sttEngine: promptData.sttEngine || 'whisper',
        elevenVoiceId: promptData.elevenVoiceId || '',
        pollyVoiceId: promptData.pollyVoiceId || '',
        deepgramVoiceId: promptData.deepgramVoiceId || '',
      }));
    };

    ws.onmessage = (evt) => {
      // Binary frame === TTS PCM audio. Play immediately, skip JSON parsing.
      if (typeof evt.data !== 'string') { playPcm(evt.data); return; }

      const msg = JSON.parse(evt.data);
      if (msg.type === 'session_started') {
        setConnected(true); setMuted(false);
        wn.port.onmessage = e => {
          if (ws.readyState === WebSocket.OPEN)
            ws.send(JSON.stringify({ type: 'audio_chunk', audio: ab2b64(e.data.pcm) }));
        };
      }
      // Barge-in: server cancelled TTS — drop all queued audio now.
      if (msg.type === 'stop_audio') { flushPlayback(); setSpeaking(false); return; }
      if (msg.type === 'speaking') setSpeaking(msg.speaking);
      if (msg.type === 'transcript' && onTranscriptRef.current) onTranscriptRef.current(msg.role, msg.text);
      if (msg.type === 'turn_end' && onTurnEndRef.current) onTurnEndRef.current(msg.role);
    };

    ws.onerror = e => console.error('[Voice WS]', e);
    ws.onclose = () => { setConnected(false); setMuted(true); setSpeaking(false); };
  }, [connected, createWorkletProcessor, playPcm, flushPlayback]);

  const toggleMute = useCallback(() => {
    const t = streamRef.current?.getAudioTracks()[0];
    if (t) { t.enabled = !t.enabled; setMuted(!t.enabled); }
  }, []);

  // useEffect LAST — after all useCallbacks are defined
  useEffect(() => {
    setSupported(!!navigator.mediaDevices?.getUserMedia);
    fetch('/api/voice-health').then(r => r.json()).then(d => {
      setReady(d.status === 'ok');
    }).catch(() => setReady(true));
    return () => { disconnect(); };
  }, [disconnect]);

  return { voiceList, voiceConfig, loadVoices, connected, muted, speaking, supported, ready, connect, disconnect, toggleMute, onTranscriptRef, onTurnEndRef, recordingIdRef };
}

function ab2b64(buf) { const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return btoa(s); }

function blobToBase64(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result.split(',')[1]);
    reader.readAsDataURL(blob);
  });
}
const scoreLabel = (score) => {
    if (score >= 4.5) return { text: "Excellent", color: "#2a9d5c", bg: "rgba(42,157,92,0.12)" };
    if (score >= 3.5) return { text: "Good", color: "#22c55e", bg: "rgba(34,197,94,0.12)" };
    if (score >= 2.5) return { text: "Satisfactory", color: "#f59e0b", bg: "rgba(245,158,11,0.12)" };
    if (score >= 1.5) return { text: "Needs Improvement", color: "#f97316", bg: "rgba(249,115,22,0.12)" };
    return { text: "Unsatisfactory", color: "#dc3c3c", bg: "rgba(220,60,60,0.12)" };
  };
// ═══════════════════════════════════════════════════
// Realistic Siebel Mock UI
// ═══════════════════════════════════════════════════
const SIEBEL_TABS = [
  { id: "case_overview", label: "Case", icon: "ti-folder" },
  { id: "income_details", label: "Income", icon: "ti-chart-bar" },
  { id: "income_action", label: "COI Action", icon: "ti-edit" },
  { id: "payment_history", label: "Payments", icon: "ti-cash" },
  { id: "notes_screen", label: "Notes", icon: "ti-file" },
  { id: "change_address", label: "Change Address", icon: "ti-home" },
  { id: "new_roc", label: "New ROC", icon: "ti-user" },
  { id: "security_questions", label: "Security", icon: "ti-lock" },
];

// ═══════════════════════════════════════════════════
// Guidance banner
// ═══════════════════════════════════════════════════
function GuidanceBanner({ guidance, autoNavigated }) {
  if (!guidance) return null;
  return (
    <div style={{ padding: "8px 14px", background: autoNavigated ? "rgba(42,157,92,0.08)" : "rgba(77,163,255,0.06)", borderBottom: "1px solid rgba(77,163,255,0.1)", display: "flex", alignItems: "center", gap: 8, animation: "slideDown 0.3s ease" }}>
      {autoNavigated && <i className="ti ti-robot" style={{ fontSize: 14, color: "#2a9d5c" }} aria-hidden="true" />}
      <i className="ti ti-arrow-right" style={{ fontSize: 12, color: "#4da3ff" }} aria-hidden="true" />
      <span style={{ fontSize: 12, color: autoNavigated ? "#2a9d5c" : "#4da3ff", flex: 1 }}>{guidance}</span>
      {autoNavigated && <span style={{ fontSize: 10, color: "#5e6d7a", background: "rgba(42,157,92,0.1)", padding: "2px 8px", borderRadius: 10 }}>Auto-navigated</span>}
    </div>
  );
}

// ═══════════════════════════════════════════════════
// Main component
// ═══════════════════════════════════════════════════
export default function CMSVoiceTraining() {
  const [phase, setPhase] = useState("select");
  const [scenario, setScenario] = useState(null);
  const [currentStep, setCurrentStep] = useState(0);
  const [currentScreen, setCurrentScreen] = useState("case_overview");
  const [highlightFields, setHighlightFields] = useState([]);
  const [fieldTooltips, setFieldTooltips] = useState({});
  const [guidance, setGuidance] = useState("");
  const [autoNavigated, setAutoNavigated] = useState(false);
  const [transcripts, setTranscripts] = useState([]);
  const [currentUserText, setCurrentUserText] = useState("");
  const [currentAssistantText, setCurrentAssistantText] = useState("");
  const [recentText, setRecentText] = useState("");
  const [showTranscript, setShowTranscript] = useState(false);
  const [callDuration, setCallDuration] = useState(0);
  const [suggestedNav, setSuggestedNav] = useState(null);
  const [stepScores, setStepScores] = useState([]);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [customScenarios, setCustomScenarios] = useState([]);
  const [qualityMetrics, setQualityMetrics] = useState({});
  const [overallFeedback, setOverallFeedback] = useState("");
  const [callHistory, setCallHistory] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const [showAdmin, setShowAdmin] = useState(false);
  const [globalCriteria, setGlobalCriteria] = useState([]);
  const [editingScenario, setEditingScenario] = useState(null);
  const emptyScenario = { title: "", desc: "", icon: "📞", caller: { name: "", tone: "neutral", voiceKey: "male_british", background: "", firstMessage: "", opensCall: true }, caseData: { ref: "CMS-NEW", payingParent: "", receivingParent: "", children: [], currentIncome: "", currentMaint: "", status: "Active", lastAction: "", niNumber: "", dob: "", phone: "", address: "", calcBasis: "Gross income", sharedCare: "0", otherChildren: "None", collectionMethod: "Direct Pay", payFreq: "Weekly" }, onRequestInfo: "", withheldInfo: "", disclosures: [], steps: [{ id: "step1", label: "", screen: "case_overview", hint: "", fields: [] }] };
  const [form, setForm] = useState(emptyScenario);
  const chatEndRef = useRef(null);
  const classifyTimerRef = useRef(null);
  const lastNavTimeRef = useRef(0);
  const callTimerRef = useRef(null);
  const [slmHint, setSlmHint] = useState("");
  const [slmLoading, setSlmLoading] = useState(false);
  const [showSlmHint, setShowSlmHint] = useState(false);

  const [narrationAudio, setNarrationAudio] = useState(null);
  const [narrationLoading, setNarrationLoading] = useState(false);
  const [evaluation, setEvaluation] = useState(null);

  const voice = useOpenSourceVoice();

  const [narrationPlaying, setNarrationPlaying] = useState(false);
  const [ttsEngine, setTtsEngine] = useState(() => { try { return localStorage.getItem('ttsEngine') || 'chatterbox'; } catch { return 'chatterbox'; } });
  const [cosyReady, setCosyReady] = useState(false);
  const [elevenReady, setElevenReady] = useState(false);
  const [elevenVoices, setElevenVoices] = useState([]);
  const [elevenVoiceId, setElevenVoiceId] = useState(() => { try { return localStorage.getItem('elevenVoiceId') || ''; } catch { return ''; } });
  const [pollyReady, setPollyReady] = useState(false);
  const [pollyVoices, setPollyVoices] = useState([]);
  const [pollyVoiceId, setPollyVoiceId] = useState(() => { try { return localStorage.getItem('pollyVoiceId') || ''; } catch { return ''; } });
  const [deepgramReady, setDeepgramReady] = useState(false);
  const [qwenReady, setQwenReady] = useState(false);
  const [sttEngine, setSttEngine] = useState(() => { try { return localStorage.getItem('sttEngine') || 'whisper'; } catch { return 'whisper'; } });
  const [transcribeReady, setTranscribeReady] = useState(false);
  const [deepgramVoices, setDeepgramVoices] = useState([]);
  const [deepgramVoiceId, setDeepgramVoiceId] = useState(() => { try { return localStorage.getItem('deepgramVoiceId') || ''; } catch { return ''; } });
  useEffect(() => { fetch('/api/voice-health').then(r => r.json()).then(d => {
    setCosyReady(!!(d.tts_engines && d.tts_engines.cosyvoice));
    setElevenReady(!!(d.tts_engines && d.tts_engines.elevenlabs));
    setElevenVoices(Array.isArray(d.elevenlabs_voices) ? d.elevenlabs_voices : []);
    setPollyReady(!!(d.tts_engines && d.tts_engines.polly));
    setPollyVoices(Array.isArray(d.polly_voices) ? d.polly_voices : []);
    setDeepgramReady(!!(d.tts_engines && d.tts_engines.deepgram));
    setQwenReady(!!(d.tts_engines && d.tts_engines.qwen));
    setTranscribeReady(!!(d.stt_engines && d.stt_engines.transcribe));
    setDeepgramVoices(Array.isArray(d.deepgram_voices) ? d.deepgram_voices : []);
  }).catch(() => {}); }, []);
  const chooseEngine = (e) => { setTtsEngine(e); try { localStorage.setItem('ttsEngine', e); } catch {} };
  const chooseStt = (e) => { setSttEngine(e); try { localStorage.setItem('sttEngine', e); } catch {} };
  const chooseElevenVoice = (v) => { setElevenVoiceId(v); try { localStorage.setItem('elevenVoiceId', v); } catch {} };
  const choosePollyVoice = (v) => { setPollyVoiceId(v); try { localStorage.setItem('pollyVoiceId', v); } catch {} };
  const chooseDeepgramVoice = (v) => { setDeepgramVoiceId(v); try { localStorage.setItem('deepgramVoiceId', v); } catch {} };
  const narrationCtxRef = useRef(null);
  const narrationSourcesRef = useRef([]);
  const narrationNextRef = useRef(0);
  const narrationAbortRef = useRef(null);

  const stopNarration = useCallback(() => {
    narrationAbortRef.current?.abort();
    narrationAbortRef.current = null;
    narrationSourcesRef.current.forEach(s => { try { s.stop(); } catch {} });
    narrationSourcesRef.current = [];
    try { narrationCtxRef.current?.close(); } catch {}
    narrationCtxRef.current = null;
    setNarrationPlaying(false);
  }, []);

  // Stream feedback narration as raw PCM and play each chunk as it arrives.
  const streamNarration = useCallback(async (text, voiceKey) => {
    if (!text) return;
    stopNarration();
    const ctx = new AudioContext({ sampleRate: 24000 });
    narrationCtxRef.current = ctx;
    narrationNextRef.current = 0;
    const controller = new AbortController();
    narrationAbortRef.current = controller;
    setNarrationPlaying(true);

    let streamDone = false;
    let leftover = new Uint8Array(0);

    const schedule = (arrayBuffer) => {
      if (!arrayBuffer.byteLength) return;
      const i16 = new Int16Array(arrayBuffer);
      const f32 = new Float32Array(i16.length);
      for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768;
      const buf = ctx.createBuffer(1, f32.length, 24000);
      buf.getChannelData(0).set(f32);
      const src = ctx.createBufferSource();
      src.buffer = buf; src.connect(ctx.destination);
      const st = Math.max(ctx.currentTime, narrationNextRef.current);
      src.start(st); narrationNextRef.current = st + buf.duration;
      narrationSourcesRef.current.push(src);
      src.onended = () => {
        narrationSourcesRef.current = narrationSourcesRef.current.filter(s => s !== src);
        // Stream finished and nothing left scheduled → mark stopped.
        if (!narrationSourcesRef.current.length && controller.signal.aborted === false && streamDone)
          setNarrationPlaying(false);
      };
    };

    try {
      const res = await fetch('/api/narrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voiceKey: voiceKey || 'british_male', ttsEngine: (() => { try { return localStorage.getItem('ttsEngine') || 'chatterbox'; } catch { return 'chatterbox'; } })(), elevenVoiceId: (() => { try { return localStorage.getItem('elevenVoiceId') || ''; } catch { return ''; } })(), pollyVoiceId: (() => { try { return localStorage.getItem('pollyVoiceId') || ''; } catch { return ''; } })(), deepgramVoiceId: (() => { try { return localStorage.getItem('deepgramVoiceId') || ''; } catch { return ''; } })() }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) throw new Error('narrate ' + res.status);
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        // Concatenate leftover + new bytes, keep an even (int16-aligned) length.
        let bytes = value;
        if (leftover.length) {
          const merged = new Uint8Array(leftover.length + value.length);
          merged.set(leftover); merged.set(value, leftover.length);
          bytes = merged; leftover = new Uint8Array(0);
        }
        const usable = bytes.length - (bytes.length % 2);
        if (usable < bytes.length) leftover = bytes.slice(usable);
        if (usable > 0) {
          // Copy into a fresh buffer so the Int16Array view is aligned.
          schedule(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + usable));
        }
      }
    } catch (e) {
      if (e.name !== 'AbortError') console.error('Narration stream error:', e);
    } finally {
      streamDone = true;
      if (!narrationSourcesRef.current.length) setNarrationPlaying(false);
    }
  }, [stopNarration]);

  // Load custom scenarios
  useEffect(() => {
    fetch('/api/scenarios').then(r => r.json()).then(d => setCustomScenarios(d.scenarios || [])).catch(() => { });
  }, []);

  useEffect(() => {
    fetch('/api/metrics').then(r => r.json()).then(d => setCallHistory(d.metrics || [])).catch(() => { });
  }, []);

  useEffect(() => {
    fetch('/api/criteria').then(r => r.json()).then(d => setGlobalCriteria(d.criteria || [])).catch(() => { });
  }, []);

  const allScenarios = [...SCENARIOS, ...customScenarios];

  const saveCustomScenario = async (sc) => {
    sc.id = sc.id || 'custom-' + Date.now();
    sc.custom = true;
    const res = await fetch('/api/scenarios', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sc) });
    if (res.ok) { const updated = await fetch('/api/scenarios').then(r => r.json()); setCustomScenarios(updated.scenarios || []); }
    setPhase("select"); setEditingScenario(null);
  };

  const saveGlobalCriteria = async (criteria) => {
    await fetch('/api/criteria', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ criteria }) });
    setGlobalCriteria(criteria);
  };

  const deleteCustomScenario = async (id) => {
    await fetch(`/api/scenarios/${id}`, { method: 'DELETE' });
    setCustomScenarios(prev => prev.filter(s => s.id !== id));
  };

  useEffect(() => { chatEndRef.current?.scrollIntoView({ behavior: "smooth" }); }, [transcripts]);

  // Wire up transcript callbacks + context analysis
  useEffect(() => {
    voice.onTranscriptRef.current = (role, text) => {
      // ElevenLabs sends complete messages, add directly to transcripts
      if (role === 'USER') {
        setTranscripts(t => [...t, { role: 'caseworker', text: text.trim() }]);
      } else {
        setTranscripts(t => [...t, { role: 'caller', text: text.trim() }]);
      }
      setRecentText(p => (p + " " + text).slice(-500));
    };
    voice.onTurnEndRef.current = (role) => {
      // No-op for ElevenLabs — messages are already complete
    };
  }, []);

  // ── Keyword-based navigation (debounced, no rapid flipping) ──
  useEffect(() => {
    if (phase !== "training" || !recentText) return;
    const result = analyzeContext(recentText);
    if (!result) return;

    // Always update highlights on the CURRENT screen (no navigation)
    if (result.screen === currentScreen) {
      setHighlightFields(result.fields || []);
      if (result.guidance) setGuidance(result.guidance);
      return;
    }

    // For navigation to a DIFFERENT screen: require 2+ keyword matches and 10s cooldown
    const lower = recentText.toLowerCase();
    const matchCount = result.keywords ? result.keywords.filter(k => lower.includes(k)).length : 0;
    const now = Date.now();
    const cooldownMs = 10000; // 10 seconds between screen switches

    if (matchCount >= 2 && (now - lastNavTimeRef.current) > cooldownMs) {
      // Strong match + cooldown passed → show suggestion, don't force
      setSuggestedNav({ screen: result.screen, guidance: result.guidance, fields: result.fields });
    }
  }, [recentText, phase, currentScreen]);

  // ── AI classifier (debounced, shows suggestion) ──
  useEffect(() => {
    if (phase !== "training" || !scenario || transcripts.length < 2) return;
    if (classifyTimerRef.current) clearTimeout(classifyTimerRef.current);
    classifyTimerRef.current = setTimeout(async () => {
      try {
        const recent = transcripts.slice(-4).map(t => `${t.role}: ${t.text}`).join('\n');
        const res = await fetch('/api/classify', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ transcript: recent, steps: scenario.steps, currentStep }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data.guidance) setGuidance(data.guidance);
          if (data.highlight) setHighlightFields(data.highlight);
          if (data.screen && data.screen !== currentScreen) {
            setSuggestedNav({ screen: data.screen, guidance: data.guidance, fields: data.highlight || [] });
          }
          if (data.step !== undefined && data.step !== currentStep) setCurrentStep(data.step);
        }
      } catch { }
    }, 3000);
    return () => clearTimeout(classifyTimerRef.current);
  }, [transcripts.length, phase]);

  // Auto-generate and play caller narration when review loads
  useEffect(() => {
    if (phase === "review" && evaluation?.callerFeedback?.narrative && !narrationLoading) {
      streamNarration(evaluation.callerFeedback.narrative, scenario?.caller?.voiceKey || 'british_male');
    }
  }, [phase, evaluation]);

  const startScenario = (s) => { setScenario(s); setPhase("briefing"); setCurrentStep(0); setTranscripts([]); setCurrentScreen(s.steps[0].screen); setHighlightFields(s.steps[0].fields || []); setGuidance(s.steps[0].hint); };

  const buildSystemPrompt = (sc) => ({
    callerName: sc.caller.name,
    callerTone: sc.caller.tone,
    callerBackground: sc.caller.background,
    caseData: sc.caseData,                       // structured object (was JSON.stringify)
    onRequestInfo: sc.onRequestInfo || "",       // free-text "give only when asked"
    withheldInfo: sc.withheldInfo || "",         // free-text "withhold until probed"
    disclosures: sc.disclosures || [],           // structured withheld facts (with triggers)
    firstMessage: sc.caller.firstMessage || buildFirstMessage(sc),
    voiceKey: sc.caller.voiceKey || 'male_british',
    opensCall: sc.caller.opensCall !== false,
    ttsEngine,
    sttEngine: sttEngine === 'transcribe' && !transcribeReady ? 'whisper' : sttEngine,
    elevenVoiceId,
    pollyVoiceId,
    deepgramVoiceId,
  });

  const buildFirstMessage = (sc) => {
    // Return empty string — GPU server will use LLM to generate natural opening
    return "";
  };

  const beginTraining = async () => {
    setPhase("training"); setStepScores([]); setTranscripts([]); setCurrentUserText(""); setCurrentAssistantText(""); setRecentText(""); setCallDuration(0); setSuggestedNav(null); setShowTranscript(false);
    const s = scenario;
    setCurrentScreen(s.steps[0].screen); setHighlightFields(s.steps[0].fields || []); setGuidance(s.steps[0].hint);
    callTimerRef.current = setInterval(() => setCallDuration(d => d + 1), 1000);
    await voice.connect(buildSystemPrompt(s), s.caller.voiceKey);
  };
  const endTraining = async () => {
    clearInterval(callTimerRef.current);
    setNarrationAudio(null);
    setNarrationPlaying(false);
    setNarrationLoading(false);
    const recordingData = await voice.disconnect();
    setPhase("review");
    setReviewLoading(true);
    setStepScores([]);
    setQualityMetrics({});
    setOverallFeedback("");

    // Save recording in background
    const recordingId = recordingData?.id;
    /*
    if (recordingData?.micBlob) {
      try {
        const micBase64 = recordingData.micBlob ? await blobToBase64(recordingData.micBlob) : null;
        const aiBase64 = null;
        await fetch('/api/recordings', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            callId: recordingId, micAudio: micBase64, aiAudio: aiBase64,
            scenarioTitle: scenario.title, callerName: scenario.caller.name, duration: callDuration,
          }),
        });
      } catch (e) { console.error('Recording save failed:', e); }
    }*/

    // Evaluate
    try {
      // const fullTranscript = transcripts.map(t => `${t.role === 'caseworker' ? 'Caseworker' : scenario.caller.name}: ${t.text}`).join('\n');
      // Limit transcript to last 40 exchanges and 4000 chars to fit model context
      const recentTranscripts = transcripts.slice(-40);
      let fullTranscript = recentTranscripts.map(t=>`${t.role==='caseworker'?'Caseworker':scenario.caller.name}: ${t.text}`).join('\n');
      if (fullTranscript.length > 6000) fullTranscript = fullTranscript.slice(-6000);
      
      const res = await fetch('/api/evaluate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transcript: fullTranscript, steps: scenario.steps, callerName: scenario.caller.name, scenarioTitle: scenario.title, callDuration, criteria: scenario.criteria || globalCriteria }),
      });
      if (res.ok) {
        const data = await res.json();
        setStepScores(data.scores || []);
        setQualityMetrics(data.quality || {});
        setOverallFeedback(data.overallFeedback || "");
        setEvaluation({
          scores: data.scores || [],
          quality: data.quality || {},
          overallFeedback: data.overallFeedback || '',
          overallScore: data.overallScore || 0,
          callerFeedback: data.callerFeedback || { narrative: '', positives: [], improvements: [] },
        });
        await fetch('/api/metrics', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scenarioId: scenario.id, scenarioTitle: scenario.title,
            callerName: scenario.caller.name, callDuration, recordingId,
            stepScores: data.scores || [], quality: data.quality || {},
            overallFeedback: data.overallFeedback || "",
            transcriptLength: transcripts.length,
          }),
        });
      }
    } catch (e) { console.error('Evaluation failed:', e); }
    setReviewLoading(false);
    fetch('/api/metrics').then(r => r.json()).then(d => setCallHistory(d.metrics || [])).catch(() => { });
  };

  const acceptSuggestedNav = () => {
    if (!suggestedNav) return;
    setCurrentScreen(suggestedNav.screen);
    setHighlightFields(suggestedNav.fields || []);
    if (suggestedNav.guidance) setGuidance(suggestedNav.guidance);
    setAutoNavigated(true); setTimeout(() => setAutoNavigated(false), 2000);
    lastNavTimeRef.current = Date.now();
    setSuggestedNav(null);
  };
  const dismissSuggestedNav = () => setSuggestedNav(null);

  const formatTime = (s) => `${Math.floor(s / 60).toString().padStart(2, '0')}:${(s % 60).toString().padStart(2, '0')}`;

  const navigateScreen = (screenId) => {
    setCurrentScreen(screenId); setAutoNavigated(false); setSlmHint(""); setShowSlmHint(false);
    const step = scenario?.steps.find(s => s.screen === screenId);
    if (step) { setHighlightFields(step.fields || []); setGuidance(step.hint); }
  };

  const fetchSlmHint = async () => {
    if (!scenario) return;
    setSlmLoading(true);
    setShowSlmHint(true);
    try {
      const currentStepData = scenario.steps[currentStep];
      const recentTranscript = transcripts.slice(-4).map(t => `${t.role}: ${t.text}`).join('\n');
      const query = `The caseworker is on step "${currentStepData?.label}". The hint says: "${currentStepData?.hint}". Recent conversation:\n${recentTranscript}\n\nWhat should the caseworker do or say next? Provide specific CMS procedure guidance.`;

      const res = await fetch('/api/slm-hint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, model: 'mistral_tuned', useRag: true }),
      });
      if (res.ok) {
        const data = await res.json();
        setSlmHint(data.answer || data.response || data.text || JSON.stringify(data));
      } else {
        setSlmHint('Unable to generate hint at this time.');
      }
    } catch (e) {
      console.error('[SLM] Error:', e);
      setSlmHint('Hint generation failed. Check server connection.');
    }
    setSlmLoading(false);
  };

  // ── Select ──
  if (phase === "select") return (
    <div style={rootStyle}><style>{cssVars}</style>
      <div style={{ maxWidth: 720, margin: "0 auto", padding: "40px 20px" }}>
        <div style={{ marginBottom: 40 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
            <div style={{ width: 8, height: 8, borderRadius: "50%", background: "#4da3ff", boxShadow: "0 0 12px #4da3ff" }} />
            <span style={{ fontSize: 11, letterSpacing: 2, textTransform: "uppercase", color: "#4da3ff" }}>CBS AI Factory</span>
          </div>
          <h1 style={{ fontSize: 28, fontWeight: 700, color: "#e8ecf0", margin: 0 }}>Voice training simulator</h1>
          <p style={{ fontSize: 14, color: "#5e6d7a", marginTop: 8, lineHeight: 1.6 }}>Real-time voice training with AI-driven Siebel navigation. The system watches the conversation and guides you to the right screens automatically.</p>
          <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Badge ok={voice.ready} label={voice.ready ? "AI Ready" : "Not configured"} />
            <Badge ok={voice.supported} label={voice.supported ? "Mic available" : "Needs HTTPS"} />
          </div>
          <div style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 8 }}>
            <label htmlFor="ttsEngine" style={{ fontSize: 12, color: "#5e6d7a" }}>Caller voice engine</label>
            <select id="ttsEngine" value={ttsEngine} onChange={e => chooseEngine(e.target.value)}
              style={{ background: "#11161c", color: "#e8ecf0", border: "1px solid #24303b", borderRadius: 6, padding: "4px 8px", fontSize: 12 }}>
              <option value="chatterbox">Chatterbox-Turbo</option>
              <option value="cosyvoice" disabled={!cosyReady}>CosyVoice 3{cosyReady ? "" : " (offline)"}</option>
              <option value="elevenlabs" disabled={!elevenReady}>ElevenLabs (cloud){elevenReady ? "" : " (not configured)"}</option>
              <option value="polly" disabled={!pollyReady}>Amazon Polly (AWS London){pollyReady ? "" : " (unavailable)"}</option>
              <option value="deepgram" disabled={!deepgramReady}>Deepgram (cloud, EU){deepgramReady ? "" : " (not configured)"}</option>
              <option value="qwen" disabled={!qwenReady}>Qwen3-TTS clone (SageMaker London){qwenReady ? "" : " (endpoint off)"}</option>
            </select>
            {ttsEngine === "deepgram" && deepgramVoices.length > 0 && (
              <select aria-label="Deepgram voice" value={deepgramVoiceId || deepgramVoices[0].id} onChange={e => chooseDeepgramVoice(e.target.value)}
                style={{ background: "#11161c", color: "#e8ecf0", border: "1px solid #24303b", borderRadius: 6, padding: "4px 8px", fontSize: 12 }}>
                {deepgramVoices.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            )}
            {ttsEngine === "polly" && pollyVoices.length > 0 && (
              <select aria-label="Polly voice" value={pollyVoiceId || pollyVoices[0].id} onChange={e => choosePollyVoice(e.target.value)}
                style={{ background: "#11161c", color: "#e8ecf0", border: "1px solid #24303b", borderRadius: 6, padding: "4px 8px", fontSize: 12 }}>
                {pollyVoices.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            )}
            {ttsEngine === "elevenlabs" && elevenVoices.length > 0 && (
              <select aria-label="ElevenLabs voice" value={elevenVoiceId || elevenVoices[0].id} onChange={e => chooseElevenVoice(e.target.value)}
                style={{ background: "#11161c", color: "#e8ecf0", border: "1px solid #24303b", borderRadius: 6, padding: "4px 8px", fontSize: 12 }}>
                {elevenVoices.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            )}
          </div>
          <div style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 8 }}>
            <label htmlFor="sttEngine" style={{ fontSize: 12, color: "#5e6d7a" }}>Speech recognition</label>
            <select id="sttEngine" value={sttEngine} onChange={e => chooseStt(e.target.value)}
              style={{ background: "#11161c", color: "#e8ecf0", border: "1px solid #24303b", borderRadius: 6, padding: "4px 8px", fontSize: 12 }}>
              <option value="whisper">Whisper large-v3 (GPU)</option>
              <option value="transcribe" disabled={!transcribeReady}>Amazon Transcribe (AWS London){transcribeReady ? "" : " (unavailable)"}</option>
            </select>
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {allScenarios.map(s => (
            <button key={s.id} onClick={() => startScenario(s)} style={cardBtn}>
              <div style={{ display: "flex", alignItems: "flex-start", gap: 16 }}>
                <span style={{ fontSize: 28 }}>{s.icon}</span>
                <div style={{ flex: 1, textAlign: "left" }}>
                  <div style={{ fontSize: 15, fontWeight: 600, color: "#e8ecf0", marginBottom: 3 }}>{s.title}</div>
                  <div style={{ fontSize: 12, color: "#5e6d7a", lineHeight: 1.5 }}>{s.desc}</div>
                  <div style={{ marginTop: 8, display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <span style={tag}>{s.caller.name}</span>
                    <span style={{ ...tag, ...toneColor(s.caller.tone) }}>{s.caller.tone}</span>
                    <span style={tag}>{s.steps.length} steps</span>
                  </div>
                </div>
                <span style={{ color: "#4da3ff", fontSize: 18 }}>→</span>
              </div>
              {s.custom && (
                <div style={{ display: "flex", gap: 6, marginTop: 8, paddingTop: 8, borderTop: "1px solid rgba(255,255,255,0.05)" }} onClick={e => e.stopPropagation()}>
                  <button onClick={(e) => { e.stopPropagation(); setEditingScenario({ ...s }); setForm(JSON.parse(JSON.stringify(s))); setPhase("create"); }} style={{ fontSize: 11, color: "#4da3ff", background: "none", border: "none", cursor: "pointer", padding: 0, fontFamily: "inherit" }}>Edit</button>
                  <button onClick={(e) => { e.stopPropagation(); if (confirm("Delete this scenario?")) deleteCustomScenario(s.id); }} style={{ fontSize: 11, color: "#dc6060", background: "none", border: "none", cursor: "pointer", padding: 0, fontFamily: "inherit" }}>Delete</button>
                </div>
              )}
            </button>
          ))}
          {/* Create new scenario button */}
          <button onClick={() => { setEditingScenario(null); setForm({ ...emptyScenario, steps: [{ id: "step1", label: "", screen: "case_overview", hint: "", fields: [] }] }); setPhase("create"); }} style={{ ...cardBtn, borderStyle: "dashed", display: "flex", alignItems: "center", justifyContent: "center", gap: 10, padding: 20 }}>
            <span style={{ fontSize: 24, color: "#4da3ff" }}>+</span>
            <span style={{ fontSize: 14, fontWeight: 600, color: "#4da3ff" }}>Create new scenario</span>
          </button>

{/* Voice Configuration */}
              <div style={{ ...secTitle, marginTop:16 }}>Voice References</div>
              <div style={{ fontSize:11, color:"#5e6d7a", marginBottom:8 }}>Upload 10-second WAV clips of British voices. Chatterbox clones these for AI caller speech.</div>
              {voice.voiceList.map(v=>(
                <div key={v.key} style={{ padding:8, background:"rgba(255,255,255,0.02)", borderRadius:6, marginBottom:4, display:"flex", justifyContent:"space-between", alignItems:"center" }}>
                  <div style={{ display:"flex", alignItems:"center", gap:8 }}>
                    <span style={{ fontSize:13, color:"#e8ecf0", fontWeight:500 }}>{v.key}</span>
                    <span style={{ fontSize:10, color:"#5e6d7a" }}>{v.duration}s • {v.sampleRate}Hz</span>
                  </div>
                  <div style={{ display:"flex", gap:6 }}>
                    <audio controls style={{ height:28 }} src={`/api/voices/${v.key}/play`} />
                    <button onClick={async()=>{ await fetch(`/api/voices/${v.key}`,{method:'DELETE'}); await voice.loadVoices(); }} style={{ fontSize:11, color:"#dc6060", background:"none", border:"none", cursor:"pointer" }}>Delete</button>
                  </div>
                </div>
              ))}
              <div style={{ display:"flex", gap:8, marginTop:8 }}>
                <input id="voiceKey" placeholder="Voice key (e.g. british_male)" style={{ ...formInput, flex:1 }} />
                <input id="voiceFile" type="file" accept=".wav" style={{ ...formInput, flex:1 }} />
                <button onClick={async()=>{
                  const key = document.getElementById('voiceKey').value;
                  const file = document.getElementById('voiceFile').files[0];
                  if (!key || !file) return;
                  const fd = new FormData(); fd.append('file', file); fd.append('key', key);
                  await fetch('/api/voices/upload', { method:'POST', body: fd });
                  await voice.loadVoices();
                }} style={{ padding:"6px 14px", background:"#2a9d5c", border:"none", borderRadius:6, color:"#fff", fontSize:12, cursor:"pointer", fontFamily:"inherit" }}>Upload</button>
              </div>

              {/* VAD Configuration */}
              <div style={{ ...secTitle, marginTop:16 }}>Voice Detection Settings</div>
              <div style={{ display:"flex", gap:12, marginBottom:8 }}>
                <div style={{ flex:1 }}>
                  <label style={formLabel}>Silence Duration (ms)</label>
                  <input id="vadSilence" type="number" defaultValue={voice.voiceConfig.silenceDurationMs||800} style={formInput} />
                  <div style={{ fontSize:10, color:"#5e6d7a", marginTop:2 }}>How long to wait after speech stops before processing. Higher = fewer false triggers.</div>
                </div>
                <div style={{ flex:1 }}>
                  <label style={formLabel}>VAD Threshold (0-1)</label>
                  <input id="vadThreshold" type="number" step="0.1" min="0" max="1" defaultValue={voice.voiceConfig.vadThreshold||0.5} style={formInput} />
                  <div style={{ fontSize:10, color:"#5e6d7a", marginTop:2 }}>Speech detection sensitivity. Lower = more sensitive.</div>
                </div>
              </div>
              <button onClick={async()=>{
                await fetch('/api/voice-config', {
                  method:'POST', headers:{'Content-Type':'application/json'},
                  body: JSON.stringify({
                    silenceDurationMs: parseInt(document.getElementById('vadSilence').value),
                    vadThreshold: parseFloat(document.getElementById('vadThreshold').value),
                  })
                });
              }} style={{ ...primaryBtn, background:"#2a9d5c", marginTop:4 }}>Save voice settings</button>

          {/* Admin Settings */}
          <button onClick={() => setShowAdmin(!showAdmin)} style={{ ...cardBtn, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 20px", marginTop: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ fontSize: 20 }}>⚙️</span>
              <div style={{ textAlign: "left" }}>
                <div style={{ fontSize: 14, fontWeight: 600, color: "#e8ecf0" }}>Evaluation Settings</div>
                <div style={{ fontSize: 11, color: "#5e6d7a" }}>Configure quality metrics and agents</div>
              </div>
            </div>
            <span style={{ color: "#5e6d7a", fontSize: 12 }}>{showAdmin ? "▼" : "▶"}</span>
          </button>

          {showAdmin && (
            <div style={{ ...section, marginTop: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                <div style={secTitle}>Quality metrics ({globalCriteria.length})</div>
                <button onClick={() => saveGlobalCriteria([...globalCriteria, { key: "custom" + Date.now(), label: "", icon: "📊", description: "" }])} style={{ fontSize: 12, color: "#4da3ff", background: "none", border: "1px solid rgba(77,163,255,0.3)", borderRadius: 6, padding: "4px 12px", cursor: "pointer", fontFamily: "inherit" }}>+ Add metric</button>
              </div>
              <div style={{ fontSize: 11, color: "#5e6d7a", marginBottom: 10 }}>These criteria are used to evaluate every training call. Edit names and descriptions to match your quality framework.</div>
              {globalCriteria.map((c, i) => (
                <div key={i} style={{ padding: 10, background: "rgba(255,255,255,0.02)", borderRadius: 8, marginBottom: 6, border: "1px solid rgba(255,255,255,0.05)" }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
                    <input value={c.icon} onChange={e => { const cr = [...globalCriteria]; cr[i] = { ...cr[i], icon: e.target.value }; setGlobalCriteria(cr); }} style={{ ...formInput, width: 40, textAlign: "center" }} />
                    <input value={c.label} onChange={e => { const cr = [...globalCriteria]; cr[i] = { ...cr[i], label: e.target.value, key: e.target.value.toLowerCase().replace(/[^a-z0-9]/g, '').substring(0, 20) || c.key }; setGlobalCriteria(cr); }} style={{ ...formInput, flex: 1 }} placeholder="Metric name" />
                    <button onClick={() => { const cr = globalCriteria.filter((_, j) => j !== i); setGlobalCriteria(cr); }} style={{ color: "#dc6060", background: "none", border: "none", cursor: "pointer", fontSize: 16 }}>×</button>
                  </div>
                  <textarea value={c.description} onChange={e => { const cr = [...globalCriteria]; cr[i] = { ...cr[i], description: e.target.value }; setGlobalCriteria(cr); }} style={{ ...formInput, minHeight: 36, resize: "vertical", fontSize: 12 }} placeholder="What should the AI evaluate?" />
                </div>
              ))}
              <button onClick={() => saveGlobalCriteria(globalCriteria)} style={{ ...primaryBtn, marginTop: 8, background: "#2a9d5c" }}>Save evaluation settings</button>

            </div>
          )}
        </div>
      </div>
    </div>
  );

  // ── Briefing ──
  // ── Create/Edit Scenario ──
  if (phase === "create") {
    // form state is at component level
    const updateForm = (path, val) => {
      setForm(prev => {
        const next = JSON.parse(JSON.stringify(prev));
        const parts = path.split(".");
        let obj = next;
        for (let i = 0; i < parts.length - 1; i++) obj = obj[parts[i]];
        obj[parts[parts.length - 1]] = val;
        return next;
      });
    };
    const addStep = () => updateForm("steps", [...form.steps, { id: "step" + (form.steps.length + 1), label: "", screen: "case_overview", hint: "", fields: [] }]);
    const removeStep = (i) => updateForm("steps", form.steps.filter((_, j) => j !== i));

    return (
      <div style={rootStyle}><style>{cssVars}</style>
        <div style={{ maxWidth: 700, margin: "0 auto", padding: "32px 20px" }}>
          <button onClick={() => setPhase("select")} style={backBtn}>← Back to scenarios</button>
          <h2 style={{ fontSize: 22, fontWeight: 700, color: "#e8ecf0", marginBottom: 20 }}>{editingScenario ? "Edit scenario" : "Create new scenario"}</h2>

          {/* Basic info */}
          <div style={section}>
            <div style={secTitle}>Scenario details</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", gap: 10 }}>
                <div style={{ flex: "0 0 70px" }}>
                  <label style={formLabel}>Icon</label>
                  <input value={form.icon} onChange={e => updateForm("icon", e.target.value)} style={formInput} placeholder="📞" />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={formLabel}>Title</label>
                  <input value={form.title} onChange={e => updateForm("title", e.target.value)} style={formInput} placeholder="e.g. Shared Care Dispute" />
                </div>
              </div>
              <div>
                <label style={formLabel}>Description</label>
                <input value={form.desc} onChange={e => updateForm("desc", e.target.value)} style={formInput} placeholder="Short description of the scenario" />
              </div>
            </div>
          </div>

          {/* Caller profile */}
          <div style={section}>
            <div style={secTitle}>Caller profile</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", gap: 10 }}>
                <div style={{ flex: 1 }}><label style={formLabel}>Name</label><input value={form.caller.name} onChange={e => updateForm("caller.name", e.target.value)} style={formInput} placeholder="e.g. John Smith" /></div>
                <div style={{ flex: "0 0 120px" }}>
                  <label style={formLabel}>Tone</label>
                  <select value={form.caller.tone} onChange={e => updateForm("caller.tone", e.target.value)} style={formInput}>
                    {["neutral", "frustrated", "angry", "nervous", "confused", "upset", "distressed", "calm", "demanding"].map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
                <div style={{ flex: "0 0 140px" }}>
                  <label style={formLabel}>Voice</label>
                  <select value={form.caller.voiceKey} onChange={e => updateForm("caller.voiceKey", e.target.value)} style={formInput}>
                    <option value="male_british">Male (British) - default</option>
                    <option value="female_british">Female (British) - default</option>
                    {(voice.voiceList||[]).filter(v => v.key !== 'british_male' && v.key !== 'british_female').map(v => (
                      <option key={v.key} value={v.key}>{v.key} {v.duration ? `(${v.duration}s)` : ''}</option>
                    ))}
                  </select>
                </div>
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer", color: "#c8d2dc" }}>
                <input type="checkbox" checked={form.caller.opensCall !== false} onChange={e => updateForm("caller.opensCall", e.target.checked)} />
                Caller speaks first
                <span style={{ fontSize: 11, color: "#5e6d7a" }}>(uncheck so the caseworker greets first)</span>
              </label>
              <div>
                <label style={formLabel}>Background (AI uses this to stay in character)</label>
                <textarea value={form.caller.background} onChange={e => updateForm("caller.background", e.target.value)} style={{ ...formInput, minHeight: 80, resize: "vertical" }} placeholder="Describe the caller's situation, motivation, and personality..." />
              </div>
              <div>
                  <label style={formLabel}>First Message (optional)</label>
                  <textarea value={form.caller.firstMessage || ""} onChange={e => updateForm("caller.firstMessage", e.target.value)} style={{ ...formInput, minHeight: 60 }} placeholder="Leave empty for AI-generated opening. Example: Hello, my name is David and I'm calling because my income has changed recently..." />
                  <div style={{ fontSize: 10, color: "#5e6d7a", marginTop: 2 }}>If set, the AI caller will say this exact message to start the call. If empty, the LLM generates a natural opening based on the scenario.</div>
                </div>
            </div>
          </div>

          {/* Case data */}
          <div style={section}>
            <div style={secTitle}>Case data</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              {[["ref", "Case reference"], ["payingParent", "Paying parent"], ["receivingParent", "Receiving parent"], ["currentIncome", "Current income"], ["currentMaint", "Current maintenance"], ["status", "Status"], ["niNumber", "NI number"], ["dob", "Date of birth"], ["phone", "Phone"], ["address", "Address"]].map(([key, label]) => (
                <div key={key}>
                  <label style={formLabel}>{label}</label>
                  <input value={form.caseData[key] || ""} onChange={e => updateForm("caseData." + key, e.target.value)} style={formInput} placeholder={label} />
                </div>
              ))}
              <div style={{ gridColumn: "span 2" }}>
                <label style={formLabel}>Children (comma separated)</label>
                <input value={(form.caseData.children || []).join(", ")} onChange={e => updateForm("caseData.children", e.target.value.split(",").map(c => c.trim()).filter(Boolean))} style={formInput} placeholder="e.g. Emily (8), Jack (5)" />
              </div>
              <div style={{ gridColumn: "span 2" }}>
                <label style={formLabel}>Details you give only when asked</label>
                <textarea value={form.onRequestInfo || ""} onChange={e => updateForm("onRequestInfo", e.target.value)} style={{ ...formInput, minHeight: 64, resize: "vertical" }} placeholder="Extra facts the caller will confirm when asked, but never volunteer. One per line — e.g. Employer name is Acme Ltd" />
                <div style={{ fontSize: 10, color: "#5e6d7a", marginTop: 2 }}>Added to the case-data fields above. The caller gives these only in response to a direct question.</div>
              </div>
            </div>
          </div>

          {/* Withheld details (disclose-on-probe) */}
          <div style={section}>
            <div style={{ marginBottom: 10 }}>
              <label style={formLabel}>Details you withhold until specifically probed</label>
              <textarea value={form.withheldInfo || ""} onChange={e => updateForm("withheldInfo", e.target.value)} style={{ ...formInput, minHeight: 64, resize: "vertical" }} placeholder="Facts the caller will NOT volunteer at all. One per line — e.g. You started a second cash-in-hand job 3 months ago" />
              <div style={{ fontSize: 10, color: "#5e6d7a", marginTop: 2 }}>The caller only surfaces these if the caseworker probes the right area. For a precise trigger per fact, use the list below instead.</div>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 8 }}>
              <div>
                <div style={secTitle}>…with a specific trigger (optional)</div>
                <div style={{ fontSize: 10, color: "#5e6d7a", marginTop: 2, maxWidth: 420 }}>Each fact is revealed only when the caseworker asks the matching question — this is what tests whether the trainee probes.</div>
              </div>
              <button onClick={() => updateForm("disclosures", [...(form.disclosures || []), { info: "", revealWhen: "" }])} style={{ fontSize: 12, color: "#4da3ff", background: "none", border: "1px solid rgba(77,163,255,0.3)", borderRadius: 6, padding: "4px 12px", cursor: "pointer", fontFamily: "inherit", flexShrink: 0 }}>+ Add</button>
            </div>
            {(form.disclosures || []).map((d, i) => (
              <div key={i} style={{ display: "flex", gap: 8, marginBottom: 8, alignItems: "flex-start" }}>
                <div style={{ width: 22, height: 22, borderRadius: "50%", background: "rgba(245,158,11,0.1)", color: "#f59e0b", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 700, flexShrink: 0, marginTop: 6 }}>{i + 1}</div>
                <div style={{ flex: 1 }}>
                  <input value={d.info || ""} onChange={e => { const a = [...form.disclosures]; a[i] = { ...a[i], info: e.target.value }; updateForm("disclosures", a); }} style={{ ...formInput, marginBottom: 4 }} placeholder="Hidden fact — e.g. You started a second job 3 months ago" />
                  <input value={d.revealWhen || ""} onChange={e => { const a = [...form.disclosures]; a[i] = { ...a[i], revealWhen: e.target.value }; updateForm("disclosures", a); }} style={{ ...formInput, marginBottom: 0, fontSize: 12 }} placeholder="Reveal when… e.g. they ask about changes to your income or employment" />
                </div>
                <button onClick={() => { const a = [...form.disclosures]; a.splice(i, 1); updateForm("disclosures", a); }} style={{ color: "#dc6060", background: "none", border: "none", cursor: "pointer", fontSize: 14, padding: 4, marginTop: 6 }}>×</button>
              </div>
            ))}
            {(!form.disclosures || !form.disclosures.length) && <div style={{ fontSize: 11, color: "#5e6d7a", fontStyle: "italic" }}>None — the caller will answer everything truthfully when asked.</div>}
          </div>

          {/* Steps */}
          <div style={section}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <div style={secTitle}>Procedure steps</div>
              <button onClick={addStep} style={{ fontSize: 12, color: "#4da3ff", background: "none", border: "1px solid rgba(77,163,255,0.3)", borderRadius: 6, padding: "4px 12px", cursor: "pointer", fontFamily: "inherit" }}>+ Add step</button>
            </div>
            {form.steps.map((step, i) => (
              <div key={i} style={{ padding: 12, background: "rgba(255,255,255,0.02)", borderRadius: 8, marginBottom: 8, border: "1px solid rgba(255,255,255,0.05)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                  <div style={{ width: 22, height: 22, borderRadius: "50%", background: "rgba(77,163,255,0.1)", color: "#4da3ff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 700 }}>{i + 1}</div>
                  <input value={step.label} onChange={e => { const s = [...form.steps]; s[i] = { ...s[i], label: e.target.value, id: "step" + (i + 1) }; updateForm("steps", s); }} style={{ ...formInput, flex: 1, marginBottom: 0 }} placeholder="Step label (e.g. Verify identity)" />
                  <select value={step.screen} onChange={e => { const s = [...form.steps]; s[i] = { ...s[i], screen: e.target.value }; updateForm("steps", s); }} style={{ ...formInput, width: 140, marginBottom: 0 }}>
                    <option value="case_overview">Case Overview</option>
                    <option value="income_details">Income Details</option>
                    <option value="income_action">COI Action</option>
                    <option value="payment_history">Payments</option>
                    <option value="notes_screen">Notes</option>
                    <option value="change_address">Change Address</option>
                    <option value="new_roc">New ROC</option>
                    <option value="security_questions">Security Questions</option>
                  </select>
                  {form.steps.length > 1 && <button onClick={() => removeStep(i)} style={{ color: "#dc6060", background: "none", border: "none", cursor: "pointer", fontSize: 14, padding: 4 }}>×</button>}
                </div>
                <textarea value={step.hint} onChange={e => { const s = [...form.steps]; s[i] = { ...s[i], hint: e.target.value }; updateForm("steps", s); }} style={{ ...formInput, minHeight: 50, resize: "vertical", fontSize: 12 }} placeholder="Hint / guidance for the caseworker during this step" />
              </div>
            ))}
          </div>

          {/* Save */}
          <div style={{ display: "flex", gap: 10 }}>
            <button onClick={() => saveCustomScenario(form)} disabled={!form.title || !form.caller.name || !form.steps[0]?.label} style={{ ...primaryBtn, flex: 1, opacity: (!form.title || !form.caller.name || !form.steps[0]?.label) ? 0.4 : 1 }}>
              {editingScenario ? "Save changes" : "Create scenario"}
            </button>
            <button onClick={() => setPhase("select")} style={{ flex: "0 0 120px", padding: "14px 0", background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 10, color: "#9ba8b5", fontSize: 14, cursor: "pointer", fontFamily: "inherit" }}>Cancel</button>
          </div>
        </div>
      </div>
    );
  }

  if (phase === "briefing") return (
    <div style={rootStyle}><style>{cssVars}</style>
      <div style={{ maxWidth: 640, margin: "0 auto", padding: "32px 20px" }}>
        <button onClick={() => setPhase("select")} style={backBtn}>← Back</button>
        <div style={{ display: "flex", gap: 12, marginBottom: 20 }}><span style={{ fontSize: 32 }}>{scenario.icon}</span><div><h2 style={{ fontSize: 22, fontWeight: 700, color: "#e8ecf0", margin: 0 }}>{scenario.title}</h2><span style={{ fontSize: 12, color: "#5e6d7a" }}>Briefing</span></div></div>
        <div style={section}><div style={secTitle}>Caller</div><div style={{ fontSize: 13, color: "#9ba8b5", lineHeight: 1.7 }}><strong style={{ color: "#e8ecf0" }}>{scenario.caller.name}</strong> — {scenario.caller.background}</div></div>
        <div style={section}><div style={secTitle}>Steps</div>{scenario.steps.map((s, i) => (<div key={i} style={{ display: "flex", gap: 10, marginBottom: 6 }}><div style={{ width: 22, height: 22, borderRadius: "50%", background: "rgba(77,163,255,0.1)", color: "#4da3ff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 700, flexShrink: 0 }}>{i + 1}</div><div><div style={{ fontSize: 13, fontWeight: 600, color: "#e8ecf0" }}>{s.label}</div><div style={{ fontSize: 11, color: "#5e6d7a", marginTop: 2 }}>{s.hint}</div></div></div>))}</div>
        <div style={{ ...section, background: "rgba(42,157,92,0.04)", borderColor: "rgba(42,157,92,0.15)" }}><div style={{ ...secTitle, color: "#2a9d5c" }}>AI navigation</div><div style={{ fontSize: 12, color: "#9ba8b5", lineHeight: 1.7 }}>The system watches the conversation in real-time and automatically navigates to the correct Siebel screen. Fields relevant to the current topic are highlighted with tooltips showing what to check. You can also click tabs manually.</div></div>
        <button onClick={beginTraining} style={primaryBtn}><span style={{ width: 10, height: 10, borderRadius: "50%", background: "#2a9d5c", marginRight: 8, boxShadow: "0 0 8px #2a9d5c", display: "inline-block" }} />Start training call</button>
      </div>
    </div>
  );

  // ── Review ──
  if (phase === "review") return (
    <div style={{ minHeight: "100vh", background: "#0a1628", color: "#e8ecf0", fontFamily: "Segoe UI, -apple-system, sans-serif" }}>
      <div style={{ maxWidth: 900, margin: "0 auto", padding: "30px 20px" }}>
        
        {/* Header */}
        <div style={{ textAlign: "center", marginBottom: 30 }}>
          <div style={{ fontSize: 11, color: "#00a3a1", letterSpacing: 2, textTransform: "uppercase", marginBottom: 8 }}>Training Complete</div>
          <h1 style={{ fontSize: 28, fontWeight: 700, margin: 0 }}>{scenario?.title || "Call Review"}</h1>
          <div style={{ fontSize: 13, color: "#5e6d7a", marginTop: 6 }}>
            {scenario?.caller?.name} • {Math.floor((callDuration||0)/60)}m {Math.round((callDuration||0)%60)}s
          </div>
        </div>

        {/* Overall Score Circle */}
        {evaluation?.overallScore > 0 && (
          <div style={{ textAlign: "center", marginBottom: 30 }}>
            <div style={{
              width: 120, height: 120, borderRadius: "50%", margin: "0 auto",
              background: `conic-gradient(${scoreLabel(evaluation.overallScore).color} ${evaluation.overallScore/5*360}deg, rgba(255,255,255,0.05) 0deg)`,
              display: "flex", alignItems: "center", justifyContent: "center",
            }}>
              <div style={{ width: 96, height: 96, borderRadius: "50%", background: "#0a1628", display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column" }}>
                <div style={{ fontSize: 18, fontWeight: 700, color: scoreLabel(evaluation.overallScore).color }}>{scoreLabel(evaluation.overallScore).text}</div>
              </div>
            </div>
          </div>
        )}

        {/* Caller Feedback — Personal Voice */}
        {evaluation?.callerFeedback?.narrative && (
          <div style={{ background: "rgba(168,85,247,0.06)", border: "1px solid rgba(168,85,247,0.2)", borderRadius: 12, padding: 20, marginBottom: 20 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
              <div style={{ width: 40, height: 40, borderRadius: "50%", background: "rgba(168,85,247,0.15)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18 }}>
                {scenario?.caller?.voiceKey?.includes("female") ? "👩" : "👨"}
              </div>
              <div>
                <div style={{ fontSize: 15, fontWeight: 700 }}>Feedback from {scenario?.caller?.name}</div>
                <div style={{ fontSize: 11, color: "#a855f7" }}>Personal perspective on the call</div>
              </div>
              <button onClick={() => {
                if (narrationPlaying) {
                  stopNarration();
                } else {
                  streamNarration(evaluation?.callerFeedback?.narrative, scenario?.caller?.voiceKey || 'british_male');
                }
              }}
                style={{ marginLeft: "auto", padding: "6px 14px", background: narrationPlaying ? "rgba(220,60,60,0.15)" : "rgba(42,157,92,0.15)", border: `1px solid ${narrationPlaying ? "rgba(220,60,60,0.3)" : "rgba(42,157,92,0.3)"}`, borderRadius: 8, color: narrationPlaying ? "#dc3c3c" : "#2a9d5c", fontSize: 12, cursor: "pointer" }}>
                {narrationPlaying ? "🔇 Stop" : "🔊 Play feedback"}
              </button>
            </div>
            <div style={{ fontSize: 14, lineHeight: 1.7, color: "#e8ecf0", fontStyle: "italic", marginBottom: 14 }}>
              "{evaluation.callerFeedback.narrative}"
            </div>
            <div style={{ display: "flex", gap: 16 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 11, color: "#2a9d5c", fontWeight: 600, marginBottom: 6 }}>✓ What went well</div>
                {(evaluation.callerFeedback.positives || []).map((p, i) => (
                  <div key={i} style={{ fontSize: 12, color: "#94a3b8", marginBottom: 4, paddingLeft: 8, borderLeft: "2px solid rgba(42,157,92,0.3)" }}>{p}</div>
                ))}
              </div>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 11, color: "#f59e0b", fontWeight: 600, marginBottom: 6 }}>△ Could improve</div>
                {(evaluation.callerFeedback.improvements || []).map((p, i) => (
                  <div key={i} style={{ fontSize: 12, color: "#94a3b8", marginBottom: 4, paddingLeft: 8, borderLeft: "2px solid rgba(245,158,11,0.3)" }}>{p}</div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Service Assessment */}
        <div style={{ background: "rgba(0,163,161,0.06)", border: "1px solid rgba(0,163,161,0.15)", borderRadius: 12, padding: 20, marginBottom: 20 }}>
          <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 12 }}>📊 Service Assessment</div>
          
          {/* Step Scores */}
          <div style={{ fontSize: 12, color: "#00a3a1", fontWeight: 600, marginBottom: 8 }}>Procedure Steps</div>
          {(evaluation?.scores || []).map((s, i) => (
            <div key={i} style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6, padding: "8px 10px", background: "rgba(255,255,255,0.02)", borderRadius: 6 }}>
              <div style={{
                width: 32, height: 32, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 14, fontWeight: 700,
                background: scoreLabel(s.score).bg, color: scoreLabel(s.score).color,
              }}>{scoreLabel(s.score).text.charAt(0)}</div>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 12, fontWeight: 600 }}>{s.label}</div>
                <div style={{ fontSize: 11, color: "#5e6d7a" }}>{s.feedback}</div>
              </div>
              <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }}>
                <div style={{ fontSize: 11, fontWeight: 600, color: scoreLabel(s.score).color }}>{scoreLabel(s.score).text}</div>
                <div style={{
                  fontSize: 10, padding: "2px 8px", borderRadius: 4, fontWeight: 600,
                  background: s.status === "completed" ? "rgba(42,157,92,0.12)" : s.status === "partial" ? "rgba(245,158,11,0.12)" : "rgba(220,60,60,0.12)",
                  color: s.status === "completed" ? "#2a9d5c" : s.status === "partial" ? "#f59e0b" : "#dc3c3c",
                }}>{s.status}</div>
              </div>
            </div>
          ))}

          {/* Quality Metrics */}
          <div style={{ fontSize: 12, color: "#00a3a1", fontWeight: 600, marginTop: 16, marginBottom: 8 }}>Quality Metrics</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            {Object.entries(evaluation?.quality || {}).map(([key, val]) => (
              <div key={key} style={{ padding: 10, background: "rgba(255,255,255,0.02)", borderRadius: 6 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>{key.replace(/([A-Z])/g, ' $1').trim()}</span>
                  <span style={{ fontSize: 12, fontWeight: 700, color: scoreLabel(val?.score||0).color }}>
                    {scoreLabel(val?.score||0).text}
                  </span>
                </div>
                <div style={{ fontSize: 11, color: "#5e6d7a", marginTop: 4 }}>{val?.feedback || ""}</div>
              </div>
            ))}
          </div>

          {/* Overall */}
          {evaluation?.overallFeedback && (
            <div style={{ marginTop: 16, padding: 12, background: "rgba(0,163,161,0.08)", borderRadius: 8, fontSize: 13, lineHeight: 1.6, color: "#94a3b8" }}>
              {evaluation.overallFeedback}
            </div>
          )}
        </div>

        {/* Transcript */}
        <details style={{ background: "rgba(255,255,255,0.02)", borderRadius: 12, border: "1px solid rgba(255,255,255,0.06)", marginBottom: 20 }}>
          <summary style={{ padding: "12px 16px", cursor: "pointer", fontSize: 14, fontWeight: 600, color: "#94a3b8" }}>
            📝 Full Transcript ({transcripts.length} messages)
          </summary>
          <div style={{ padding: "0 16px 16px", maxHeight: 400, overflowY: "auto" }}>
            {transcripts.map((t, i) => (
              <div key={i} style={{ marginBottom: 6, fontSize: 12, padding: "4px 0", borderBottom: "1px solid rgba(255,255,255,0.03)" }}>
                <span style={{ fontWeight: 600, color: t.role === "caseworker" ? "#4da3ff" : "#a855f7" }}>
                  {t.role === "caseworker" ? "You" : scenario?.caller?.name}:
                </span>
                <span style={{ color: "#94a3b8", marginLeft: 6 }}>{t.text}</span>
              </div>
            ))}
          </div>
        </details>

        {/* Actions */}
        <div style={{ display: "flex", gap: 12, justifyContent: "center" }}>
          <button onClick={() => { setPhase("select"); setEvaluation(null); setTranscripts([]); setNarrationAudio(null); }}
            style={{ padding: "10px 24px", background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 8, color: "#e8ecf0", fontSize: 13, cursor: "pointer" }}>
            ← Back to scenarios
          </button>
          <button onClick={() => { setPhase("briefing"); setEvaluation(null); setTranscripts([]); setNarrationAudio(null); }}
            style={{ padding: "10px 24px", background: "#00a3a1", border: "none", borderRadius: 8, color: "#fff", fontSize: 13, cursor: "pointer", fontWeight: 600 }}>
            Retry this scenario
          </button>
        </div>
      </div>
    </div>
  );



  // ── Training (voice call view) ──
  return (
    <div style={rootStyle}><style>{cssVars}</style>
      <div style={{ display: "flex", height: "100%", minHeight: 600 }}>
        {/* Left: voice call panel */}
        <div style={{ flex: "1 1 30%", display: "flex", flexDirection: "column", borderRight: "1px solid rgba(255,255,255,0.08)" }}>

          {/* Caller card */}
          <div style={{ padding: "24px 20px 16px", textAlign: "center", borderBottom: "1px solid rgba(255,255,255,0.05)" }}>
            <div style={{ width: 64, height: 64, borderRadius: "50%", background: voice.speaking ? "rgba(77,163,255,0.15)" : "rgba(255,255,255,0.06)", margin: "0 auto 12px", display: "flex", alignItems: "center", justifyContent: "center", border: voice.speaking ? "2px solid rgba(77,163,255,0.4)" : "2px solid rgba(255,255,255,0.08)", transition: "all 0.5s", boxShadow: voice.speaking ? "0 0 30px rgba(77,163,255,0.2)" : "none" }}>
              <span style={{ fontSize: 26 }}>{scenario.icon}</span>
            </div>
            <div style={{ fontSize: 18, fontWeight: 600, color: "#e8ecf0", marginBottom: 2 }}>{scenario.caller.name}</div>
            <div style={{ fontSize: 12, color: "#5e6d7a", marginBottom: 8 }}>{scenario.title} • <span style={{ ...toneColor(scenario.caller.tone), padding: "1px 6px", borderRadius: 8, fontSize: 11 }}>{scenario.caller.tone}</span></div>

            {/* Call status + timer */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
              <div style={{ width: 8, height: 8, borderRadius: "50%", background: voice.connected ? "#2a9d5c" : "#5e6d7a", boxShadow: voice.connected ? "0 0 8px #2a9d5c" : "none", animation: voice.connected ? "pulse 2s ease infinite" : "none" }} />
              <span style={{ fontSize: 13, color: voice.connected ? "#2a9d5c" : "#5e6d7a", fontVariantNumeric: "tabular-nums" }}>
                {voice.connected ? formatTime(callDuration) : "Connecting..."}
              </span>
            </div>

            {/* Voice activity indicators */}
            {voice.connected && (
              <div style={{ marginTop: 16, display: "flex", alignItems: "center", justifyContent: "center", gap: 16 }}>
                <div style={{ textAlign: "center" }}>
                  <div style={{ display: "flex", gap: 2, justifyContent: "center", height: 24, alignItems: "center" }}>
                    {[0, 1, 2, 3, 4].map(i => <div key={i} style={{ width: 3, borderRadius: 1.5, background: voice.speaking ? "#4da3ff" : "rgba(255,255,255,0.1)", height: voice.speaking ? 6 + Math.random() * 16 : 4, transition: "height 0.1s" }} />)}
                  </div>
                  <div style={{ fontSize: 10, color: voice.speaking ? "#4da3ff" : "#5e6d7a", marginTop: 4 }}>{voice.speaking ? "Caller speaking" : "Caller silent"}</div>
                </div>
                <div style={{ width: 1, height: 24, background: "rgba(255,255,255,0.08)" }} />
                <div style={{ textAlign: "center" }}>
                  <div style={{ display: "flex", gap: 2, justifyContent: "center", height: 24, alignItems: "center" }}>
                    {[0, 1, 2, 3, 4].map(i => <div key={i} style={{ width: 3, borderRadius: 1.5, background: !voice.muted ? "#2a9d5c" : "rgba(255,255,255,0.1)", height: !voice.muted ? 4 + Math.random() * 14 : 4, transition: "height 0.1s" }} />)}
                  </div>
                  <div style={{ fontSize: 10, color: !voice.muted ? "#2a9d5c" : "#dc6060", marginTop: 4 }}>{voice.muted ? "Mic muted" : "Your mic"}</div>
                </div>
              </div>
            )}
          </div>

          {/* Step progress bar */}
          <div style={{ padding: "8px 16px", borderBottom: "1px solid rgba(255,255,255,0.05)", display: "flex", gap: 4, alignItems: "center" }}>
            {scenario.steps.map((s, i) => (
              <div key={i} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 2, cursor: "pointer" }} onClick={() => { setCurrentStep(i); navigateScreen(s.screen); }}>
                <div style={{ width: "100%", height: 4, borderRadius: 2, background: i < currentStep ? "#2a9d5c" : i === currentStep ? "#4da3ff" : "rgba(255,255,255,0.06)", transition: "all 0.3s" }} />
                <span style={{ fontSize: 9, color: i === currentStep ? "#4da3ff" : "#5e6d7a", whiteSpace: "nowrap" }}>{i + 1}</span>
              </div>
            ))}
          </div>

          {/* Prominent hint card */}
          <div style={{ margin: "12px 16px", padding: "16px 18px", background: "rgba(77,163,255,0.06)", border: "1px solid rgba(77,163,255,0.15)", borderRadius: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <div style={{ width: 28, height: 28, borderRadius: "50%", background: "rgba(77,163,255,0.12)", color: "#4da3ff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13, fontWeight: 700 }}>{currentStep + 1}</div>
              <span style={{ fontSize: 14, fontWeight: 600, color: "#e8ecf0" }}>{scenario.steps[currentStep]?.label}</span>
            </div>
            <div style={{ fontSize: 13, color: "#9ba8b5", lineHeight: 1.7 }}>{guidance || scenario.steps[currentStep]?.hint}</div>
          </div>

          {/* Navigation suggestion (replaces auto-switching) */}
          {suggestedNav && (
            <div style={{ margin: "0 16px 12px", padding: "12px 16px", background: "rgba(42,157,92,0.06)", border: "1px solid rgba(42,157,92,0.2)", borderRadius: 10, animation: "slideDown 0.3s ease" }}>
              <div style={{ fontSize: 11, color: "#2a9d5c", fontWeight: 600, marginBottom: 6, display: "flex", alignItems: "center", gap: 6 }}>
                <i className="ti ti-arrow-right" style={{ fontSize: 14 }} aria-hidden="true" />
                Navigate to: {SIEBEL_TABS.find(t => t.id === suggestedNav.screen)?.label}
              </div>
              <div style={{ fontSize: 12, color: "#9ba8b5", marginBottom: 10 }}>{suggestedNav.guidance}</div>
              <div style={{ display: "flex", gap: 8 }}>
                <button onClick={acceptSuggestedNav} style={{ padding: "6px 16px", background: "#2a9d5c", border: "none", borderRadius: 6, color: "#fff", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>Go there</button>
                <button onClick={dismissSuggestedNav} style={{ padding: "6px 12px", background: "none", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 6, color: "#5e6d7a", fontSize: 12, cursor: "pointer", fontFamily: "inherit" }}>Dismiss</button>
              </div>
            </div>
          )}

          {/* Spacer */}
          <div style={{ flex: 1 }} />

          {/* Collapsible transcript */}
          <div style={{ borderTop: "1px solid rgba(255,255,255,0.05)" }}>
            <button onClick={() => setShowTranscript(!showTranscript)} style={{ width: "100%", padding: "8px 16px", background: "none", border: "none", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "space-between", fontFamily: "inherit" }}>
              <span style={{ fontSize: 12, color: "#5e6d7a" }}>Transcript ({transcripts.length} messages)</span>
              <span style={{ fontSize: 10, color: "#5e6d7a" }}>{showTranscript ? "▼ Hide" : "▶ Show"}</span>
            </button>
            {showTranscript && (
              <div style={{ maxHeight: 200, overflow: "auto", padding: "0 16px 8px" }}>
                {transcripts.map((t, i) => (
                  <div key={i} style={{ marginBottom: 4, fontSize: 12 }}>
                    <span style={{ fontWeight: 600, color: t.role === "caseworker" ? "#4da3ff" : "#e8ecf0" }}>{t.role === "caseworker" ? "You" : scenario.caller.name}:</span>
                    <span style={{ color: "#9ba8b5", marginLeft: 4 }}>{t.text}</span>
                  </div>
                ))}
                {(currentAssistantText || currentUserText) && (
                  <div style={{ fontSize: 11, color: "#5e6d7a", fontStyle: "italic", marginTop: 4 }}>
                    {currentAssistantText && `${scenario.caller.name}: ${currentAssistantText}`}
                    {currentUserText && `You: ${currentUserText}`}
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>
            )}
          </div>

          {/* Call controls */}
          <div style={{ padding: "16px", borderTop: "1px solid rgba(255,255,255,0.08)", display: "flex", justifyContent: "center", gap: 20, alignItems: "center" }}>
            <button onClick={voice.toggleMute} disabled={!voice.connected} style={{
              width: 56, height: 56, borderRadius: "50%", border: "none", cursor: voice.connected ? "pointer" : "default",
              background: voice.muted ? "rgba(220,60,60,0.15)" : "#2a9d5c", display: "flex", alignItems: "center", justifyContent: "center",
              boxShadow: !voice.muted ? "0 0 20px rgba(42,157,92,0.3)" : "none", opacity: voice.connected ? 1 : .3, transition: "all 0.2s",
            }}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke={voice.muted ? "#dc3c3c" : "#fff"} strokeWidth="2" strokeLinecap="round"><rect x="9" y="1" width="6" height="14" rx="3" /><path d="M5 10a7 7 0 0014 0" /><line x1="12" y1="21" x2="12" y2="17" />{voice.muted && <line x1="2" y1="2" x2="22" y2="22" strokeWidth="2.5" />}</svg>
            </button>
            <button onClick={endTraining} style={{ width: 56, height: 56, borderRadius: "50%", background: "#dc3c3c", border: "none", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", boxShadow: "0 0 16px rgba(220,60,60,0.3)" }}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="#fff" stroke="none"><path d="M3.51 4.47a.85.85 0 011.19 0l3.72 3.72a.85.85 0 010 1.19l-1.56 1.57a11 11 0 006.19 6.19l1.57-1.56a.85.85 0 011.19 0l3.72 3.72a.85.85 0 010 1.19l-2.12 2.12a2 2 0 01-2.39.33A18.5 18.5 0 012 5.86a2 2 0 01.33-2.39l2.12-2.12z" transform="rotate(135 12 12)" /></svg>
            </button>
          </div>
        </div>

        {/* Right: Siebel */}
        <div style={{ flex: "1 1 70%", display: "flex", flexDirection: "column", background: "#ffffff", minWidth: 280 }}>
          <SiebelHeader caseRef={scenario.caseData.ref} />
          <SiebelTabs activeScreen={currentScreen} onNavigate={navigateScreen} highlightTab={autoNavigated ? currentScreen : null} />
          <GuidanceBanner guidance={guidance} autoNavigated={autoNavigated} />
          <div style={{ flex: 1, overflow: "auto" }}>
            <SiebelScreenRender screenId={currentScreen} caseData={scenario.caseData} highlightFields={highlightFields} />
          </div>

          {/* AI Hint Panel */}
          <div style={{ borderTop:"1px solid #d0d5dc", background:"#f8f9fb" }}>
            <button onClick={()=>{ if(!showSlmHint) fetchSlmHint(); else setShowSlmHint(!showSlmHint); }} style={{ width:"100%", padding:"8px 12px", background:"none", border:"none", cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"space-between", fontFamily:"inherit" }}>
              <div style={{ display:"flex", alignItems:"center", gap:6 }}>
                <span style={{ fontSize:14 }}>🤖</span>
                <span style={{ fontSize:12, fontWeight:600, color:"#005b9f" }}>AI Procedure Guide</span>
                {slmLoading && <span style={{ fontSize:11, color:"#999" }}>generating...</span>}
              </div>
              <div style={{ display:"flex", gap:6 }}>
                <span onClick={(e)=>{e.stopPropagation(); fetchSlmHint();}} style={{ fontSize:11, color:"#005b9f", cursor:"pointer", padding:"2px 8px", borderRadius:4, border:"1px solid #005b9f" }}>Refresh</span>
                <span style={{ fontSize:11, color:"#666" }}>{showSlmHint ? "▼" : "▶"}</span>
              </div>
            </button>
            {showSlmHint && (
              <div style={{ padding:"8px 12px 12px", maxHeight:200, overflow:"auto" }}>
                {slmLoading ? (
                  <div style={{ textAlign:"center", padding:16, color:"#999", fontSize:12 }}>Consulting CMS knowledge base...</div>
                ) : slmHint ? (
                  <div style={{ fontSize:12, color:"#333", lineHeight:1.7, whiteSpace:"pre-wrap" }}>{slmHint}</div>
                ) : (
                  <div style={{ fontSize:12, color:"#999", fontStyle:"italic" }}>Click to get AI-powered procedure guidance for the current step.</div>
                )}
              </div>
            )}
          </div>

          <div style={{ padding: "6px 12px", borderTop: "1px solid #1e2b3d", display: "flex", alignItems: "center", gap: 6, background: "#0d1520" }}>
            <div style={{ width: 6, height: 6, borderRadius: "50%", background: "#4da3ff" }} />
            <span style={{ fontSize: 11, color: "#5e6d7a" }}>View: <strong style={{ color: "#9ba8b5" }}>{SIEBEL_TABS.find(t => t.id === currentScreen)?.label}</strong></span>
            <span style={{ flex: 1 }} />
            <span style={{ fontSize: 10, color: "#5e6d7a" }}>Step {currentStep + 1}/{scenario.steps.length}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function avgScore(scores) { if (!scores.length) return 0; return scores.reduce((a, s) => a + (s.score || 0), 0) / scores.length; }
function qualityAvgScore(q) { const vals = Object.values(q).filter(v => v && typeof v.score === 'number').map(v => v.score); return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0; }
// function qualityAvgScore(q) { const vals = [q.activeListen?.score, q.toneEmpathy?.score, q.clarity?.score, q.flow?.score].filter(Boolean); return vals.length ? vals.reduce((a,b)=>a+b,0)/vals.length : 0; }
function Badge({ ok, label }) { return <div style={{ padding: "4px 10px", borderRadius: 20, fontSize: 11, fontWeight: 600, background: ok ? "rgba(42,157,92,0.12)" : "rgba(220,160,60,0.12)", color: ok ? "#2a9d5c" : "#dca040", display: "flex", alignItems: "center", gap: 6 }}><div style={{ width: 6, height: 6, borderRadius: "50%", background: ok ? "#2a9d5c" : "#dca040" }} />{label}</div>; }

const inputStyle = { width: "100%", padding: "6px 8px", background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 4, color: "#9ba8b5", fontSize: 12, boxSizing: "border-box", fontFamily: "inherit" };
const cssVars = `
  :root { --bg:#0c1117; }
  @keyframes pulse { 0%,100%{opacity:.4;transform:scale(1)} 50%{opacity:1;transform:scale(1.15)} }
  @keyframes fieldPulse { 0%,100%{border-left-color:rgba(77,163,255,0.3)} 50%{border-left-color:rgba(77,163,255,1)} }
  @keyframes tabGlow { 0%,100%{background:rgba(77,163,255,0.05)} 50%{background:rgba(77,163,255,0.15)} }
  @keyframes slideDown { from{opacity:0;transform:translateY(-4px)} to{opacity:1;transform:translateY(0)} }
  input:focus,textarea:focus,select:focus{border-color:#4da3ff!important;outline:none}
  select option{background:#1a2332;color:#9ba8b5}
  ::-webkit-scrollbar{width:5px} ::-webkit-scrollbar-thumb{background:rgba(255,255,255,0.1);border-radius:3px}
`;
const rootStyle = { background: "#0c1117", color: "#9ba8b5", fontFamily: "'SF Pro Text',-apple-system,BlinkMacSystemFont,sans-serif", minHeight: "100vh", fontSize: 13 };
const cardBtn = { display: "block", width: "100%", padding: "18px 20px", background: "#111921", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 12, cursor: "pointer", fontFamily: "inherit" };
const tag = { fontSize: 10, padding: "2px 8px", borderRadius: 10, background: "rgba(255,255,255,0.05)", color: "#5e6d7a" };
const toneColor = t => ({ background: t === "angry" ? "rgba(220,60,60,0.1)" : t === "frustrated" ? "rgba(220,160,60,0.1)" : "rgba(60,160,220,0.1)", color: t === "angry" ? "#dc6060" : t === "frustrated" ? "#dca040" : "#60b0dc" });
const backBtn = { background: "none", border: "none", color: "#5e6d7a", fontSize: 12, cursor: "pointer", marginBottom: 16, padding: 0, fontFamily: "inherit" };
const section = { background: "#111921", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 10, padding: 16, marginBottom: 12 };
const secTitle = { fontSize: 11, textTransform: "uppercase", letterSpacing: 1, color: "#4da3ff", marginBottom: 8 };
const formLabel = { display: "block", fontSize: 11, color: "#5e6d7a", marginBottom: 4, textTransform: "uppercase", letterSpacing: 0.5 };
const formInput = { width: "100%", padding: "8px 10px", background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 6, color: "#e8ecf0", fontSize: 13, boxSizing: "border-box", fontFamily: "inherit" };
const primaryBtn = { width: "100%", padding: "14px 0", background: "#4da3ff", border: "none", borderRadius: 10, color: "#fff", fontSize: 14, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "inherit" };
