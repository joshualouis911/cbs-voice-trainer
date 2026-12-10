import React from 'react';

export default function ScenarioSelect({
  scenarios,
  selectedIdx,
  onSelectIdx,
  difficulty,
  onChangeDifficulty,
  voiceHealth,
  config,
  onChangeConfig,
  onStartCall,
}) {
  const selected = scenarios[selectedIdx] || scenarios[0];
  const ttsEngines = voiceHealth?.tts_engines || { chatterbox: true, cosyvoice: true, polly: true };
  const sttEngines = voiceHealth?.stt_engines || { transcribe: true, whisper: true };
  const clonedVoices = voiceHealth?.voices || ['british_male', 'british_female', 'josh-voice', 'Clone-Audio'];
  const pollyVoices = voiceHealth?.polly_voices || [];

  return (
    <div>
      <h1 className="govuk-heading-xl">Select a practice call scenario</h1>
      <p className="govuk-body-l">
        Practise Child Maintenance Service (CMS) telephone calls in a controlled environment using
        fictional customer data.
      </p>

      <div className="govuk-grid-row">
        <div className="govuk-grid-column-two-thirds">
          <div className="govuk-form-group">
            <fieldset className="govuk-fieldset">
              <legend className="govuk-fieldset__legend govuk-fieldset__legend--m">
                Available scenarios ({scenarios.length})
              </legend>
              <div className="govuk-radios">
                {scenarios.map((sc, idx) => (
                  <div className="govuk-radios__item" key={sc.id || sc.title || idx}>
                    <input
                      className="govuk-radios__input"
                      id={`scenario-${idx}`}
                      name="scenario"
                      type="radio"
                      checked={selectedIdx === idx}
                      onChange={() => onSelectIdx(idx)}
                    />
                    <label className="govuk-label govuk-radios__label" htmlFor={`scenario-${idx}`}>
                      <strong>{sc.title}</strong>{' '}
                      {sc.caller?.tone && (
                        <span className="govuk-tag govuk-tag--blue" style={{ marginLeft: 8 }}>
                          {sc.caller.tone}
                        </span>
                      )}
                    </label>
                    <div className="govuk-hint govuk-radios__hint">
                      {sc.desc} — Caller: {sc.caller?.name}
                    </div>
                  </div>
                ))}
              </div>
            </fieldset>
          </div>

          <div className="govuk-form-group">
            <label className="govuk-label govuk-label--m" htmlFor="difficulty-select">
              Caller difficulty level
            </label>
            <select
              className="govuk-select"
              id="difficulty-select"
              value={difficulty}
              onChange={(e) => onChangeDifficulty(e.target.value)}
            >
              <option value="standard">Standard — Follows scenario tone</option>
              <option value="challenging">Challenging — Impatient on holds or jargon</option>
              <option value="complex">Complex — Escalates on delays, withholds unasked details</option>
            </select>
          </div>

          <details className="govuk-details" open>
            <summary className="govuk-details__summary">
              <span className="govuk-details__summary-text">
                Voice engine, STT &amp; accessibility settings
              </span>
            </summary>
            <div className="govuk-details__text">
              <div className="govuk-grid-row">
                <div className="govuk-grid-column-one-half">
                  <div className="govuk-form-group">
                    <label className="govuk-label" htmlFor="interaction-mode">
                      Interaction mode
                    </label>
                    <select
                      className="govuk-select govuk-!-width-full"
                      id="interaction-mode"
                      value={config.interactionMode}
                      onChange={(e) => onChangeConfig({ ...config, interactionMode: e.target.value })}
                    >
                      <option value="voice">Voice (GPU / Cloud Speech)</option>
                      <option value="text-only">Text / Assistive Mode (No microphone)</option>
                    </select>
                  </div>
                </div>

                <div className="govuk-grid-column-one-half">
                  <div className="govuk-form-group">
                    <label className="govuk-label" htmlFor="stt-engine">
                      Speech-to-Text (STT)
                    </label>
                    <select
                      className="govuk-select govuk-!-width-full"
                      id="stt-engine"
                      disabled={config.interactionMode === 'text-only'}
                      value={config.sttEngine}
                      onChange={(e) => onChangeConfig({ ...config, sttEngine: e.target.value })}
                    >
                      {sttEngines.transcribe && <option value="transcribe">Amazon Transcribe (en-GB, eu-west-2)</option>}
                      {sttEngines.whisper && <option value="whisper">Whisper large-v3 (GPU)</option>}
                    </select>
                  </div>
                </div>
              </div>

              <div className="govuk-grid-row">
                <div className="govuk-grid-column-one-half">
                  <div className="govuk-form-group">
                    <label className="govuk-label" htmlFor="tts-engine">
                      Caller Voice Engine (TTS)
                    </label>
                    <select
                      className="govuk-select govuk-!-width-full"
                      id="tts-engine"
                      disabled={config.interactionMode === 'text-only'}
                      value={config.ttsEngine}
                      onChange={(e) => onChangeConfig({ ...config, ttsEngine: e.target.value })}
                    >
                      {ttsEngines.chatterbox && <option value="chatterbox">Chatterbox-Turbo (GPU Cloned)</option>}
                      {ttsEngines.cosyvoice && <option value="cosyvoice">CosyVoice 3 (GPU Emotional Streaming)</option>}
                      {ttsEngines.polly && <option value="polly">Amazon Polly (Managed Fallback)</option>}
                      {ttsEngines.elevenlabs && <option value="elevenlabs">ElevenLabs (Demo Only)</option>}
                    </select>
                  </div>
                </div>

                <div className="govuk-grid-column-one-half">
                  {config.ttsEngine === 'polly' && pollyVoices.length > 0 ? (
                    <div className="govuk-form-group">
                      <label className="govuk-label" htmlFor="polly-voice">
                        Polly Voice
                      </label>
                      <select
                        className="govuk-select govuk-!-width-full"
                        id="polly-voice"
                        value={config.pollyVoiceId}
                        onChange={(e) => onChangeConfig({ ...config, pollyVoiceId: e.target.value })}
                      >
                        {pollyVoices.map((pv) => (
                          <option key={pv.id} value={pv.id}>
                            {pv.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="govuk-form-group">
                      <label className="govuk-label" htmlFor="voice-key">
                        Cloned Voice Clip
                      </label>
                      <select
                        className="govuk-select govuk-!-width-full"
                        id="voice-key"
                        value={config.voiceKey}
                        onChange={(e) => onChangeConfig({ ...config, voiceKey: e.target.value })}
                      >
                        {clonedVoices.map((vk) => (
                          <option key={vk} value={vk}>
                            {vk}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              </div>

              <div className="govuk-checkboxes govuk-checkboxes--small">
                <div className="govuk-checkboxes__item">
                  <input
                    className="govuk-checkboxes__input"
                    id="highpass-toggle"
                    type="checkbox"
                    checked={!!config.highPassEnabled}
                    onChange={(e) => onChangeConfig({ ...config, highPassEnabled: e.target.checked })}
                  />
                  <label className="govuk-label govuk-checkboxes__label" htmlFor="highpass-toggle">
                    Enable 100 Hz High-Pass Filter (strips low-frequency fan/AC hum)
                  </label>
                </div>
              </div>
            </div>
          </details>

          <button
            type="button"
            className="govuk-button govuk-button--start"
            onClick={() => onStartCall(selected)}
            disabled={!selected}
          >
            Start simulated call
            <svg
              className="govuk-button__start-icon"
              xmlns="http://www.w3.org/2000/svg"
              width="17.5"
              height="19"
              viewBox="0 0 33 40"
              aria-hidden="true"
              focusable="false"
            >
              <path fill="currentColor" d="M0 0h13l20 20-20 20H0l20-20z" />
            </svg>
          </button>
        </div>

        <div className="govuk-grid-column-one-third">
          {selected && (
            <aside className="sim-workspace-panel" aria-label="Scenario briefing">
              <h2 className="govuk-heading-m">Pre-call briefing</h2>
              <p className="govuk-body">{selected.desc}</p>
              <h3 className="govuk-heading-s">Call steps</h3>
              <ul className="govuk-list govuk-list--bullet">
                {(selected.steps || []).map((st, i) => (
                  <li key={i}>{st.label}</li>
                ))}
              </ul>
              <div className="govuk-inset-text">
                <strong>Headphones recommended:</strong> Use headphones to prevent speaker echo from
                triggering barge-in. All case data is fictional.
              </div>
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}
