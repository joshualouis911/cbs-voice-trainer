import React, { useState, useEffect, useRef } from 'react';

export default function SimulatorWorkspace({
  scenario,
  difficulty,
  config,
  voice,
  onEndCall,
}) {
  const [activeTab, setActiveTab] = useState('overview');
  const [textInput, setTextInput] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [checkedSteps, setCheckedSteps] = useState({});
  const [showSettings, setShowSettings] = useState(false);
  const transcriptBoxRef = useRef(null);

  useEffect(() => {
    const timer = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (transcriptBoxRef.current) {
      transcriptBoxRef.current.scrollTop = transcriptBoxRef.current.scrollHeight;
    }
  }, [voice.transcript]);

  useEffect(() => {
    if (!voice.guidance) return;
    if (Array.isArray(voice.guidance.completedIndices)) {
      setCheckedSteps((prev) => {
        const next = { ...prev };
        for (const rawIdx of voice.guidance.completedIndices) {
          const idx = Number(rawIdx);
          if (!Number.isNaN(idx)) next[idx] = true;
        }
        return next;
      });
    }
  }, [voice.guidance]);

  const formatTime = (sec) => {
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  };

  const handleTextSubmit = (e) => {
    e.preventDefault();
    if (!textInput.trim()) return;
    voice.sendTextTurn(textInput);
    setTextInput('');
  };

  const steps = scenario.steps || [];
  const completedCount = steps.filter((_, i) => checkedSteps[i]).length;
  const cd = scenario.caseData || {};

  const overviewFields = [
    { label: 'Case reference', value: cd.ref || '—' },
    { label: 'Status', value: cd.status || '—' },
    { label: 'Paying parent', value: cd.payingParent || '—' },
    { label: 'Receiving parent', value: cd.receivingParent || '—' },
    { label: 'Date of birth', value: cd.dob || '—' },
    { label: 'NI number', value: cd.niNumber || '—' },
    { label: 'Address', value: cd.address || '—' },
    { label: 'Children', value: Array.isArray(cd.children) ? cd.children.join(', ') : (cd.children || '—') },
  ];

  const calcFields = [
    { label: 'Current income', value: cd.currentIncome || '—' },
    { label: 'Maintenance', value: cd.currentMaint || '—' },
    { label: 'Calc basis', value: cd.calcBasis || '—' },
    { label: 'Collection', value: cd.collectionMethod || '—' },
    { label: 'Shared care', value: cd.sharedCare || '0' },
    { label: 'Last action', value: cd.lastAction || '—' },
  ];

  const activeFields = activeTab === 'overview' ? overviewFields : calcFields;

  return (
    <div>
      <div style={{ marginBottom: 6 }}>
        <span className="govuk-caption-m" style={{ fontSize: 15 }}>
          Difficulty: {difficulty} · Caller: {scenario.caller?.name} ({scenario.caller?.tone || 'neutral'})
        </span>
        <h1 className="govuk-heading-m" style={{ marginBottom: 8 }}>
          {scenario.title}
        </h1>
      </div>

      {/* Fixed Top Call Bar */}
      <div className="sim-call-header">
        <div className="sim-call-header__meta">
          <strong className={`govuk-tag ${voice.connected ? (voice.onHold ? 'govuk-tag--yellow' : 'govuk-tag--green') : 'govuk-tag--grey'}`}>
            {!voice.connected ? 'Connecting...' : voice.onHold ? 'On hold' : 'Connected'}
          </strong>
          <strong className="govuk-tag govuk-tag--blue">{formatTime(elapsedSec)}</strong>
          {config.interactionMode !== 'text-only' ? (
            <strong className={`govuk-tag ${voice.micActive && !voice.onHold ? 'govuk-tag--green' : 'govuk-tag--grey'}`}>
              {voice.onHold ? 'Mic muted' : voice.micActive ? `Mic (${config.sttEngine})` : 'Mic off'}
            </strong>
          ) : (
            <strong className="govuk-tag govuk-tag--yellow">Text mode</strong>
          )}
          <strong className={`govuk-tag ${voice.aiSpeaking ? 'govuk-tag--purple' : 'govuk-tag--grey'}`}>
            {voice.aiSpeaking ? 'Caller speaking' : 'Caller idle'}
          </strong>
        </div>

        <div className="sim-call-header__actions">
          <button
            type="button"
            className="govuk-button govuk-button--secondary"
            disabled={!voice.aiSpeaking}
            onClick={voice.flushPlayback}
          >
            Interrupt audio
          </button>
          <button
            type="button"
            className="govuk-button govuk-button--secondary"
            disabled={!voice.connected}
            onClick={voice.toggleHold}
          >
            {voice.onHold ? 'Resume call' : 'Put on hold'}
          </button>
          <button
            type="button"
            className="govuk-button govuk-button--secondary"
            aria-expanded={showSettings}
            onClick={() => setShowSettings((s) => !s)}
          >
            {showSettings ? 'Hide settings' : 'Settings'}
          </button>
          <button
            type="button"
            className="govuk-button govuk-button--warning"
            onClick={() => onEndCall(voice.transcript)}
          >
            End call &amp; get feedback
          </button>
        </div>
      </div>

      {showSettings && (
        <div className="sim-settings-drawer" role="region" aria-label="Active call settings">
          <strong>Active session settings:</strong>{' '}
          Mode: <code>{config.interactionMode}</code> ·{' '}
          TTS: <code>{config.ttsEngine}</code> ·{' '}
          Voice: <code>{config.ttsEngine === 'polly' ? config.pollyVoiceId : config.voiceKey}</code> ·{' '}
          STT: <code>{config.sttEngine}</code> ·{' '}
          100Hz High-Pass: <code>{config.highPassEnabled ? 'ON' : 'OFF'}</code>
        </div>
      )}

      {voice.error && (
        <div className="govuk-error-summary" role="alert" style={{ marginBottom: 12 }}>
          <h2 className="govuk-error-summary__title">Audio or connection notice</h2>
          <div className="govuk-error-summary__body">
            <p className="govuk-body">{voice.error}</p>
          </div>
        </div>
      )}

      <div className="govuk-grid-row">
        <div className="govuk-grid-column-one-half">
          <h2 className="govuk-heading-s" style={{ marginBottom: 6 }}>
            Live transcript &amp; captions
          </h2>
          <div
            ref={transcriptBoxRef}
            className="sim-transcript-box"
            role="log"
            aria-live="polite"
            aria-label="Conversation transcript"
          >
            {voice.transcript.length === 0 && (
              <p className="govuk-body" style={{ color: '#505a5f' }}>
                Greet the caller to begin (e.g. &ldquo;Good morning, Child Maintenance Service, how
                can I help today?&rdquo;).
              </p>
            )}
            {voice.transcript.map((turn, idx) => (
              <div
                key={idx}
                className={`sim-turn ${turn.role === 'user' ? 'sim-turn--user' : 'sim-turn--assistant'}`}
              >
                <div className="govuk-body-s" style={{ marginBottom: 2, fontWeight: 700 }}>
                  {turn.role === 'user' ? 'You (Caseworker)' : `${scenario.caller?.name} (Caller)`}
                </div>
                <div className="govuk-body-s" style={{ marginBottom: 0 }}>
                  {turn.text}
                </div>
              </div>
            ))}
          </div>

          <form onSubmit={handleTextSubmit}>
            <label className="govuk-label govuk-label--s" htmlFor="assistive-text-input">
              {config.interactionMode === 'text-only'
                ? 'Type your response'
                : 'Text fallback (optional)'}
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className="govuk-input"
                id="assistive-text-input"
                type="text"
                value={textInput}
                onChange={(e) => setTextInput(e.target.value)}
                placeholder="Type your response..."
                disabled={!voice.connected}
              />
              <button
                type="submit"
                className="govuk-button"
                style={{ marginBottom: 0, whiteSpace: 'nowrap' }}
                disabled={!voice.connected || !textInput.trim()}
              >
                Send
              </button>
            </div>
          </form>
        </div>

        <div className="govuk-grid-column-one-half">
          <aside className="sim-workspace-panel" aria-label="Caseworker workspace">
            {steps.length > 0 && (
              <div style={{ marginBottom: 12, paddingBottom: 10, borderBottom: '2px solid #b1b4b6' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <h2 className="govuk-heading-s" style={{ marginBottom: 0 }}>
                    Learner call checklist
                  </h2>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <strong className="govuk-tag govuk-tag--turquoise">AI Auto-Guided</strong>
                    <strong className="govuk-tag govuk-tag--blue">
                      {completedCount} / {steps.length}
                    </strong>
                  </div>
                </div>

                <div className="govuk-inset-text" style={{ marginTop: 4, marginBottom: 8, padding: '5px 10px', fontSize: 13.5, minHeight: 34 }}>
                  <strong>Next step:</strong>{' '}
                  {voice.guidance?.guidance || steps[0]?.hint || 'Verify caller identity.'}
                </div>

                <div className="sim-checklist-compact">
                  <div className="govuk-checkboxes govuk-checkboxes--small">
                    {steps.map((st, i) => (
                      <div className="govuk-checkboxes__item" key={st.id || i}>
                        <input
                          className="govuk-checkboxes__input"
                          id={`chk-${i}`}
                          type="checkbox"
                          checked={!!checkedSteps[i]}
                          onChange={() =>
                            setCheckedSteps((prev) => ({ ...prev, [i]: !prev[i] }))
                          }
                        />
                        <label className="govuk-label govuk-checkboxes__label" htmlFor={`chk-${i}`}>
                          {st.label}
                        </label>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div className="sim-tab-bar" role="tablist">
              <button
                type="button"
                role="tab"
                className="sim-tab-btn"
                aria-selected={activeTab === 'overview'}
                onClick={() => setActiveTab('overview')}
              >
                Case overview
              </button>
              <button
                type="button"
                role="tab"
                className="sim-tab-btn"
                aria-selected={activeTab === 'calc'}
                onClick={() => setActiveTab('calc')}
              >
                Income &amp; maintenance
              </button>
            </div>

            <dl className="sim-case-grid">
              {activeFields.map((f, i) => (
                <div className="sim-case-grid__item" key={i}>
                  <dt className="sim-case-grid__key">{f.label}</dt>
                  <dd className="sim-case-grid__val">{f.value}</dd>
                </div>
              ))}
            </dl>
          </aside>
        </div>
      </div>
    </div>
  );
}
