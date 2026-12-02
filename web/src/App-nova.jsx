import { useState, useRef, useEffect, useCallback } from "react";
import { SiebelHeader, SiebelTabs, SiebelScreenRender } from "./components/SiebelUI";

// ═══════════════════════════════════════════════════
// Scenarios
// ═══════════════════════════════════════════════════
const SCENARIOS = [
  { id:"coi", title:"Change of Income", desc:"Parent reports income change", icon:"💷",
    caller:{ name:"David Thompson", tone:"frustrated", voiceKey:"male_british", background:"Paying parent who lost his job 3 weeks ago. Previously earning £32,000/year. Now on Universal Credit. Has 2 children. Wants maintenance recalculated immediately." },
    caseData:{ ref:"CMS-2024-0847291", payingParent:"David Thompson", receivingParent:"Sarah Thompson", children:["Emily (8)","Jack (5)"], currentIncome:"£32,000", currentMaint:"£61.54/week", status:"Active", lastAction:"Annual review — 14/02/2026", niNumber:"AB 12 34 56 C", dob:"14/03/1987", phone:"07912 345678", address:"14 Oak Lane, Leeds LS6 3PQ", calcBasis:"Gross income", sharedCare:"0 nights", otherChildren:"None", collectionMethod:"Direct Pay", payFreq:"Weekly" },
    steps:[
      { id:"greet", label:"Verify identity", screen:"case_overview", hint:"Confirm name, DOB, NI number. Check the Case Overview screen.", fields:["ref","pp","ni","dob"] },
      { id:"reason", label:"Establish reason", screen:"case_overview", hint:"Listen for the income change. Note type and date.", fields:["status","last"] },
      { id:"income", label:"Review income", screen:"income_details", hint:"Check current gross income and calculation basis.", fields:["income","source","calcBasis"] },
      { id:"update", label:"Process change", screen:"income_action", hint:"Enter new income, effective date, and evidence type.", fields:["reason","newIncome","effDate","evidence"] },
      { id:"calc", label:"Explain calculation", screen:"income_action", hint:"Show and explain the new weekly maintenance amount.", fields:["newCalc"] },
      { id:"close", label:"Wrap up", screen:"case_overview", hint:"Summarise actions taken and next steps.", fields:["ref","status"] },
    ],
  },
  { id:"complaint", title:"Complaint Handling", desc:"Receiving parent unhappy with delays", icon:"⚠️",
    caller:{ name:"Maria Santos", tone:"angry", voiceKey:"female_british", background:"Receiving parent, no maintenance for 6 weeks. 1 child, struggling financially. Called twice before. Wants resolution." },
    caseData:{ ref:"CMS-2024-0612334", payingParent:"James Wilson", receivingParent:"Maria Santos", children:["Lucia (6)"], currentIncome:"£28,500", currentMaint:"£43.85/week", status:"Active — Collect & Pay", lastAction:"Payment missed — 08/04/2026", niNumber:"CD 56 78 90 D", dob:"22/07/1991", phone:"07834 567890", address:"8 Maple Court, Bradford BD1 2HJ", calcBasis:"Gross income", sharedCare:"0", otherChildren:"None", collectionMethod:"Collect & Pay", payFreq:"Weekly", arrears:"£263.10" },
    steps:[
      { id:"greet", label:"Verify & de-escalate", screen:"case_overview", hint:"Verify identity. Acknowledge frustration empathetically.", fields:["ref","rp","ni"] },
      { id:"review", label:"Review payments", screen:"payment_history", hint:"Check payment schedule and missed payments.", fields:["missed","arrears"] },
      { id:"explain", label:"Explain actions", screen:"payment_history", hint:"Explain enforcement options and timelines.", fields:["enforcement"] },
      { id:"complaint_log", label:"Log complaint", screen:"notes_screen", hint:"Open Notes. Log the formal complaint.", fields:["noteType","noteText"] },
      { id:"close", label:"Resolution", screen:"case_overview", hint:"Confirm actions and complaint reference.", fields:["ref","status"] },
    ],
  },
  { id:"new_app", title:"New Application", desc:"Parent setting up new case", icon:"📋",
    caller:{ name:"Priya Sharma", tone:"nervous", voiceKey:"female_young", background:"Recently separated, 1 child (age 3). First time contacting CMS. Needs gentle guidance." },
    caseData:{ ref:"NEW — Pending", payingParent:"TBC", receivingParent:"Priya Sharma", children:["Arun (3)"], currentIncome:"TBC", currentMaint:"N/A", status:"New application", lastAction:"N/A", niNumber:"EF 78 90 12 E", dob:"05/11/1994", phone:"07756 789012", address:"22 Birch Street, Leeds LS9 7TH", calcBasis:"TBC", sharedCare:"TBC", otherChildren:"TBC", collectionMethod:"TBC", payFreq:"TBC" },
    steps:[
      { id:"greet", label:"Welcome", screen:"case_overview", hint:"Welcome warmly. Explain you'll guide them.", fields:["rp","children"] },
      { id:"eligibility", label:"Eligibility", screen:"case_overview", hint:"Confirm parent with care, child's age.", fields:["rp","children","status"] },
      { id:"details", label:"Collect details", screen:"income_details", hint:"Gather applicant and paying parent info.", fields:["income","source"] },
      { id:"explain_process", label:"Explain process", screen:"notes_screen", hint:"Explain fee, HMRC tracing, timelines.", fields:["noteText"] },
      { id:"close", label:"Confirm", screen:"case_overview", hint:"Summarise and confirm contact preferences.", fields:["ref","status","phone"] },
    ],
  },
];

// ═══════════════════════════════════════════════════
// Context Analyzer — keyword + AI navigation
// ═══════════════════════════════════════════════════
const KEYWORD_RULES = [
  { keywords:["name","date of birth","ni number","national insurance","verify","security","who am i","case reference","my reference"], screen:"case_overview", fields:["ref","pp","rp","ni","dob"], guidance:"Verify the caller's identity — check name, DOB, and NI number." },
  { keywords:["income","salary","wages","earnings","job","employment","gross","net pay","lost my job","redundant","universal credit","benefits"], screen:"income_details", fields:["income","source","calcBasis"], guidance:"Review the current income details and calculation basis." },
  { keywords:["change","update","new income","recalculate","effective date","evidence","p45","employer letter"], screen:"income_action", fields:["reason","newIncome","effDate","evidence"], guidance:"Process the income change — enter new figures and evidence." },
  { keywords:["payment","missed","arrears","owe","haven't received","not been paid","collect and pay","enforcement","deduction","liability order"], screen:"payment_history", fields:["missed","arrears","enforcement"], guidance:"Review the payment history and identify missed payments." },
  { keywords:["complaint","formal","escalate","manager","unhappy","disgusted","unacceptable","log","record","note"], screen:"notes_screen", fields:["noteType","noteText"], guidance:"Log the complaint or case note with full details." },
  { keywords:["apply","application","new case","set up","start","first time","how does it work","eligibility","fee"], screen:"case_overview", fields:["rp","children","status"], guidance:"Guide the caller through the application process." },
  { keywords:["calculation","how much","weekly","amount","maintenance amount","new amount"], screen:"income_action", fields:["newCalc"], guidance:"Explain the maintenance calculation to the caller." },
  { keywords:["thank","that's all","anything else","next steps","follow up","goodbye","bye"], screen:"case_overview", fields:["ref","status"], guidance:"Wrap up — summarise actions and confirm next steps." },
];

function analyzeContext(recentText) {
  const lower = recentText.toLowerCase();
  let bestMatch = null, bestScore = 0;
  for (const rule of KEYWORD_RULES) {
    const score = rule.keywords.filter(k => lower.includes(k)).length;
    if (score > bestScore) { bestScore = score; bestMatch = rule; }
  }
  return bestMatch;
}

// ═══════════════════════════════════════════════════
// Nova Sonic Voice Hook (unchanged from v3)
// ═══════════════════════════════════════════════════
function useNovaSonic() {
  const [connected, setConnected] = useState(false);
  const [muted, setMuted] = useState(true);
  const [speaking, setSpeaking] = useState(false);
  const [supported, setSupported] = useState(false);
  const [ready, setReady] = useState(false);
  const wsRef = useRef(null); const streamRef = useRef(null);
  const audioCtxCaptureRef = useRef(null); const audioCtxPlayRef = useRef(null);
  const workletNodeRef = useRef(null); const nextStartTimeRef = useRef(0);
  const onTranscriptRef = useRef(null); const onTurnEndRef = useRef(null);
  
  const micRecorderRef = useRef(null);
  const micChunksRef = useRef([]);
  const aiPcmChunksRef = useRef([]);
  const recordingIdRef = useRef(null);

  useEffect(() => {
    setSupported(!!navigator.mediaDevices?.getUserMedia);
    fetch('/api/health').then(r=>r.json()).then(d=>{ setReady(d.engine==='nova-sonic'&&d.credentialSource!=='not configured'); }).catch(()=>{});
    return ()=>disconnect();
  }, []);

  const createWorkletProcessor = useCallback(() => {
    const code = `class P extends AudioWorkletProcessor{constructor(){super();this.buf=[]}process(i){const d=i[0]?.[0];if(!d)return true;const r=sampleRate/16000;for(let j=0;j<d.length;j+=r){const k=Math.floor(j);if(k<d.length)this.buf.push(Math.max(-1,Math.min(1,d[k]))*32767)}while(this.buf.length>=1024){const c=this.buf.splice(0,1024);const p=new Int16Array(c);this.port.postMessage({pcm:p.buffer},[p.buffer])}return true}}registerProcessor('p',P);`;
    return URL.createObjectURL(new Blob([code],{type:'application/javascript'}));
  }, []);

  const connect = useCallback(async (systemPrompt, voiceKey) => {
    if (connected) return;
    const stream = await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
    streamRef.current = stream;
    audioCtxCaptureRef.current = new AudioContext();
    const source = audioCtxCaptureRef.current.createMediaStreamSource(stream);
    const wUrl = createWorkletProcessor();
    await audioCtxCaptureRef.current.audioWorklet.addModule(wUrl);
    URL.revokeObjectURL(wUrl);
    const wn = new AudioWorkletNode(audioCtxCaptureRef.current,'p');
    source.connect(wn); workletNodeRef.current = wn;
    audioCtxPlayRef.current = new AudioContext({sampleRate:24000});
    nextStartTimeRef.current = 0;
    const proto = location.protocol==='https:'?'wss:':'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws/voice`);
    wsRef.current = ws;
    ws.onopen = ()=>{ ws.send(JSON.stringify({type:'start_session',systemPrompt,voiceKey})); };
    ws.onmessage = (evt)=>{
      const msg = JSON.parse(evt.data);
      if(msg.type==='session_started'){ setConnected(true); setMuted(false);
  // Start recording mic
  recordingIdRef.current = Date.now().toString();
  aiPcmChunksRef.current = [];
  micChunksRef.current = [];
  try {
    const micRecorder = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm' });
    micRecorder.ondataavailable = e => { if (e.data.size > 0) micChunksRef.current.push(e.data); };
    micRecorder.start(1000);
    micRecorderRef.current = micRecorder;
  } catch(e) { console.warn('[Recording] Mic recorder failed:', e); }
  wn.port.onmessage = e=>{ if(ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify({type:'audio_chunk',audio:ab2b64(e.data.pcm)})); };
}
      if(msg.type==='audio'){ 
  playChunk(msg.audio); setSpeaking(true);
  // Buffer AI audio for recording
  try {
    const raw = atob(msg.audio);
    const bytes = new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++) bytes[i]=raw.charCodeAt(i);
    aiPcmChunksRef.current.push(bytes);
  } catch {}
}
      if(msg.type==='transcript' && onTranscriptRef.current) onTranscriptRef.current(msg.role,msg.text);
      if(msg.type==='turn_end'){ if(msg.role==='ASSISTANT') setTimeout(()=>setSpeaking(false),500); if(onTurnEndRef.current) onTurnEndRef.current(msg.role); }
    };
    ws.onerror = e=>console.error('[WS]',e);
    ws.onclose = ()=>{ setConnected(false); setMuted(true); };
  }, [connected, createWorkletProcessor]);

  const playChunk = useCallback((b64)=>{
    const ctx=audioCtxPlayRef.current; if(!ctx) return;
    const raw=atob(b64), bytes=new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++) bytes[i]=raw.charCodeAt(i);
    const i16=new Int16Array(bytes.buffer), f32=new Float32Array(i16.length);
    for(let i=0;i<i16.length;i++) f32[i]=i16[i]/32768;
    const buf=ctx.createBuffer(1,f32.length,24000); buf.getChannelData(0).set(f32);
    const src=ctx.createBufferSource(); src.buffer=buf; src.connect(ctx.destination);
    const now=ctx.currentTime, st=Math.max(now,nextStartTimeRef.current);
    src.start(st); nextStartTimeRef.current=st+buf.duration;
  },[]);

const disconnect = useCallback(async()=>{
    // Stop mic recording
    let micBlob = null;
    if (micRecorderRef.current && micRecorderRef.current.state !== 'inactive') {
      await new Promise(resolve => {
        micRecorderRef.current.onstop = resolve;
        micRecorderRef.current.stop();
      });
      micBlob = new Blob(micChunksRef.current, { type: 'audio/webm' });
      micRecorderRef.current = null;
    }
    // Combine AI PCM chunks
    let aiBlob = null;
    if (aiPcmChunksRef.current.length > 0) {
      const totalLen = aiPcmChunksRef.current.reduce((a, b) => a + b.length, 0);
      const combined = new Uint8Array(totalLen);
      let offset = 0;
      for (const chunk of aiPcmChunksRef.current) {
        combined.set(chunk, offset);
        offset += chunk.length;
      }
      aiBlob = combined;
    }
    // Close connections
    if(wsRef.current?.readyState===WebSocket.OPEN){ wsRef.current.send(JSON.stringify({type:'end_session'})); wsRef.current.close(); }
    workletNodeRef.current?.disconnect(); streamRef.current?.getTracks().forEach(t=>t.stop());
    audioCtxCaptureRef.current?.close().catch(()=>{}); audioCtxPlayRef.current?.close().catch(()=>{});
    workletNodeRef.current=streamRef.current=audioCtxCaptureRef.current=audioCtxPlayRef.current=null;
    setConnected(false); setMuted(true); setSpeaking(false);
    // Return recording data
    return { id: recordingIdRef.current, micBlob, aiBlob };
  },[]);

  const toggleMute = useCallback(()=>{ const t=streamRef.current?.getAudioTracks()[0]; if(t){ t.enabled=!t.enabled; setMuted(!t.enabled); } },[]);

  return { connected, muted, speaking, supported, ready, connect, disconnect, toggleMute, onTranscriptRef, onTurnEndRef, recordingIdRef };
}
function ab2b64(buf){ const b=new Uint8Array(buf); let s=''; for(let i=0;i<b.length;i++) s+=String.fromCharCode(b[i]); return btoa(s); }

function blobToBase64(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result.split(',')[1]);
    reader.readAsDataURL(blob);
  });
}

// ═══════════════════════════════════════════════════
// Realistic Siebel Mock UI
// ═══════════════════════════════════════════════════
const SIEBEL_TABS = [
  { id:"case_overview", label:"Case", icon:"ti-folder" },
  { id:"income_details", label:"Income", icon:"ti-chart-bar" },
  { id:"income_action", label:"COI Action", icon:"ti-edit" },
  { id:"payment_history", label:"Payments", icon:"ti-cash" },
  { id:"notes_screen", label:"Notes", icon:"ti-file" },
];

// ═══════════════════════════════════════════════════
// Guidance banner
// ═══════════════════════════════════════════════════
function GuidanceBanner({ guidance, autoNavigated }) {
  if (!guidance) return null;
  return (
    <div style={{ padding:"8px 14px", background: autoNavigated ? "rgba(42,157,92,0.08)" : "rgba(77,163,255,0.06)", borderBottom:"1px solid rgba(77,163,255,0.1)", display:"flex", alignItems:"center", gap:8, animation:"slideDown 0.3s ease" }}>
      {autoNavigated && <i className="ti ti-robot" style={{ fontSize:14, color:"#2a9d5c" }} aria-hidden="true" />}
      <i className="ti ti-arrow-right" style={{ fontSize:12, color:"#4da3ff" }} aria-hidden="true" />
      <span style={{ fontSize:12, color: autoNavigated ? "#2a9d5c" : "#4da3ff", flex:1 }}>{guidance}</span>
      {autoNavigated && <span style={{ fontSize:10, color:"#5e6d7a", background:"rgba(42,157,92,0.1)", padding:"2px 8px", borderRadius:10 }}>Auto-navigated</span>}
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
  const [editingScenario, setEditingScenario] = useState(null);
  const emptyScenario = { title:"", desc:"", icon:"📞", caller:{ name:"", tone:"neutral", voiceKey:"male_british", background:"" }, caseData:{ ref:"CMS-NEW", payingParent:"", receivingParent:"", children:[], currentIncome:"", currentMaint:"", status:"Active", lastAction:"", niNumber:"", dob:"", phone:"", address:"", calcBasis:"Gross income", sharedCare:"0", otherChildren:"None", collectionMethod:"Direct Pay", payFreq:"Weekly" }, steps:[{ id:"step1", label:"", screen:"case_overview", hint:"", fields:[] }] };
  const [form, setForm] = useState(emptyScenario);
  const chatEndRef = useRef(null);
  const classifyTimerRef = useRef(null);
  const lastNavTimeRef = useRef(0);
  const callTimerRef = useRef(null);

  const voice = useNovaSonic();

  // Load custom scenarios
  useEffect(()=>{
    fetch('/api/scenarios').then(r=>r.json()).then(d=>setCustomScenarios(d.scenarios||[])).catch(()=>{});
  },[]);

  useEffect(()=>{
    fetch('/api/metrics').then(r=>r.json()).then(d=>setCallHistory(d.metrics||[])).catch(()=>{});
  },[]);

  const allScenarios = [...SCENARIOS, ...customScenarios];

  const saveCustomScenario = async (sc)=>{
    sc.id = sc.id || 'custom-'+Date.now();
    sc.custom = true;
    const res = await fetch('/api/scenarios',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(sc)});
    if(res.ok){ const updated = await fetch('/api/scenarios').then(r=>r.json()); setCustomScenarios(updated.scenarios||[]); }
    setPhase("select"); setEditingScenario(null);
  };

  const deleteCustomScenario = async (id)=>{
    await fetch(`/api/scenarios/${id}`,{method:'DELETE'});
    setCustomScenarios(prev=>prev.filter(s=>s.id!==id));
  };

  useEffect(()=>{ chatEndRef.current?.scrollIntoView({behavior:"smooth"}); },[transcripts]);

  // Wire up transcript callbacks + context analysis
  useEffect(()=>{
    voice.onTranscriptRef.current = (role, text) => {
      if (role==='USER') setCurrentUserText(p=>p+text);
      else setCurrentAssistantText(p=>p+text);
      // Accumulate recent text for context analysis
      setRecentText(p=>(p+" "+text).slice(-500));
    };
    voice.onTurnEndRef.current = (role) => {
      if (role==='USER') {
        setCurrentUserText(p=>{ if(p.trim()) setTranscripts(t=>[...t,{role:'caseworker',text:p.trim()}]); return ""; });
      } else if (role==='ASSISTANT') {
        setCurrentAssistantText(p=>{ if(p.trim()) setTranscripts(t=>[...t,{role:'caller',text:p.trim()}]); return ""; });
      }
    };
  },[]);

  // ── Keyword-based navigation (debounced, no rapid flipping) ──
  useEffect(()=>{
    if (phase!=="training" || !recentText) return;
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
  useEffect(()=>{
    if (phase!=="training" || !scenario || transcripts.length < 2) return;
    if (classifyTimerRef.current) clearTimeout(classifyTimerRef.current);
    classifyTimerRef.current = setTimeout(async ()=>{
      try {
        const recent = transcripts.slice(-4).map(t=>`${t.role}: ${t.text}`).join('\n');
        const res = await fetch('/api/classify',{
          method:'POST', headers:{'Content-Type':'application/json'},
          body: JSON.stringify({ transcript:recent, steps:scenario.steps, currentStep }),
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
      } catch {}
    }, 3000);
    return ()=>clearTimeout(classifyTimerRef.current);
  }, [transcripts.length, phase]);

  const startScenario = (s)=>{ setScenario(s); setPhase("briefing"); setCurrentStep(0); setTranscripts([]); setCurrentScreen(s.steps[0].screen); setHighlightFields(s.steps[0].fields||[]); setGuidance(s.steps[0].hint); };

  const buildSystemPrompt = (sc) => `You are roleplaying as ${sc.caller.name}, calling the UK Child Maintenance Service.
CALLER: ${sc.caller.name}, tone: ${sc.caller.tone}. ${sc.caller.background}
CASE: ${JSON.stringify(sc.caseData)}
RULES:
1. Stay in character as ${sc.caller.name}. Short sentences (1-3).
2. Tone: ${sc.caller.tone}. Reflect this naturally.
3. Start by introducing yourself and why you're calling.
4. PACING: Speak at a natural, measured pace. Pause briefly before responding — as a real caller would need a moment to process what they've heard. Do not rush.
5. Wait for the caseworker to finish speaking before you respond. Do not interrupt or overlap.
6. Give the caseworker time to navigate their system. If they say "let me check" or "one moment", wait patiently.
7. Never prefix your speech with your name. No brackets or metadata in your speech.
8. BREATHING: Include natural pauses in your speech. Pause briefly between sentences as a real person would. Take a breath before starting a new thought. Do not speak in one continuous stream.`;

  const beginTraining = async ()=>{
    setPhase("training"); setStepScores([]); setTranscripts([]); setCurrentUserText(""); setCurrentAssistantText(""); setRecentText(""); setCallDuration(0); setSuggestedNav(null); setShowTranscript(false);
    const s = scenario;
    setCurrentScreen(s.steps[0].screen); setHighlightFields(s.steps[0].fields||[]); setGuidance(s.steps[0].hint);
    callTimerRef.current = setInterval(()=>setCallDuration(d=>d+1), 1000);
    await voice.connect(buildSystemPrompt(s), s.caller.voiceKey);
  };
  const endTraining = async ()=>{
    clearInterval(callTimerRef.current);
    const recordingData = await voice.disconnect();
    setPhase("review");
    setReviewLoading(true);
    setStepScores([]);
    setQualityMetrics({});
    setOverallFeedback("");
    
    // Save recording in background
    const recordingId = recordingData?.id;
    if (recordingData?.micBlob || recordingData?.aiBlob) {
      try {
        const micBase64 = recordingData.micBlob ? await blobToBase64(recordingData.micBlob) : null;
        const aiBase64 = recordingData.aiBlob ? ab2b64(recordingData.aiBlob.buffer) : null;
        await fetch('/api/recordings', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            callId: recordingId, micAudio: micBase64, aiAudio: aiBase64,
            scenarioTitle: scenario.title, callerName: scenario.caller.name, duration: callDuration,
          }),
        });
      } catch(e) { console.error('Recording save failed:', e); }
    }

    // Evaluate
    try {
      const fullTranscript = transcripts.map(t=>`${t.role==='caseworker'?'Caseworker':scenario.caller.name}: ${t.text}`).join('\n');
      const res = await fetch('/api/evaluate', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ transcript: fullTranscript, steps: scenario.steps, callerName: scenario.caller.name, scenarioTitle: scenario.title, callDuration }),
      });
      if (res.ok) {
        const data = await res.json();
        setStepScores(data.scores || []);
        setQualityMetrics(data.quality || {});
        setOverallFeedback(data.overallFeedback || "");
        await fetch('/api/metrics', {
          method:'POST', headers:{'Content-Type':'application/json'},
          body: JSON.stringify({
            scenarioId: scenario.id, scenarioTitle: scenario.title,
            callerName: scenario.caller.name, callDuration, recordingId,
            stepScores: data.scores || [], quality: data.quality || {},
            overallFeedback: data.overallFeedback || "",
            transcriptLength: transcripts.length,
          }),
        });
      }
    } catch(e) { console.error('Evaluation failed:', e); }
    setReviewLoading(false);
    fetch('/api/metrics').then(r=>r.json()).then(d=>setCallHistory(d.metrics||[])).catch(()=>{});
  };

  const acceptSuggestedNav = ()=>{
    if (!suggestedNav) return;
    setCurrentScreen(suggestedNav.screen);
    setHighlightFields(suggestedNav.fields || []);
    if (suggestedNav.guidance) setGuidance(suggestedNav.guidance);
    setAutoNavigated(true); setTimeout(()=>setAutoNavigated(false), 2000);
    lastNavTimeRef.current = Date.now();
    setSuggestedNav(null);
  };
  const dismissSuggestedNav = ()=> setSuggestedNav(null);

  const formatTime = (s)=> `${Math.floor(s/60).toString().padStart(2,'0')}:${(s%60).toString().padStart(2,'0')}`;

  const navigateScreen = (screenId)=>{ setCurrentScreen(screenId); setAutoNavigated(false);
    const step = scenario?.steps.find(s=>s.screen===screenId);
    if(step){ setHighlightFields(step.fields||[]); setGuidance(step.hint); }
  };

  // ── Select ──
  if (phase==="select") return (
    <div style={rootStyle}><style>{cssVars}</style>
      <div style={{ maxWidth:720, margin:"0 auto", padding:"40px 20px" }}>
        <div style={{ marginBottom:40 }}>
          <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:6 }}>
            <div style={{ width:8, height:8, borderRadius:"50%", background:"#4da3ff", boxShadow:"0 0 12px #4da3ff" }} />
            <span style={{ fontSize:11, letterSpacing:2, textTransform:"uppercase", color:"#4da3ff" }}>CMS AI Factory</span>
          </div>
          <h1 style={{ fontSize:28, fontWeight:700, color:"#e8ecf0", margin:0 }}>Voice training simulator</h1>
          <p style={{ fontSize:14, color:"#5e6d7a", marginTop:8, lineHeight:1.6 }}>Real-time voice training with AI-driven Siebel navigation. The system watches the conversation and guides you to the right screens automatically.</p>
          <div style={{ marginTop:12, display:"flex", gap:8, flexWrap:"wrap" }}>
            <Badge ok={voice.ready} label={voice.ready?"AI Ready":"Not configured"} />
            <Badge ok={voice.supported} label={voice.supported?"Mic available":"Needs HTTPS"} />
          </div>
        </div>
        <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
          {allScenarios.map(s=>(
            <button key={s.id} onClick={()=>startScenario(s)} style={cardBtn}>
              <div style={{ display:"flex", alignItems:"flex-start", gap:16 }}>
                <span style={{ fontSize:28 }}>{s.icon}</span>
                <div style={{ flex:1, textAlign:"left" }}>
                  <div style={{ fontSize:15, fontWeight:600, color:"#e8ecf0", marginBottom:3 }}>{s.title}</div>
                  <div style={{ fontSize:12, color:"#5e6d7a", lineHeight:1.5 }}>{s.desc}</div>
                  <div style={{ marginTop:8, display:"flex", gap:6, flexWrap:"wrap" }}>
                    <span style={tag}>{s.caller.name}</span>
                    <span style={{ ...tag, ...toneColor(s.caller.tone) }}>{s.caller.tone}</span>
                    <span style={tag}>{s.steps.length} steps</span>
                  </div>
                </div>
                <span style={{ color:"#4da3ff", fontSize:18 }}>→</span>
              </div>
              {s.custom && (
                <div style={{ display:"flex", gap:6, marginTop:8, paddingTop:8, borderTop:"1px solid rgba(255,255,255,0.05)" }} onClick={e=>e.stopPropagation()}>
                  <button onClick={(e)=>{e.stopPropagation(); setEditingScenario({...s}); setForm(JSON.parse(JSON.stringify(s))); setPhase("create");}} style={{ fontSize:11, color:"#4da3ff", background:"none", border:"none", cursor:"pointer", padding:0, fontFamily:"inherit" }}>Edit</button>
                  <button onClick={(e)=>{e.stopPropagation(); if(confirm("Delete this scenario?")) deleteCustomScenario(s.id);}} style={{ fontSize:11, color:"#dc6060", background:"none", border:"none", cursor:"pointer", padding:0, fontFamily:"inherit" }}>Delete</button>
                </div>
              )}
            </button>
          ))}
          {/* Create new scenario button */}
          <button onClick={()=>{setEditingScenario(null); setForm({...emptyScenario, steps:[{id:"step1",label:"",screen:"case_overview",hint:"",fields:[]}]}); setPhase("create");}} style={{ ...cardBtn, borderStyle:"dashed", display:"flex", alignItems:"center", justifyContent:"center", gap:10, padding:20 }}>
            <span style={{ fontSize:24, color:"#4da3ff" }}>+</span>
            <span style={{ fontSize:14, fontWeight:600, color:"#4da3ff" }}>Create new scenario</span>
          </button>
        </div>
      </div>
    </div>
  );

  // ── Briefing ──
  // ── Create/Edit Scenario ──
  if (phase==="create") {
    // form state is at component level
    const updateForm = (path, val)=>{
      setForm(prev=>{
        const next = JSON.parse(JSON.stringify(prev));
        const parts = path.split(".");
        let obj = next;
        for(let i=0;i<parts.length-1;i++) obj = obj[parts[i]];
        obj[parts[parts.length-1]] = val;
        return next;
      });
    };
    const addStep = ()=> updateForm("steps", [...form.steps, { id:"step"+(form.steps.length+1), label:"", screen:"case_overview", hint:"", fields:[] }]);
    const removeStep = (i)=> updateForm("steps", form.steps.filter((_,j)=>j!==i));

    return (
      <div style={rootStyle}><style>{cssVars}</style>
        <div style={{ maxWidth:700, margin:"0 auto", padding:"32px 20px" }}>
          <button onClick={()=>setPhase("select")} style={backBtn}>← Back to scenarios</button>
          <h2 style={{ fontSize:22, fontWeight:700, color:"#e8ecf0", marginBottom:20 }}>{editingScenario ? "Edit scenario" : "Create new scenario"}</h2>

          {/* Basic info */}
          <div style={section}>
            <div style={secTitle}>Scenario details</div>
            <div style={{ display:"flex", flexDirection:"column", gap:10 }}>
              <div style={{ display:"flex", gap:10 }}>
                <div style={{ flex:"0 0 70px" }}>
                  <label style={formLabel}>Icon</label>
                  <input value={form.icon} onChange={e=>updateForm("icon",e.target.value)} style={formInput} placeholder="📞" />
                </div>
                <div style={{ flex:1 }}>
                  <label style={formLabel}>Title</label>
                  <input value={form.title} onChange={e=>updateForm("title",e.target.value)} style={formInput} placeholder="e.g. Shared Care Dispute" />
                </div>
              </div>
              <div>
                <label style={formLabel}>Description</label>
                <input value={form.desc} onChange={e=>updateForm("desc",e.target.value)} style={formInput} placeholder="Short description of the scenario" />
              </div>
            </div>
          </div>

          {/* Caller profile */}
          <div style={section}>
            <div style={secTitle}>Caller profile</div>
            <div style={{ display:"flex", flexDirection:"column", gap:10 }}>
              <div style={{ display:"flex", gap:10 }}>
                <div style={{ flex:1 }}><label style={formLabel}>Name</label><input value={form.caller.name} onChange={e=>updateForm("caller.name",e.target.value)} style={formInput} placeholder="e.g. John Smith" /></div>
                <div style={{ flex:"0 0 120px" }}>
                  <label style={formLabel}>Tone</label>
                  <select value={form.caller.tone} onChange={e=>updateForm("caller.tone",e.target.value)} style={formInput}>
                    {["neutral","frustrated","angry","nervous","confused","upset","calm","demanding"].map(t=><option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
                <div style={{ flex:"0 0 140px" }}>
                  <label style={formLabel}>Voice</label>
                  <select value={form.caller.voiceKey} onChange={e=>updateForm("caller.voiceKey",e.target.value)} style={formInput}>
                    <option value="male_british">Male (British)</option>
                    <option value="female_british">Female (British)</option>
                    <option value="female_young">Female (Young)</option>
                  </select>
                </div>
              </div>
              <div>
                <label style={formLabel}>Background (AI uses this to stay in character)</label>
                <textarea value={form.caller.background} onChange={e=>updateForm("caller.background",e.target.value)} style={{ ...formInput, minHeight:80, resize:"vertical" }} placeholder="Describe the caller's situation, motivation, and personality..." />
              </div>
            </div>
          </div>

          {/* Case data */}
          <div style={section}>
            <div style={secTitle}>Case data</div>
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:8 }}>
              {[["ref","Case reference"],["payingParent","Paying parent"],["receivingParent","Receiving parent"],["currentIncome","Current income"],["currentMaint","Current maintenance"],["status","Status"],["niNumber","NI number"],["dob","Date of birth"],["phone","Phone"],["address","Address"]].map(([key,label])=>(
                <div key={key}>
                  <label style={formLabel}>{label}</label>
                  <input value={form.caseData[key]||""} onChange={e=>updateForm("caseData."+key,e.target.value)} style={formInput} placeholder={label} />
                </div>
              ))}
              <div style={{ gridColumn:"span 2" }}>
                <label style={formLabel}>Children (comma separated)</label>
                <input value={(form.caseData.children||[]).join(", ")} onChange={e=>updateForm("caseData.children",e.target.value.split(",").map(c=>c.trim()).filter(Boolean))} style={formInput} placeholder="e.g. Emily (8), Jack (5)" />
              </div>
            </div>
          </div>

          {/* Steps */}
          <div style={section}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:8 }}>
              <div style={secTitle}>Procedure steps</div>
              <button onClick={addStep} style={{ fontSize:12, color:"#4da3ff", background:"none", border:"1px solid rgba(77,163,255,0.3)", borderRadius:6, padding:"4px 12px", cursor:"pointer", fontFamily:"inherit" }}>+ Add step</button>
            </div>
            {form.steps.map((step,i)=>(
              <div key={i} style={{ padding:12, background:"rgba(255,255,255,0.02)", borderRadius:8, marginBottom:8, border:"1px solid rgba(255,255,255,0.05)" }}>
                <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:8 }}>
                  <div style={{ width:22, height:22, borderRadius:"50%", background:"rgba(77,163,255,0.1)", color:"#4da3ff", display:"flex", alignItems:"center", justifyContent:"center", fontSize:11, fontWeight:700 }}>{i+1}</div>
                  <input value={step.label} onChange={e=>{const s=[...form.steps];s[i]={...s[i],label:e.target.value,id:"step"+(i+1)};updateForm("steps",s);}} style={{ ...formInput, flex:1, marginBottom:0 }} placeholder="Step label (e.g. Verify identity)" />
                  <select value={step.screen} onChange={e=>{const s=[...form.steps];s[i]={...s[i],screen:e.target.value};updateForm("steps",s);}} style={{ ...formInput, width:140, marginBottom:0 }}>
                    <option value="case_overview">Case Overview</option>
                    <option value="income_details">Income Details</option>
                    <option value="income_action">COI Action</option>
                    <option value="payment_history">Payments</option>
                    <option value="notes_screen">Notes</option>
                  </select>
                  {form.steps.length>1 && <button onClick={()=>removeStep(i)} style={{ color:"#dc6060", background:"none", border:"none", cursor:"pointer", fontSize:14, padding:4 }}>×</button>}
                </div>
                <textarea value={step.hint} onChange={e=>{const s=[...form.steps];s[i]={...s[i],hint:e.target.value};updateForm("steps",s);}} style={{ ...formInput, minHeight:50, resize:"vertical", fontSize:12 }} placeholder="Hint / guidance for the caseworker during this step" />
              </div>
            ))}
          </div>

          {/* Save */}
          <div style={{ display:"flex", gap:10 }}>
            <button onClick={()=>saveCustomScenario(form)} disabled={!form.title||!form.caller.name||!form.steps[0]?.label} style={{ ...primaryBtn, flex:1, opacity:(!form.title||!form.caller.name||!form.steps[0]?.label)?0.4:1 }}>
              {editingScenario ? "Save changes" : "Create scenario"}
            </button>
            <button onClick={()=>setPhase("select")} style={{ flex:"0 0 120px", padding:"14px 0", background:"rgba(255,255,255,0.04)", border:"1px solid rgba(255,255,255,0.08)", borderRadius:10, color:"#9ba8b5", fontSize:14, cursor:"pointer", fontFamily:"inherit" }}>Cancel</button>
          </div>
        </div>
      </div>
    );
  }

    if (phase==="briefing") return (
    <div style={rootStyle}><style>{cssVars}</style>
      <div style={{ maxWidth:640, margin:"0 auto", padding:"32px 20px" }}>
        <button onClick={()=>setPhase("select")} style={backBtn}>← Back</button>
        <div style={{ display:"flex", gap:12, marginBottom:20 }}><span style={{ fontSize:32 }}>{scenario.icon}</span><div><h2 style={{ fontSize:22, fontWeight:700, color:"#e8ecf0", margin:0 }}>{scenario.title}</h2><span style={{ fontSize:12, color:"#5e6d7a" }}>Briefing</span></div></div>
        <div style={section}><div style={secTitle}>Caller</div><div style={{ fontSize:13, color:"#9ba8b5", lineHeight:1.7 }}><strong style={{ color:"#e8ecf0" }}>{scenario.caller.name}</strong> — {scenario.caller.background}</div></div>
        <div style={section}><div style={secTitle}>Steps</div>{scenario.steps.map((s,i)=>(<div key={i} style={{ display:"flex", gap:10, marginBottom:6 }}><div style={{ width:22, height:22, borderRadius:"50%", background:"rgba(77,163,255,0.1)", color:"#4da3ff", display:"flex", alignItems:"center", justifyContent:"center", fontSize:11, fontWeight:700, flexShrink:0 }}>{i+1}</div><div><div style={{ fontSize:13, fontWeight:600, color:"#e8ecf0" }}>{s.label}</div><div style={{ fontSize:11, color:"#5e6d7a", marginTop:2 }}>{s.hint}</div></div></div>))}</div>
        <div style={{ ...section, background:"rgba(42,157,92,0.04)", borderColor:"rgba(42,157,92,0.15)" }}><div style={{ ...secTitle, color:"#2a9d5c" }}>AI navigation</div><div style={{ fontSize:12, color:"#9ba8b5", lineHeight:1.7 }}>The system watches the conversation in real-time and automatically navigates to the correct Siebel screen. Fields relevant to the current topic are highlighted with tooltips showing what to check. You can also click tabs manually.</div></div>
        <button onClick={beginTraining} style={primaryBtn}><span style={{ width:10, height:10, borderRadius:"50%", background:"#2a9d5c", marginRight:8, boxShadow:"0 0 8px #2a9d5c", display:"inline-block" }} />Start training call</button>
      </div>
    </div>
  );

  // ── Review ──
  if (phase==="review") return (
    <div style={rootStyle}><style>{cssVars}</style>
      <div style={{ maxWidth:750, margin:"0 auto", padding:"32px 20px" }}>
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:4 }}>
          <h2 style={{ fontSize:22, fontWeight:700, color:"#e8ecf0", margin:0 }}>Training review</h2>
          <button onClick={()=>setShowHistory(!showHistory)} style={{ fontSize:12, color:"#4da3ff", background:"none", border:"1px solid rgba(77,163,255,0.3)", borderRadius:6, padding:"4px 12px", cursor:"pointer", fontFamily:"inherit" }}>
            {showHistory ? "← Back to review" : `History (${callHistory.length})`}
          </button>
        </div>
        <p style={{ fontSize:13, color:"#5e6d7a", marginBottom:16 }}>{scenario.title} — {scenario.caller.name} — {formatTime(callDuration)}</p>

        {/* ── History view ── */}
        {showHistory ? (
          <div>
            <div style={{ fontSize:11, textTransform:"uppercase", letterSpacing:1, color:"#4da3ff", marginBottom:12 }}>Call history</div>
            {callHistory.length === 0 && <div style={{ color:"#5e6d7a", fontStyle:"italic", padding:20, textAlign:"center" }}>No previous calls recorded</div>}
            {callHistory.slice().reverse().map((h,i)=>{
              const qa = h.quality || {};
              const qAvg = [qa.activeListen?.score, qa.toneEmpathy?.score, qa.clarity?.score, qa.flow?.score].filter(Boolean);
              const qualityAvg = qAvg.length ? (qAvg.reduce((a,b)=>a+b,0)/qAvg.length).toFixed(1) : "—";
              const stepAvg = h.stepScores?.length ? (h.stepScores.reduce((a,s)=>a+(s.score||0),0)/h.stepScores.length).toFixed(1) : "—";
              return (
                <div key={h.id||i} style={{ background:"#111921", border:"1px solid rgba(255,255,255,0.08)", borderRadius:10, padding:14, marginBottom:8 }}>
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:6 }}>
                    <div>
                      <span style={{ fontSize:13, fontWeight:600, color:"#e8ecf0" }}>{h.scenarioTitle}</span>
                      <span style={{ fontSize:11, color:"#5e6d7a", marginLeft:8 }}>{h.callerName}</span>
                    </div>
                    <span style={{ fontSize:11, color:"#5e6d7a" }}>{new Date(h.timestamp).toLocaleDateString('en-GB')} {new Date(h.timestamp).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'})}</span>
                  </div>
                  <div style={{ display:"flex", gap:16, fontSize:12 }}>
                    <span style={{ color:"#9ba8b5" }}>Steps: <strong style={{ color: stepAvg >= 4 ? "#2a9d5c" : stepAvg >= 3 ? "#dca040" : "#dc3c3c" }}>{stepAvg}/5</strong></span>
                    <span style={{ color:"#9ba8b5" }}>Quality: <strong style={{ color: qualityAvg >= 4 ? "#2a9d5c" : qualityAvg >= 3 ? "#dca040" : "#dc3c3c" }}>{qualityAvg}/5</strong></span>
                    <span style={{ color:"#9ba8b5" }}>Duration: {h.callDuration ? formatTime(h.callDuration) : "—"}</span>
                    <span style={{ color:"#9ba8b5" }}>Turns: {h.transcriptLength || "—"}</span>
                  </div>
                  {h.overallFeedback && <div style={{ fontSize:12, color:"#9ba8b5", marginTop:6, lineHeight:1.5, borderTop:"1px solid rgba(255,255,255,0.05)", paddingTop:6 }}>{h.overallFeedback}</div>}
                </div>
              );
            })}
          </div>
        ) : (
          <>
            {/* ── Quality Metrics ── */}
            {Object.keys(qualityMetrics).length > 0 && (
              <>
                <div style={{ fontSize:11, textTransform:"uppercase", letterSpacing:1, color:"#4da3ff", marginBottom:8 }}>Call quality metrics</div>
                <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:8, marginBottom:16 }}>
                  {[
                    { key:"activeListen", label:"Active Listening", icon:"👂" },
                    { key:"toneEmpathy", label:"Tone & Empathy", icon:"💬" },
                    { key:"clarity", label:"Communication Clarity", icon:"🔊" },
                    { key:"flow", label:"Conversation Flow", icon:"🔄" },
                  ].map(({key, label, icon})=>{
                    const m = qualityMetrics[key];
                    if (!m) return null;
                    const sc = m.score || 0;
                    const col = sc >= 4 ? "#2a9d5c" : sc >= 3 ? "#dca040" : "#dc3c3c";
                    return (
                      <div key={key} style={{ background:"#111921", border:"1px solid rgba(255,255,255,0.08)", borderRadius:10, padding:14 }}>
                        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:6 }}>
                          <div style={{ display:"flex", alignItems:"center", gap:6 }}>
                            <span style={{ fontSize:16 }}>{icon}</span>
                            <span style={{ fontSize:12, fontWeight:600, color:"#e8ecf0" }}>{label}</span>
                          </div>
                          <span style={{ fontSize:18, fontWeight:700, color:col }}>{sc}/5</span>
                        </div>
                        <div style={{ width:"100%", height:4, borderRadius:2, background:"rgba(255,255,255,0.06)", marginBottom:6 }}>
                          <div style={{ width:`${sc*20}%`, height:4, borderRadius:2, background:col, transition:"width 0.5s" }} />
                        </div>
                        <div style={{ fontSize:11, color:"#9ba8b5", lineHeight:1.5 }}>{m.feedback}</div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {/* Overall feedback */}
            {overallFeedback && (
              <div style={{ background:"rgba(77,163,255,0.04)", border:"1px solid rgba(77,163,255,0.12)", borderRadius:10, padding:14, marginBottom:16 }}>
                <div style={{ fontSize:11, textTransform:"uppercase", letterSpacing:1, color:"#4da3ff", marginBottom:6 }}>Overall assessment</div>
                <div style={{ fontSize:13, color:"#e8ecf0", lineHeight:1.7 }}>{overallFeedback}</div>
              </div>
            )}

            {/* Overall score cards */}
            {stepScores.length > 0 && (
              <div style={{ display:"flex", gap:12, marginBottom:16 }}>
                <div style={{ padding:"16px 20px", background:"#111921", border:"1px solid rgba(255,255,255,0.08)", borderRadius:12, flex:1, textAlign:"center" }}>
                  <div style={{ fontSize:28, fontWeight:700, color: avgScore(stepScores) >= 4 ? "#2a9d5c" : avgScore(stepScores) >= 3 ? "#dca040" : "#dc3c3c" }}>{avgScore(stepScores).toFixed(1)}/5</div>
                  <div style={{ fontSize:12, color:"#5e6d7a", marginTop:4 }}>Steps score</div>
                </div>
                <div style={{ padding:"16px 20px", background:"#111921", border:"1px solid rgba(255,255,255,0.08)", borderRadius:12, flex:1, textAlign:"center" }}>
                  <div style={{ fontSize:28, fontWeight:700, color:"#e8ecf0" }}>{stepScores.filter(s=>s.status==="completed").length}/{scenario.steps.length}</div>
                  <div style={{ fontSize:12, color:"#5e6d7a", marginTop:4 }}>Completed</div>
                </div>
                {Object.keys(qualityMetrics).length > 0 && (
                  <div style={{ padding:"16px 20px", background:"#111921", border:"1px solid rgba(255,255,255,0.08)", borderRadius:12, flex:1, textAlign:"center" }}>
                    <div style={{ fontSize:28, fontWeight:700, color: qualityAvgScore(qualityMetrics) >= 4 ? "#2a9d5c" : qualityAvgScore(qualityMetrics) >= 3 ? "#dca040" : "#dc3c3c" }}>{qualityAvgScore(qualityMetrics).toFixed(1)}/5</div>
                    <div style={{ fontSize:12, color:"#5e6d7a", marginTop:4 }}>Quality score</div>
                  </div>
                )}
              </div>
            )}

            {/* Step-by-step review */}
            <div style={{ fontSize:11, textTransform:"uppercase", letterSpacing:1, color:"#4da3ff", marginBottom:8 }}>Step-by-step assessment</div>
            {reviewLoading && <div style={{ padding:20, textAlign:"center", color:"#5e6d7a" }}>Evaluating your performance...</div>}
            {stepScores.map((s,i)=>(
              <div key={i} style={{ background:"#111921", border:"1px solid rgba(255,255,255,0.08)", borderRadius:10, padding:14, marginBottom:8 }}>
                <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:6 }}>
                  <div style={{ width:28, height:28, borderRadius:"50%", background: s.status==="completed"?"rgba(42,157,92,0.15)":s.status==="partial"?"rgba(220,160,60,0.15)":"rgba(220,60,60,0.1)", color: s.status==="completed"?"#2a9d5c":s.status==="partial"?"#dca040":"#dc3c3c", display:"flex", alignItems:"center", justifyContent:"center", fontSize:12, fontWeight:700, flexShrink:0 }}>{s.status==="completed"?"\u2713":s.status==="partial"?"~":"\u2717"}</div>
                  <div style={{ flex:1 }}>
                    <div style={{ fontSize:13, fontWeight:600, color:"#e8ecf0" }}>Step {(s.step||i)+1}: {s.label || scenario.steps[s.step||i]?.label}</div>
                  </div>
                  <div style={{ display:"flex", gap:2 }}>
                    {[1,2,3,4,5].map(n=>(
                      <div key={n} style={{ width:8, height:8, borderRadius:"50%", background: n<=s.score ? (s.score>=4?"#2a9d5c":s.score>=3?"#dca040":"#dc3c3c") : "rgba(255,255,255,0.08)" }} />
                    ))}
                    <span style={{ fontSize:11, color:"#5e6d7a", marginLeft:4 }}>{s.score}/5</span>
                  </div>
                </div>
                <div style={{ fontSize:12, color:"#9ba8b5", lineHeight:1.6, marginLeft:38 }}>{s.feedback}</div>
              </div>
            ))}
            {!reviewLoading && stepScores.length===0 && scenario.steps.map((s,i)=>(
              <div key={i} style={{ background:"#111921", border:"1px solid rgba(255,255,255,0.08)", borderRadius:10, padding:14, marginBottom:8 }}>
                <div style={{ display:"flex", alignItems:"center", gap:10 }}>
                  <div style={{ width:28, height:28, borderRadius:"50%", background:"rgba(255,255,255,0.04)", color:"#5e6d7a", display:"flex", alignItems:"center", justifyContent:"center", fontSize:12, fontWeight:700 }}>{i+1}</div>
                  <div style={{ fontSize:13, fontWeight:600, color:"#e8ecf0" }}>{s.label}</div>
                  <span style={{ fontSize:11, color:"#5e6d7a", marginLeft:"auto", fontStyle:"italic" }}>Not assessed</span>
                </div>
              </div>
            ))}
            {/* Call Recording Replay */}
            {voice.recordingIdRef?.current && (
              <div style={{ background:"#111921", border:"1px solid rgba(255,255,255,0.08)", borderRadius:10, padding:14, marginBottom:12 }}>
                <div style={{ fontSize:11, textTransform:"uppercase", letterSpacing:1, color:"#4da3ff", marginBottom:10 }}>Call Recording</div>
                <div style={{ display:"flex", gap:12, alignItems:"center" }}>
                  <div style={{ flex:1 }}>
                    <div style={{ fontSize:12, color:"#9ba8b5", marginBottom:6 }}>Your voice (caseworker)</div>
                    <audio controls style={{ width:"100%", height:36 }} src={`/api/recordings/${voice.recordingIdRef.current}/caseworker`} />
                  </div>
                  <div style={{ flex:1 }}>
                    <div style={{ fontSize:12, color:"#9ba8b5", marginBottom:6 }}>{scenario.caller.name} (AI caller)</div>
                    <audio controls style={{ width:"100%", height:36 }} src={`/api/recordings/${voice.recordingIdRef.current}/caller`} />
                  </div>
                </div>
                <div style={{ marginTop:10, display:"flex", gap:8 }}>
                  <button onClick={()=>{
                    const a1 = document.querySelectorAll('audio');
                    a1.forEach(a=>{ a.currentTime=0; a.play(); });
                  }} style={{ padding:"6px 16px", background:"#4da3ff", border:"none", borderRadius:6, color:"#fff", fontSize:12, fontWeight:600, cursor:"pointer", fontFamily:"inherit" }}>
                    ▶ Play both together
                  </button>
                  <button onClick={()=>{
                    document.querySelectorAll('audio').forEach(a=>{ a.pause(); a.currentTime=0; });
                  }} style={{ padding:"6px 12px", background:"none", border:"1px solid rgba(255,255,255,0.1)", borderRadius:6, color:"#5e6d7a", fontSize:12, cursor:"pointer", fontFamily:"inherit" }}>
                    Stop
                  </button>
                </div>
              </div>
            )}

            {/* Collapsible transcript */}
            <div style={{ marginTop:16, background:"#111921", border:"1px solid rgba(255,255,255,0.08)", borderRadius:10, overflow:"hidden" }}>
              <button onClick={()=>setShowTranscript(!showTranscript)} style={{ width:"100%", padding:"12px 14px", background:"none", border:"none", cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"space-between", fontFamily:"inherit" }}>
                <span style={{ fontSize:13, fontWeight:500, color:"#e8ecf0" }}>Full transcript ({transcripts.length} messages)</span>
                <span style={{ fontSize:11, color:"#5e6d7a" }}>{showTranscript?"Hide":"Show"}</span>
              </button>
              {showTranscript && (
                <div style={{ padding:"0 14px 14px", maxHeight:300, overflow:"auto" }}>
                  {transcripts.map((t,i)=>(
                    <div key={i} style={{ marginBottom:6, fontSize:12 }}>
                      <span style={{ fontWeight:600, color:t.role==='caseworker'?"#4da3ff":"#e8ecf0" }}>{t.role==='caseworker'?'You':scenario.caller.name}:</span>
                      <span style={{ color:"#9ba8b5", marginLeft:6 }}>{t.text}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        <div style={{ display:"flex", gap:10, marginTop:16 }}>
          <button onClick={()=>startScenario(scenario)} style={{ ...primaryBtn, flex:1 }}>Retry this scenario</button>
          <button onClick={()=>setPhase("select")} style={{ flex:1, padding:"14px 0", background:"rgba(255,255,255,0.04)", border:"1px solid rgba(255,255,255,0.08)", borderRadius:10, color:"#9ba8b5", fontSize:14, fontWeight:600, cursor:"pointer", fontFamily:"inherit" }}>Choose another</button>
        </div>
      </div>
    </div>
  );
     


  // ── Training (voice call view) ──
  return (
    <div style={rootStyle}><style>{cssVars}</style>
      <div style={{ display:"flex", height:"100%", minHeight:600 }}>
        {/* Left: voice call panel */}
        <div style={{ flex:"1 1 30%", display:"flex", flexDirection:"column", borderRight:"1px solid rgba(255,255,255,0.08)" }}>

          {/* Caller card */}
          <div style={{ padding:"24px 20px 16px", textAlign:"center", borderBottom:"1px solid rgba(255,255,255,0.05)" }}>
            <div style={{ width:64, height:64, borderRadius:"50%", background: voice.speaking ? "rgba(77,163,255,0.15)" : "rgba(255,255,255,0.06)", margin:"0 auto 12px", display:"flex", alignItems:"center", justifyContent:"center", border: voice.speaking ? "2px solid rgba(77,163,255,0.4)" : "2px solid rgba(255,255,255,0.08)", transition:"all 0.5s", boxShadow: voice.speaking ? "0 0 30px rgba(77,163,255,0.2)" : "none" }}>
              <span style={{ fontSize:26 }}>{scenario.icon}</span>
            </div>
            <div style={{ fontSize:18, fontWeight:600, color:"#e8ecf0", marginBottom:2 }}>{scenario.caller.name}</div>
            <div style={{ fontSize:12, color:"#5e6d7a", marginBottom:8 }}>{scenario.title} • <span style={{ ...toneColor(scenario.caller.tone), padding:"1px 6px", borderRadius:8, fontSize:11 }}>{scenario.caller.tone}</span></div>

            {/* Call status + timer */}
            <div style={{ display:"flex", alignItems:"center", justifyContent:"center", gap:8 }}>
              <div style={{ width:8, height:8, borderRadius:"50%", background: voice.connected ? "#2a9d5c" : "#5e6d7a", boxShadow: voice.connected ? "0 0 8px #2a9d5c" : "none", animation: voice.connected ? "pulse 2s ease infinite" : "none" }} />
              <span style={{ fontSize:13, color: voice.connected ? "#2a9d5c" : "#5e6d7a", fontVariantNumeric:"tabular-nums" }}>
                {voice.connected ? formatTime(callDuration) : "Connecting..."}
              </span>
            </div>

            {/* Voice activity indicators */}
            {voice.connected && (
              <div style={{ marginTop:16, display:"flex", alignItems:"center", justifyContent:"center", gap:16 }}>
                <div style={{ textAlign:"center" }}>
                  <div style={{ display:"flex", gap:2, justifyContent:"center", height:24, alignItems:"center" }}>
                    {[0,1,2,3,4].map(i=><div key={i} style={{ width:3, borderRadius:1.5, background: voice.speaking ? "#4da3ff" : "rgba(255,255,255,0.1)", height: voice.speaking ? 6+Math.random()*16 : 4, transition:"height 0.1s" }} />)}
                  </div>
                  <div style={{ fontSize:10, color: voice.speaking ? "#4da3ff" : "#5e6d7a", marginTop:4 }}>{voice.speaking ? "Caller speaking" : "Caller silent"}</div>
                </div>
                <div style={{ width:1, height:24, background:"rgba(255,255,255,0.08)" }} />
                <div style={{ textAlign:"center" }}>
                  <div style={{ display:"flex", gap:2, justifyContent:"center", height:24, alignItems:"center" }}>
                    {[0,1,2,3,4].map(i=><div key={i} style={{ width:3, borderRadius:1.5, background: !voice.muted ? "#2a9d5c" : "rgba(255,255,255,0.1)", height: !voice.muted ? 4+Math.random()*14 : 4, transition:"height 0.1s" }} />)}
                  </div>
                  <div style={{ fontSize:10, color: !voice.muted ? "#2a9d5c" : "#dc6060", marginTop:4 }}>{voice.muted ? "Mic muted" : "Your mic"}</div>
                </div>
              </div>
            )}
          </div>

          {/* Step progress bar */}
          <div style={{ padding:"8px 16px", borderBottom:"1px solid rgba(255,255,255,0.05)", display:"flex", gap:4, alignItems:"center" }}>
            {scenario.steps.map((s,i)=>(
              <div key={i} style={{ flex:1, display:"flex", flexDirection:"column", alignItems:"center", gap:2, cursor:"pointer" }} onClick={()=>{ setCurrentStep(i); navigateScreen(s.screen); }}>
                <div style={{ width:"100%", height:4, borderRadius:2, background: i<currentStep ? "#2a9d5c" : i===currentStep ? "#4da3ff" : "rgba(255,255,255,0.06)", transition:"all 0.3s" }} />
                <span style={{ fontSize:9, color: i===currentStep ? "#4da3ff" : "#5e6d7a", whiteSpace:"nowrap" }}>{i+1}</span>
              </div>
            ))}
          </div>

          {/* Prominent hint card */}
          <div style={{ margin:"12px 16px", padding:"16px 18px", background:"rgba(77,163,255,0.06)", border:"1px solid rgba(77,163,255,0.15)", borderRadius:12 }}>
            <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:8 }}>
              <div style={{ width:28, height:28, borderRadius:"50%", background:"rgba(77,163,255,0.12)", color:"#4da3ff", display:"flex", alignItems:"center", justifyContent:"center", fontSize:13, fontWeight:700 }}>{currentStep+1}</div>
              <span style={{ fontSize:14, fontWeight:600, color:"#e8ecf0" }}>{scenario.steps[currentStep]?.label}</span>
            </div>
            <div style={{ fontSize:13, color:"#9ba8b5", lineHeight:1.7 }}>{guidance || scenario.steps[currentStep]?.hint}</div>
          </div>

          {/* Navigation suggestion (replaces auto-switching) */}
          {suggestedNav && (
            <div style={{ margin:"0 16px 12px", padding:"12px 16px", background:"rgba(42,157,92,0.06)", border:"1px solid rgba(42,157,92,0.2)", borderRadius:10, animation:"slideDown 0.3s ease" }}>
              <div style={{ fontSize:11, color:"#2a9d5c", fontWeight:600, marginBottom:6, display:"flex", alignItems:"center", gap:6 }}>
                <i className="ti ti-arrow-right" style={{ fontSize:14 }} aria-hidden="true" />
                Navigate to: {SIEBEL_TABS.find(t=>t.id===suggestedNav.screen)?.label}
              </div>
              <div style={{ fontSize:12, color:"#9ba8b5", marginBottom:10 }}>{suggestedNav.guidance}</div>
              <div style={{ display:"flex", gap:8 }}>
                <button onClick={acceptSuggestedNav} style={{ padding:"6px 16px", background:"#2a9d5c", border:"none", borderRadius:6, color:"#fff", fontSize:12, fontWeight:600, cursor:"pointer", fontFamily:"inherit" }}>Go there</button>
                <button onClick={dismissSuggestedNav} style={{ padding:"6px 12px", background:"none", border:"1px solid rgba(255,255,255,0.1)", borderRadius:6, color:"#5e6d7a", fontSize:12, cursor:"pointer", fontFamily:"inherit" }}>Dismiss</button>
              </div>
            </div>
          )}

          {/* Spacer */}
          <div style={{ flex:1 }} />

          {/* Collapsible transcript */}
          <div style={{ borderTop:"1px solid rgba(255,255,255,0.05)" }}>
            <button onClick={()=>setShowTranscript(!showTranscript)} style={{ width:"100%", padding:"8px 16px", background:"none", border:"none", cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"space-between", fontFamily:"inherit" }}>
              <span style={{ fontSize:12, color:"#5e6d7a" }}>Transcript ({transcripts.length} messages)</span>
              <span style={{ fontSize:10, color:"#5e6d7a" }}>{showTranscript ? "▼ Hide" : "▶ Show"}</span>
            </button>
            {showTranscript && (
              <div style={{ maxHeight:200, overflow:"auto", padding:"0 16px 8px" }}>
                {transcripts.map((t,i)=>(
                  <div key={i} style={{ marginBottom:4, fontSize:12 }}>
                    <span style={{ fontWeight:600, color: t.role==="caseworker"?"#4da3ff":"#e8ecf0" }}>{t.role==="caseworker"?"You":scenario.caller.name}:</span>
                    <span style={{ color:"#9ba8b5", marginLeft:4 }}>{t.text}</span>
                  </div>
                ))}
                {(currentAssistantText||currentUserText) && (
                  <div style={{ fontSize:11, color:"#5e6d7a", fontStyle:"italic", marginTop:4 }}>
                    {currentAssistantText && `${scenario.caller.name}: ${currentAssistantText}`}
                    {currentUserText && `You: ${currentUserText}`}
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>
            )}
          </div>

          {/* Call controls */}
          <div style={{ padding:"16px", borderTop:"1px solid rgba(255,255,255,0.08)", display:"flex", justifyContent:"center", gap:20, alignItems:"center" }}>
            <button onClick={voice.toggleMute} disabled={!voice.connected} style={{
              width:56, height:56, borderRadius:"50%", border:"none", cursor:voice.connected?"pointer":"default",
              background:voice.muted?"rgba(220,60,60,0.15)":"#2a9d5c", display:"flex", alignItems:"center", justifyContent:"center",
              boxShadow:!voice.muted?"0 0 20px rgba(42,157,92,0.3)":"none", opacity:voice.connected?1:.3, transition:"all 0.2s",
            }}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke={voice.muted?"#dc3c3c":"#fff"} strokeWidth="2" strokeLinecap="round"><rect x="9" y="1" width="6" height="14" rx="3"/><path d="M5 10a7 7 0 0014 0"/><line x1="12" y1="21" x2="12" y2="17"/>{voice.muted&&<line x1="2" y1="2" x2="22" y2="22" strokeWidth="2.5"/>}</svg>
            </button>
            <button onClick={endTraining} style={{ width:56, height:56, borderRadius:"50%", background:"#dc3c3c", border:"none", cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", boxShadow:"0 0 16px rgba(220,60,60,0.3)" }}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="#fff" stroke="none"><path d="M3.51 4.47a.85.85 0 011.19 0l3.72 3.72a.85.85 0 010 1.19l-1.56 1.57a11 11 0 006.19 6.19l1.57-1.56a.85.85 0 011.19 0l3.72 3.72a.85.85 0 010 1.19l-2.12 2.12a2 2 0 01-2.39.33A18.5 18.5 0 012 5.86a2 2 0 01.33-2.39l2.12-2.12z" transform="rotate(135 12 12)"/></svg>
            </button>
          </div>
        </div>

        {/* Right: Siebel */}
        <div style={{ flex:"1 1 70%", display:"flex", flexDirection:"column", background:"#ffffff", minWidth:280 }}>
          <SiebelHeader caseRef={scenario.caseData.ref} />
          <SiebelTabs activeScreen={currentScreen} onNavigate={navigateScreen} highlightTab={autoNavigated ? currentScreen : null} />
          <GuidanceBanner guidance={guidance} autoNavigated={autoNavigated} />
          <div style={{ flex:1, overflow:"auto" }}>
            <SiebelScreenRender screenId={currentScreen} caseData={scenario.caseData} highlightFields={highlightFields} />
          </div>
          <div style={{ padding:"6px 12px", borderTop:"1px solid #1e2b3d", display:"flex", alignItems:"center", gap:6, background:"#0d1520" }}>
            <div style={{ width:6, height:6, borderRadius:"50%", background:"#4da3ff" }} />
            <span style={{ fontSize:11, color:"#5e6d7a" }}>View: <strong style={{ color:"#9ba8b5" }}>{SIEBEL_TABS.find(t=>t.id===currentScreen)?.label}</strong></span>
            <span style={{ flex:1 }} />
            <span style={{ fontSize:10, color:"#5e6d7a" }}>Step {currentStep+1}/{scenario.steps.length}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function avgScore(scores) { if(!scores.length) return 0; return scores.reduce((a,s)=>a+(s.score||0),0)/scores.length; }
function qualityAvgScore(q) { const vals = [q.activeListen?.score, q.toneEmpathy?.score, q.clarity?.score, q.flow?.score].filter(Boolean); return vals.length ? vals.reduce((a,b)=>a+b,0)/vals.length : 0; }
function Badge({ ok, label }) { return <div style={{ padding:"4px 10px", borderRadius:20, fontSize:11, fontWeight:600, background:ok?"rgba(42,157,92,0.12)":"rgba(220,160,60,0.12)", color:ok?"#2a9d5c":"#dca040", display:"flex", alignItems:"center", gap:6 }}><div style={{ width:6, height:6, borderRadius:"50%", background:ok?"#2a9d5c":"#dca040" }} />{label}</div>; }

const inputStyle = { width:"100%", padding:"6px 8px", background:"rgba(255,255,255,0.04)", border:"1px solid rgba(255,255,255,0.08)", borderRadius:4, color:"#9ba8b5", fontSize:12, boxSizing:"border-box", fontFamily:"inherit" };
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
const rootStyle = { background:"#0c1117", color:"#9ba8b5", fontFamily:"'SF Pro Text',-apple-system,BlinkMacSystemFont,sans-serif", minHeight:"100vh", fontSize:13 };
const cardBtn = { display:"block", width:"100%", padding:"18px 20px", background:"#111921", border:"1px solid rgba(255,255,255,0.08)", borderRadius:12, cursor:"pointer", fontFamily:"inherit" };
const tag = { fontSize:10, padding:"2px 8px", borderRadius:10, background:"rgba(255,255,255,0.05)", color:"#5e6d7a" };
const toneColor = t=>({ background:t==="angry"?"rgba(220,60,60,0.1)":t==="frustrated"?"rgba(220,160,60,0.1)":"rgba(60,160,220,0.1)", color:t==="angry"?"#dc6060":t==="frustrated"?"#dca040":"#60b0dc" });
const backBtn = { background:"none", border:"none", color:"#5e6d7a", fontSize:12, cursor:"pointer", marginBottom:16, padding:0, fontFamily:"inherit" };
const section = { background:"#111921", border:"1px solid rgba(255,255,255,0.08)", borderRadius:10, padding:16, marginBottom:12 };
const secTitle = { fontSize:11, textTransform:"uppercase", letterSpacing:1, color:"#4da3ff", marginBottom:8 };
const formLabel = { display:"block", fontSize:11, color:"#5e6d7a", marginBottom:4, textTransform:"uppercase", letterSpacing:0.5 };
const formInput = { width:"100%", padding:"8px 10px", background:"rgba(255,255,255,0.04)", border:"1px solid rgba(255,255,255,0.08)", borderRadius:6, color:"#e8ecf0", fontSize:13, boxSizing:"border-box", fontFamily:"inherit" };
const primaryBtn = { width:"100%", padding:"14px 0", background:"#4da3ff", border:"none", borderRadius:10, color:"#fff", fontSize:14, fontWeight:700, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", fontFamily:"inherit" };