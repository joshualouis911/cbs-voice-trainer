import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import SimulatorWorkspace from '../../src/components/SimulatorWorkspace';

const mockScenario = {
  title: 'Unexpected wage deduction & hold escalation',
  caller: { name: 'Gary Henderson', tone: 'angry' },
  caseData: { ref: 'CMS-2024-0551908', payingParent: 'Gary Henderson', dob: '03-August-1984' },
  steps: [
    { id: 's1', label: 'De-escalate & acknowledge', hint: 'Acknowledge break time' },
    { id: 's2', label: 'Complete security', hint: 'Verify DOB and NI' },
  ],
};

const baseConfig = {
  interactionMode: 'voice',
  sttEngine: 'transcribe',
  ttsEngine: 'chatterbox',
  voiceKey: 'british_male',
  pollyVoiceId: 'Brian:generative',
  highPassEnabled: true,
};

describe('SimulatorWorkspace Component', () => {
  it('renders checklist counter from AI guidance, Hold/Resume, Settings drawer, and text fallback', () => {
    const sendTextTurn = vi.fn();
    const toggleHold = vi.fn();
    const onEndCall = vi.fn();

    render(
      <SimulatorWorkspace
        scenario={mockScenario}
        difficulty="challenging"
        config={baseConfig}
        voice={{
          connected: true,
          micActive: true,
          aiSpeaking: false,
          onHold: false,
          transcript: [{ role: 'user', text: 'Hello Mr Henderson' }],
          guidance: { completedIndices: [0], guidance: 'Ask for DOB now.' },
          error: null,
          sendTextTurn,
          toggleHold,
          flushPlayback: vi.fn(),
        }}
        onEndCall={onEndCall}
      />
    );

    // Checklist auto-ticked 1/2
    expect(screen.getByText('1 / 2')).toBeInTheDocument();
    expect(screen.getByText('Ask for DOB now.')).toBeInTheDocument();

    // Settings drawer toggles
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByText(/Active session settings:/i)).toBeInTheDocument();

    // Hold button triggers toggleHold
    fireEvent.click(screen.getByRole('button', { name: 'Put on hold' }));
    expect(toggleHold).toHaveBeenCalledTimes(1);

    // Text fallback submits turn
    fireEvent.change(screen.getByLabelText(/Text fallback/i), { target: { value: 'Can I confirm your DOB?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(sendTextTurn).toHaveBeenCalledWith('Can I confirm your DOB?');

    // End call passes transcript
    fireEvent.click(screen.getByRole('button', { name: /End call & get feedback/i }));
    expect(onEndCall).toHaveBeenCalledWith([{ role: 'user', text: 'Hello Mr Henderson' }]);
  });
});
