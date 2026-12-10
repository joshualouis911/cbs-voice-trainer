import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ScenarioSelect from '../../src/components/ScenarioSelect';

const mockScenarios = [
  {
    id: 'cms-angry-deo-and-hold',
    title: 'Unexpected wage deduction & hold escalation',
    desc: 'Paying parent discovers DEO on payslip',
    caller: { name: 'Gary Henderson', tone: 'angry', voiceKey: 'british_male' },
    steps: [{ label: 'De-escalate' }, { label: 'Verify identity' }],
  },
];

const mockConfig = {
  interactionMode: 'voice',
  sttEngine: 'transcribe',
  ttsEngine: 'chatterbox',
  voiceKey: 'british_male',
  pollyVoiceId: 'Brian:generative',
  highPassEnabled: true,
};

describe('ScenarioSelect Component', () => {
  it('renders scenario title, caller, briefing steps, and triggers onStartCall', () => {
    const onStartCall = vi.fn();
    render(
      <ScenarioSelect
        scenarios={mockScenarios}
        selectedIdx={0}
        onSelectIdx={vi.fn()}
        difficulty="standard"
        onChangeDifficulty={vi.fn()}
        voiceHealth={{ tts_engines: { chatterbox: true, polly: true }, stt_engines: { transcribe: true } }}
        config={mockConfig}
        onChangeConfig={vi.fn()}
        onStartCall={onStartCall}
      />
    );

    expect(screen.getByText('Unexpected wage deduction & hold escalation')).toBeInTheDocument();
    expect(screen.getByText(/Gary Henderson/)).toBeInTheDocument();
    expect(screen.getByText('De-escalate')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Start simulated call/i }));
    expect(onStartCall).toHaveBeenCalledWith(mockScenarios[0]);
  });

  it('toggles 100 Hz High-Pass Filter and Text / Assistive Mode', () => {
    const onChangeConfig = vi.fn();
    render(
      <ScenarioSelect
        scenarios={mockScenarios}
        selectedIdx={0}
        onSelectIdx={vi.fn()}
        difficulty="standard"
        onChangeDifficulty={vi.fn()}
        voiceHealth={null}
        config={mockConfig}
        onChangeConfig={onChangeConfig}
        onStartCall={vi.fn()}
      />
    );

    fireEvent.click(screen.getByLabelText(/Enable 100 Hz High-Pass Filter/i));
    expect(onChangeConfig).toHaveBeenCalledWith({ ...mockConfig, highPassEnabled: false });

    fireEvent.change(screen.getByLabelText(/Interaction mode/i), { target: { value: 'text-only' } });
    expect(onChangeConfig).toHaveBeenCalledWith({ ...mockConfig, interactionMode: 'text-only' });
  });
});
