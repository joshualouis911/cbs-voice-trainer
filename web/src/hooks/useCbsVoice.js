import { useState, useRef, useCallback, useEffect } from 'react';

function ab2b64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function buildCallerSystemPrompt(scenario, difficulty = 'standard') {
  const cd = scenario.caseData || {};
  const diffNotes = {
    standard: 'Respond naturally to the caller profile and tone.',
    challenging: 'Be noticeably more impatient if kept waiting, placed on hold, or given unexplained acronyms.',
    complex: 'Escalate firmness if the call drags on without a clear answer; withhold unasked details until properly probed.',
  };

  return `You are roleplaying as a fictional UK caller contacting the Child Maintenance Service (CMS) in an authorised staff training simulation.
All names, dates of birth, National Insurance numbers, addresses, and case references below are 100% synthetic fictional data.
Stay completely in character as the CALLER. NEVER break character, NEVER use profanity or personal slurs, NEVER refuse fictional verification details when asked, and NEVER act like the CMS agent.

Caller Profile:
- Name: ${scenario.caller?.name || 'Caller'}
- Tone: ${scenario.caller?.tone || 'neutral'}
- Background: ${scenario.caller?.background || ''}

Fictional Case Details (share only when asked):
${JSON.stringify(cd, null, 2)}

Difficulty (${difficulty}): ${diffNotes[difficulty] || diffNotes.standard}

Rules:
- Keep responses concise (1 to 3 short spoken sentences).
- Plain speech only — no markdown, bullet points, or stage directions.`;
}

/**
 * Unified Voice & Assistive Text Hook compatible with Joshua's gpu-voice-server (/ws/voice)
 * plus GOV.UK Section 8 Text Mode, 100 Hz High-Pass Filter, Hold/Resume, and Live Guidance.
 */
export function useCbsVoice() {
  const [connected, setConnected] = useState(false);
  const [micActive, setMicActive] = useState(false);
  const [aiSpeaking, setAiSpeaking] = useState(false);
  const [onHold, setOnHold] = useState(false);
  const [transcript, setTranscript] = useState([]);
  const [guidance, setGuidance] = useState(null);
  const [error, setError] = useState(null);

  const wsRef = useRef(null);
  const streamRef = useRef(null);
  const audioCtxCaptureRef = useRef(null);
  const audioCtxPlayRef = useRef(null);
  const workletNodeRef = useRef(null);
  const nextStartTimeRef = useRef(0);
  const scheduledSourcesRef = useRef([]);
  const onHoldRef = useRef(false);
  const sessionRef = useRef(null);

  const createWorkletProcessor = useCallback(() => {
    const code = `class P extends AudioWorkletProcessor{constructor(){super();this.buf=[]}process(i){const d=i[0]?.[0];if(!d)return true;const r=sampleRate/16000;for(let j=0;j<d.length;j+=r){const k=Math.floor(j);if(k<d.length)this.buf.push(Math.max(-1,Math.min(1,d[k]))*32767)}while(this.buf.length>=1024){const c=this.buf.splice(0,1024);const p=new Int16Array(c);this.port.postMessage({pcm:p.buffer},[p.buffer])}return true}}registerProcessor('p',P);`;
    return URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
  }, []);

  const playPcm = useCallback((arrayBuffer) => {
    const ctx = audioCtxPlayRef.current;
    if (!ctx || !arrayBuffer || arrayBuffer.byteLength === 0) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const i16 = new Int16Array(arrayBuffer);
    const f32 = new Float32Array(i16.length);
    for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768;
    const buf = ctx.createBuffer(1, f32.length, 24000);
    buf.getChannelData(0).set(f32);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    const st = Math.max(ctx.currentTime, nextStartTimeRef.current);
    src.start(st);
    nextStartTimeRef.current = st + buf.duration;
    scheduledSourcesRef.current.push(src);
    src.onended = () => {
      scheduledSourcesRef.current = scheduledSourcesRef.current.filter((s) => s !== src);
    };
  }, []);

  const flushPlayback = useCallback(() => {
    scheduledSourcesRef.current.forEach((s) => {
      try { s.stop(); } catch {}
    });
    scheduledSourcesRef.current = [];
    const ctx = audioCtxPlayRef.current;
    if (ctx) nextStartTimeRef.current = ctx.currentTime;
    setAiSpeaking(false);
  }, []);

  const runLiveGuidance = useCallback(async (updatedTranscript) => {
    const sc = sessionRef.current?.scenario;
    if (!sc || !updatedTranscript.length) return;
    try {
      const formatted = updatedTranscript
        .map((t) => `${t.role === 'user' ? 'Caseworker' : 'Caller'}: ${t.text}`)
        .join('\n');
      const res = await fetch('/api/classify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transcript: formatted,
          steps: sc.steps || [],
          currentStep: 0,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setGuidance(data);
      }
    } catch {}
  }, []);

  const disconnect = useCallback(() => {
    flushPlayback();
    if (wsRef.current) {
      if (wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'end_session' }));
      }
      wsRef.current.close();
      wsRef.current = null;
    }
    workletNodeRef.current?.disconnect();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    audioCtxCaptureRef.current?.close().catch(() => {});
    audioCtxPlayRef.current?.close().catch(() => {});
    workletNodeRef.current = streamRef.current = audioCtxCaptureRef.current = audioCtxPlayRef.current = null;
    onHoldRef.current = false;
    setConnected(false);
    setMicActive(false);
    setOnHold(false);
    setAiSpeaking(false);
  }, [flushPlayback]);

  useEffect(() => () => disconnect(), [disconnect]);

  const connect = useCallback(
    async ({ scenario, difficulty, config }) => {
      disconnect();
      setError(null);
      setTranscript([]);
      setGuidance(null);

      const systemPrompt = buildCallerSystemPrompt(scenario, difficulty);
      sessionRef.current = { scenario, difficulty, config, systemPrompt };

      if (config.interactionMode === 'text-only') {
        setConnected(true);
        if (scenario.caller?.opensCall && scenario.caller?.firstMessage) {
          setTranscript([{ role: 'assistant', text: scenario.caller.firstMessage }]);
        }
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        streamRef.current = stream;

        const captureCtx = new AudioContext();
        if (captureCtx.state === 'suspended') await captureCtx.resume();
        audioCtxCaptureRef.current = captureCtx;

        const source = captureCtx.createMediaStreamSource(stream);
        let lastNode = source;

        if (config.highPassEnabled) {
          const hp = captureCtx.createBiquadFilter();
          hp.type = 'highpass';
          hp.frequency.value = 100;
          hp.Q.value = 0.7;
          lastNode.connect(hp);
          lastNode = hp;
        }

        const wUrl = createWorkletProcessor();
        await captureCtx.audioWorklet.addModule(wUrl);
        URL.revokeObjectURL(wUrl);

        const wn = new AudioWorkletNode(captureCtx, 'p');
        lastNode.connect(wn);
        workletNodeRef.current = wn;

        audioCtxPlayRef.current = new AudioContext({ sampleRate: 24000 });
        if (audioCtxPlayRef.current.state === 'suspended') {
          audioCtxPlayRef.current.resume().catch(() => {});
        }
        nextStartTimeRef.current = 0;

        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${proto}//${window.location.host}/ws/voice`);
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        ws.onopen = () => {
          ws.send(
            JSON.stringify({
              type: 'start_session',
              systemPrompt,
              voiceKey: config.voiceKey || scenario.caller?.voiceKey || 'british_male',
              callerName: scenario.caller?.name || '',
              tone: scenario.caller?.tone || 'neutral',
              firstMessage: scenario.caller?.firstMessage || '',
              opensCall: scenario.caller?.opensCall !== false,
              ttsEngine: config.ttsEngine || 'chatterbox',
              sttEngine: config.sttEngine || 'transcribe',
              elevenVoiceId: config.elevenVoiceId || '',
              pollyVoiceId: config.pollyVoiceId || '',
              deepgramVoiceId: config.deepgramVoiceId || '',
            })
          );
        };

        ws.onmessage = (evt) => {
          if (typeof evt.data !== 'string') {
            if (!onHoldRef.current) playPcm(evt.data);
            return;
          }
          const msg = JSON.parse(evt.data);
          if (msg.type === 'session_started') {
            setConnected(true);
            setMicActive(true);
            wn.port.onmessage = (e) => {
              if (ws.readyState !== WebSocket.OPEN) return;
              if (onHoldRef.current) return;
              ws.send(JSON.stringify({ type: 'audio_chunk', audio: ab2b64(e.data.pcm) }));
            };
          } else if (msg.type === 'stop_audio') {
            flushPlayback();
          } else if (msg.type === 'speaking') {
            setAiSpeaking(!!msg.speaking);
          } else if (msg.type === 'transcript') {
            const role = msg.role === 'user' ? 'user' : 'assistant';
            setTranscript((prev) => {
              const next = [...prev, { role, text: msg.text }];
              if (role === 'assistant') runLiveGuidance(next);
              return next;
            });
          } else if (msg.type === 'error') {
            setError(msg.message || 'Voice server error');
          }
        };

        ws.onerror = () => setError('WebSocket connection error — switch to Text / Assistive Mode if GPU server is unavailable.');
        ws.onclose = () => {
          setConnected(false);
          setMicActive(false);
          setAiSpeaking(false);
        };
      } catch (err) {
        setError(`Microphone unavailable (${err.message}). You can use Text / Assistive Mode below.`);
        setConnected(true);
      }
    },
    [createWorkletProcessor, disconnect, flushPlayback, playPcm, runLiveGuidance]
  );

  const sendTextTurn = useCallback(
    async (text) => {
      if (!text?.trim() || !sessionRef.current) return;
      const trimmed = text.trim();
      const userEntry = { role: 'user', text: trimmed };

      let updated = [];
      setTranscript((prev) => {
        updated = [...prev, userEntry];
        return updated;
      });

      try {
        const res = await fetch('/api/chat-turn', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemPrompt: sessionRef.current.systemPrompt,
            messages: updated,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Chat turn failed');
        setTranscript((prev) => {
          const next = [...prev, { role: 'assistant', text: data.text }];
          runLiveGuidance(next);
          return next;
        });
      } catch (err) {
        setError(err.message);
      }
    },
    [runLiveGuidance]
  );

  const toggleHold = useCallback(async () => {
    const nextHold = !onHoldRef.current;
    onHoldRef.current = nextHold;
    setOnHold(nextHold);
    if (nextHold) {
      flushPlayback();
      const holdLine = 'No problem, I will hold.';
      setTranscript((prev) => [...prev, { role: 'assistant', text: holdLine }]);
      // Speak hold acknowledgement via Joshua's /api/narrate if in voice mode
      const cfg = sessionRef.current?.config;
      if (cfg?.interactionMode !== 'text-only' && audioCtxPlayRef.current) {
        try {
          const r = await fetch('/api/narrate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              text: holdLine,
              voiceKey: cfg?.voiceKey || 'british_male',
              ttsEngine: cfg?.ttsEngine || 'chatterbox',
              pollyVoiceId: cfg?.pollyVoiceId || '',
            }),
          });
          if (r.ok) {
            const buf = await r.arrayBuffer();
            playPcm(buf);
          }
        } catch {}
      }
    }
  }, [flushPlayback, playPcm]);

  return {
    connected,
    micActive,
    aiSpeaking,
    onHold,
    transcript,
    guidance,
    error,
    connect,
    disconnect,
    sendTextTurn,
    toggleHold,
    flushPlayback,
  };
}
