import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import FeedbackReport from '../../src/components/FeedbackReport';

const mockScenario = {
  title: 'Unexpected wage deduction & hold escalation',
  caller: { name: 'Gary Henderson', voiceKey: 'british_male' },
};

const mockReport = {
  overallSummary: 'Calm and empathetic call handling.',
  strengths: [{ point: 'Empathy', quote: 'I understand you are on your break.', whyItWorked: 'Built rapport' }],
  areasForImprovement: [{ point: 'Jargon', quote: 'DEO', suggestedAlternative: 'Say Deduction from Earnings Order' }],
  criteria: [{ id: 'clarity', name: 'Clarity', status: 'Strong', evidence: 'Clear steps', coachingTip: 'Keep it up' }],
  callerFeedback: { narrative: "Hi, it's Gary Henderson here. Thanks for explaining clearly." },
};

describe('FeedbackReport Component', () => {
  it('renders loading and error states cleanly', () => {
    const { rerender } = render(
      <FeedbackReport
        scenario={mockScenario}
        config={{}}
        transcript={[]}
        report={null}
        loading={true}
        error={null}
        onPracticeAgain={vi.fn()}
        onBackToScenarios={vi.fn()}
      />
    );
    expect(screen.getByText(/Generating developmental feedback/i)).toBeInTheDocument();

    rerender(
      <FeedbackReport
        scenario={mockScenario}
        config={{}}
        transcript={[]}
        report={null}
        loading={false}
        error="Network timeout"
        onPracticeAgain={vi.fn()}
        onBackToScenarios={vi.fn()}
      />
    );
    expect(screen.getByText('Network timeout')).toBeInTheDocument();
  });

  it('renders developmental feedback, SME QA panel, and action buttons', () => {
    const onPracticeAgain = vi.fn();
    const onBackToScenarios = vi.fn();
    render(
      <FeedbackReport
        scenario={mockScenario}
        config={{ ttsEngine: 'chatterbox' }}
        transcript={[{ role: 'user', text: 'Hello' }]}
        report={mockReport}
        loading={false}
        error={null}
        onPracticeAgain={onPracticeAgain}
        onBackToScenarios={onBackToScenarios}
      />
    );

    expect(screen.getByText('Calm and empathetic call handling.')).toBeInTheDocument();
    expect(screen.getByText(/Say Deduction from Earnings Order/)).toBeInTheDocument();
    expect(screen.getByText('Strong')).toBeInTheDocument();
    expect(screen.getByLabelText(/Feedback validation status/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Repeat this scenario' }));
    expect(onPracticeAgain).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Choose another scenario' }));
    expect(onBackToScenarios).toHaveBeenCalledTimes(1);
  });
});
