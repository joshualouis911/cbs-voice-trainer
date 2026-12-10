import React, { useState } from 'react';

const STATUS_TAG = {
  Strong: 'govuk-tag--green',
  Developing: 'govuk-tag--blue',
  'Needs focus': 'govuk-tag--yellow',
};

export default function FeedbackReport({
  scenario,
  config,
  transcript,
  report,
  loading,
  error,
  onPracticeAgain,
  onBackToScenarios,
}) {
  const [qaStatus, setQaStatus] = useState('pending');
  const [qaNotes, setQaNotes] = useState('');
  const [playingNarration, setPlayingNarration] = useState(false);

  const handlePlayCallerFeedback = async () => {
    const text = report?.callerFeedback?.narrative;
    if (!text) return;
    setPlayingNarration(true);
    try {
      const r = await fetch('/api/narrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          voiceKey: config.voiceKey || scenario.caller?.voiceKey || 'british_male',
          ttsEngine: config.ttsEngine || 'chatterbox',
          pollyVoiceId: config.pollyVoiceId || '',
        }),
      });
      if (r.ok) {
        const sr = Number(r.headers.get('X-Sample-Rate') || 24000);
        const buf = await r.arrayBuffer();
        const ctx = new AudioContext({ sampleRate: sr });
        const i16 = new Int16Array(buf);
        const f32 = new Float32Array(i16.length);
        for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768;
        const ab = ctx.createBuffer(1, f32.length, sr);
        ab.getChannelData(0).set(f32);
        const src = ctx.createBufferSource();
        src.buffer = ab;
        src.connect(ctx.destination);
        src.onended = () => setPlayingNarration(false);
        src.start();
        return;
      }
    } catch {}
    setPlayingNarration(false);
  };

  const handleExportAudit = () => {
    const payload = {
      scenarioTitle: scenario.title,
      exportedAt: new Date().toISOString(),
      transcript,
      automatedFeedback: report,
      humanOversight: { status: qaStatus, reviewerNotes: qaNotes },
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `feedback-audit-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) {
    return (
      <div className="govuk-panel govuk-panel--confirmation" style={{ background: '#1d70b8' }}>
        <h1 className="govuk-panel__title">Generating developmental feedback</h1>
        <div className="govuk-panel__body">
          Reviewing your conversation transcript against the communication rubric...
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div>
        <div className="govuk-error-summary" role="alert">
          <h2 className="govuk-error-summary__title">Could not generate feedback</h2>
          <div className="govuk-error-summary__body">
            <p className="govuk-body">{error}</p>
          </div>
        </div>
        <button type="button" className="govuk-button" onClick={onBackToScenarios}>
          Return to scenarios
        </button>
      </div>
    );
  }

  return (
    <div>
      <span className="govuk-caption-xl">Developmental coaching feedback</span>
      <h1 className="govuk-heading-xl">{scenario.title}</h1>

      <div className="govuk-inset-text">
        <strong>Developmental notice (Agreed Scope Section 6):</strong> This feedback is for
        learning and confidence-building only—never a formal pass/fail assessment.
      </div>

      {report && (
        <>
          <h2 className="govuk-heading-m">Overall summary</h2>
          <p className="govuk-body-l">{report.overallSummary}</p>

          {report.callerFeedback?.narrative && (
            <div className="sim-workspace-panel" style={{ marginBottom: 20 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <h2 className="govuk-heading-m" style={{ marginBottom: 0 }}>
                  Caller perspective ({scenario.caller?.name})
                </h2>
                <button
                  type="button"
                  className="govuk-button govuk-button--secondary"
                  style={{ marginBottom: 0 }}
                  disabled={playingNarration}
                  onClick={handlePlayCallerFeedback}
                >
                  {playingNarration ? 'Playing audio...' : 'Listen to caller feedback'}
                </button>
              </div>
              <p className="govuk-body" style={{ marginBottom: 0 }}>
                {report.callerFeedback.narrative}
              </p>
            </div>
          )}

          <div className="govuk-grid-row">
            <div className="govuk-grid-column-one-half">
              <h2 className="govuk-heading-m">What you did well</h2>
              {(report.strengths || []).map((s, i) => (
                <div key={i} style={{ marginBottom: 16 }}>
                  <h3 className="govuk-heading-s" style={{ marginBottom: 4 }}>{s.point}</h3>
                  {s.quote && <blockquote className="sim-quote">&ldquo;{s.quote}&rdquo;</blockquote>}
                  <p className="govuk-body">{s.whyItWorked}</p>
                </div>
              ))}
            </div>

            <div className="govuk-grid-column-one-half">
              <h2 className="govuk-heading-m">Areas for development</h2>
              {(report.areasForImprovement || []).map((a, i) => (
                <div key={i} style={{ marginBottom: 16 }}>
                  <h3 className="govuk-heading-s" style={{ marginBottom: 4 }}>{a.point}</h3>
                  {a.quote && <blockquote className="sim-quote">&ldquo;{a.quote}&rdquo;</blockquote>}
                  <p className="govuk-body">
                    <strong>Try saying next time:</strong> {a.suggestedAlternative}
                  </p>
                </div>
              ))}
            </div>
          </div>

          {Array.isArray(report.criteria) && report.criteria.length > 0 && (
            <>
              <h2 className="govuk-heading-m">Communication skills breakdown</h2>
              <table className="govuk-table">
                <thead className="govuk-table__head">
                  <tr className="govuk-table__row">
                    <th scope="col" className="govuk-table__header">Skill area</th>
                    <th scope="col" className="govuk-table__header">Status</th>
                    <th scope="col" className="govuk-table__header">Evidence &amp; coaching tip</th>
                  </tr>
                </thead>
                <tbody className="govuk-table__body">
                  {report.criteria.map((c, i) => (
                    <tr className="govuk-table__row" key={i}>
                      <th scope="row" className="govuk-table__header">{c.name}</th>
                      <td className="govuk-table__cell">
                        <strong className={`govuk-tag ${STATUS_TAG[c.status] || 'govuk-tag--grey'}`}>
                          {c.status}
                        </strong>
                      </td>
                      <td className="govuk-table__cell">
                        <p className="govuk-body-s" style={{ marginBottom: 4 }}>
                          <strong>Observed:</strong> {c.evidence}
                        </p>
                        <p className="govuk-body-s" style={{ marginBottom: 0 }}>
                          <strong>Tip:</strong> {c.coachingTip}
                        </p>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}

          {/* Agreed Scope Section 7: SME QA & Bias Review */}
          <details className="govuk-details">
            <summary className="govuk-details__summary">
              <span className="govuk-details__summary-text">
                Trainer / SME Quality Assurance &amp; Bias Review (Section 7)
              </span>
            </summary>
            <div className="govuk-details__text">
              <div className="govuk-form-group">
                <label className="govuk-label" htmlFor="qa-status">Feedback validation status</label>
                <select
                  className="govuk-select"
                  id="qa-status"
                  value={qaStatus}
                  onChange={(e) => setQaStatus(e.target.value)}
                >
                  <option value="pending">Pending SME review</option>
                  <option value="validated">Validated — Accurate &amp; constructive</option>
                  <option value="flagged_accent">Flagged — Accent / STT transcription issue</option>
                  <option value="flagged_bias">Flagged — Potential bias or unfairness</option>
                  <option value="flagged_inaccurate">Flagged — Inaccurate coaching advice</option>
                </select>
              </div>
              <div className="govuk-form-group">
                <label className="govuk-label" htmlFor="qa-notes">SME / Trainer review notes</label>
                <textarea
                  className="govuk-textarea"
                  id="qa-notes"
                  rows="3"
                  value={qaNotes}
                  onChange={(e) => setQaNotes(e.target.value)}
                  placeholder="Record any prompt/rubric adjustments or accent observations..."
                />
              </div>
              <button
                type="button"
                className="govuk-button govuk-button--secondary"
                onClick={handleExportAudit}
              >
                Export feedback &amp; QA audit JSON
              </button>
            </div>
          </details>
        </>
      )}

      <div style={{ display: 'flex', gap: 15, flexWrap: 'wrap', marginTop: 20 }}>
        <button type="button" className="govuk-button" onClick={onPracticeAgain}>
          Repeat this scenario
        </button>
        <button
          type="button"
          className="govuk-button govuk-button--secondary"
          onClick={onBackToScenarios}
        >
          Choose another scenario
        </button>
      </div>
    </div>
  );
}
