import React, { useState, useEffect } from 'react';
import ScenarioSelect from './components/ScenarioSelect';
import SimulatorWorkspace from './components/SimulatorWorkspace';
import FeedbackReport from './components/FeedbackReport';
import { useCbsVoice } from './hooks/useCbsVoice';

export default function App() {
  const [phase, setPhase] = useState('select'); // 'select' | 'call' | 'feedback'
  const [scenarios, setScenarios] = useState([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [difficulty, setDifficulty] = useState('standard');
  const [voiceHealth, setVoiceHealth] = useState(null);
  const [config, setConfig] = useState({
    interactionMode: 'voice',
    sttEngine: 'transcribe',
    ttsEngine: 'chatterbox',
    voiceKey: 'british_male',
    pollyVoiceId: 'Brian:generative',
    highPassEnabled: true,
  });

  const [lastTranscript, setLastTranscript] = useState([]);
  const [feedbackReport, setFeedbackReport] = useState(null);
  const [feedbackLoading, setFeedbackLoading] = useState(false);
  const [feedbackError, setFeedbackError] = useState(null);

  const voice = useCbsVoice();

  useEffect(() => {
    fetch('/api/scenarios')
      .then((r) => r.json())
      .then((sc) => {
        const list = sc.scenarios || [];
        setScenarios(list);
        if (list[0]?.caller?.voiceKey) {
          setConfig((prev) => ({
            ...prev,
            voiceKey: list[0].caller.voiceKey,
          }));
        }
      })
      .catch(() => setScenarios([]));

    fetch('/api/voice-health')
      .then((r) => r.json())
      .then((vh) => {
        if (!vh || vh.status === 'unavailable') {
          setVoiceHealth(vh || { status: 'unavailable' });
          return;
        }
        setVoiceHealth(vh);
        setConfig((prev) => ({
          ...prev,
          ttsEngine: vh.default_tts_engine || prev.ttsEngine,
          voiceKey: prev.voiceKey || vh.voices?.[0],
          pollyVoiceId: vh.polly_voices?.[0]?.id || prev.pollyVoiceId,
        }));
      })
      .catch(() => setVoiceHealth({ status: 'unavailable' }));
  }, []);

  const currentScenario = scenarios[selectedIdx] || scenarios[0];

  const handleSelectIdx = (idx) => {
    setSelectedIdx(idx);
    const sc = scenarios[idx];
    if (sc?.caller?.voiceKey) {
      setConfig((prev) => ({ ...prev, voiceKey: sc.caller.voiceKey }));
    }
  };

  const handleStartCall = async (scenario) => {
    setFeedbackReport(null);
    setFeedbackError(null);
    setPhase('call');
    await voice.connect({ scenario, difficulty, config });
  };

  const handleEndCall = async (transcript) => {
    voice.disconnect();
    setLastTranscript(transcript);
    setPhase('feedback');

    setFeedbackLoading(true);
    setFeedbackError(null);
    try {
      const formatted = transcript
        .map((t) => `${t.role === 'user' ? 'Caseworker' : 'Caller'}: ${t.text}`)
        .join('\n');
      const res = await fetch('/api/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transcript: formatted,
          steps: currentScenario.steps || [],
          callerName: currentScenario.caller?.name || 'Caller',
          scenarioTitle: currentScenario.title,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Evaluation failed');
      setFeedbackReport(data);
    } catch (err) {
      setFeedbackError(err.message);
    } finally {
      setFeedbackLoading(false);
    }
  };

  return (
    <>
      <a href="#main-content" className="govuk-skip-link">
        Skip to main content
      </a>

      <header className="govuk-header" data-module="govuk-header">
        <div className="govuk-header__container govuk-width-container">
          <div className="govuk-header__logo">
            <a
              href="#/"
              className="govuk-header__link govuk-header__link--homepage"
              onClick={(e) => {
                e.preventDefault();
                voice.disconnect();
                setPhase('select');
              }}
            >
              <span className="govuk-header__logotype-text">GOV.UK</span>
            </a>
          </div>
          <div className="govuk-header__content">
            <a
              href="#/"
              className="govuk-header__link govuk-header__service-name"
              onClick={(e) => {
                e.preventDefault();
                voice.disconnect();
                setPhase('select');
              }}
            >
              AI Telephony Voice Simulator
            </a>
          </div>
        </div>
      </header>

      <div className="govuk-width-container">
        <div className="govuk-phase-banner">
          <p className="govuk-phase-banner__content">
            <strong className="govuk-tag govuk-phase-banner__content__tag">Prototype</strong>
            <span className="govuk-phase-banner__text">
              UK Sovereign Voice Stack (eu-west-2){voiceHealth?.gpu ? ` · GPU: ${voiceHealth.gpu}` : ''}
            </span>
          </p>
        </div>

        <main className="govuk-main-wrapper" id="main-content" role="main">
          {phase === 'select' && (
            <ScenarioSelect
              scenarios={scenarios}
              selectedIdx={selectedIdx}
              onSelectIdx={handleSelectIdx}
              difficulty={difficulty}
              onChangeDifficulty={setDifficulty}
              voiceHealth={voiceHealth}
              config={config}
              onChangeConfig={setConfig}
              onStartCall={handleStartCall}
            />
          )}

          {phase === 'call' && currentScenario && (
            <SimulatorWorkspace
              scenario={currentScenario}
              difficulty={difficulty}
              config={config}
              voice={voice}
              onEndCall={handleEndCall}
            />
          )}

          {phase === 'feedback' && currentScenario && (
            <FeedbackReport
              scenario={currentScenario}
              config={config}
              transcript={lastTranscript}
              report={feedbackReport}
              loading={feedbackLoading}
              error={feedbackError}
              onPracticeAgain={() => handleStartCall(currentScenario)}
              onBackToScenarios={() => setPhase('select')}
            />
          )}
        </main>
      </div>

      <footer className="govuk-footer">
        <div className="govuk-width-container">
          <div className="govuk-footer__meta">
            <div className="govuk-footer__meta-item govuk-footer__meta-item--grow">
              <span className="govuk-footer__licence-description">
                CBS AI Telephony Voice Simulator — GOV.UK Design System &amp; WCAG 2.2 AA aligned.
              </span>
            </div>
          </div>
        </div>
      </footer>
    </>
  );
}
