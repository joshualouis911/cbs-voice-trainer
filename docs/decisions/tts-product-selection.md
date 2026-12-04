# CBS Voice – TTS Product Selection Decision Log

As of 4 December 2026 · Author: Joshua Louis

> Exported from the live decision log in Claude Docs. That doc is the working copy; this file is the snapshot kept with the code.

Chatterbox-Turbo stays the default caller voice, with CosyVoice 3 for emotionally demanding scenarios and Amazon Polly as the managed fallback. ElevenLabs is kept for demos only; Deepgram and Cartesia are not adopted. Qwen3-TTS passed its 4 December re-test on quality, so its adoption now turns on the cost of a second GPU. All decisions are proposed and await Product Owner approval.

## Purpose and scope

This log records which text-to-speech (TTS) products the CBS Voice call-training simulator uses for the simulated caller, and why. It covers the caller's voice only: speech-to-text (Whisper large-v3) and the reply model (Claude Haiku 4.5 on Amazon Bedrock) are out of scope.

- **Environment:** GPU host cms-voice-gpu-dl (g5.2xlarge, NVIDIA A10G) in AWS eu-west-2 (London).
- **Evidence:** timing logs from live test calls on 3 December 2026 (12:49 to 21:00), plus follow-up CosyVoice streaming tests that evening and a Qwen3-TTS re-test on 4 December.
- **Code:** joshualouis911/cbs-voice-trainer, pull requests #1 to #3 (merged).

## Decision summary

| ID | Decision | Outcome | Status |
| --- | --- | --- | --- |
| D1 | Default caller voice | Chatterbox-Turbo, self-hosted | Proposed |
| D2 | Voice for emotionally demanding scenarios | CosyVoice 3, self-hosted, streaming | Proposed |
| D3 | Managed fallback voice | Amazon Polly, eu-west-2 | Proposed |
| D4 | ElevenLabs | Demos only, not for training data | Proposed |
| D5 | Deepgram Flux | Not adopted | Proposed |
| D6 | Qwen3-TTS on SageMaker | Re-test passed on quality; adoption depends on cost | Under review |
| D7 | Cartesia on SageMaker | Not adopted: cannot clone voices | Proposed |
| D8 | Hosting model | One self-hosted GPU in eu-west-2, run in office hours | Proposed |

## Evaluation criteria

Each product was judged on six criteria, in this order of weight.

1. **Data residency:** text and audio stay in eu-west-2, or inside the AWS account, in line with the AI Factory's London residency rule.
2. **Voice cloning:** can reproduce a specific caller from a 10 to 15 second reference clip, so scenarios can use distinct, consented voices.
3. **Responsiveness:** time from the end of the reply text to the first audio heard (time to first audio, TTFA), and pauses inside a reply.
4. **Realism for phone training:** sounds like a member of the public on a phone call, and can show emotion (distressed, angry, frustrated).
5. **Running cost:** fixed hosting cost, plus any charge per character or per hour.
6. **Operational risk:** third-party dependency, keys to manage, and how it fails (every engine falls back to Chatterbox on error).

## Measured results

Median time from reply text to first audio, from live test calls on 3–4 December 2026, sorted fastest first.

| Engine | Time to first audio | Clones voices | Mid-reply pauses |
| --- | --- | --- | --- |
| ElevenLabs | 1.05 s | No* | none |
| Amazon Polly | 1.42 s | No | none |
| **CosyVoice 3, streaming** | **1.6–1.8 s** | Yes | brief, at most 0.41 s |
| Deepgram Flux | 1.89 s | No | 5 of 6 turns |
| Qwen3-TTS, 3 Dec | 2.26 s | Yes | 4 of 21 turns |
| Qwen3-TTS, re-test 4 Dec | 2.49 s | Yes | none |
| Chatterbox-Turbo | about 2.5 s | Yes | none |
| CosyVoice 3, before streaming | 3.46 s | Yes | 2 of 10 turns |

\* ElevenLabs can clone on its own platform; only its stock TTS was tested. The Chatterbox figure is approximate.

Source: `[TIMING]` logs on cms-voice-gpu-dl, 3 Dec 2026 12:49–21:00; CosyVoice streaming from 3 live test calls after the first-chunk fix; Qwen3-TTS re-test 4 Dec 2026.

The cloud voices start fastest but cannot clone a caller or keep data in the AWS account. Among the cloning engines, streamed CosyVoice now starts first, ahead of Chatterbox at about 2.5 s. Speech-to-text (246 ms) and the reply model's first sentence (524 ms) are the same for every engine.

## Decision records

### D1: Default caller voice is Chatterbox-Turbo

- **Context:** most scenarios need a believable, cloned caller voice with steady turn-taking.
- **Options:** Chatterbox-Turbo, CosyVoice 3, Qwen3-TTS (all cloning); Polly, ElevenLabs, Deepgram (stock voices).
- **Decision:** Chatterbox-Turbo, self-hosted on the GPU host.
- **Rationale:** clones from a short clip, keeps all data in eu-west-2, has no per-character charge, and showed no mid-reply pauses. Caching each voice's conditioning made it faster than real time.
- **Consequences:** first audio arrives in about 2.5 s, slower than the cloud options. Emotion is set by exaggeration and guidance settings rather than spoken instructions.

### D2: CosyVoice 3 for emotionally demanding scenarios

- **Context:** distressed or angry callers need clearer emotion than Chatterbox gives.
- **Decision:** CosyVoice 3 in its own container on the same host, chosen per session, with streamed audio.
- **Rationale:** follows spoken tone instructions (distressed, angry, frustrated) and clones from the same clips. Streaming plus a fix to its first audio chunk cut first audio from 2.0 to 4.15 s down to 1.6 to 1.8 s on live calls, with pauses of 0.41 s at most.
- **Consequences:** quality depends on the reference clip. The voice checker (`tools/voice_qc.py`) failed 2 of 7 current clips (emotions, british-accent-1) for noise or too little speech; these should be re-recorded.

### D3: Amazon Polly as the managed fallback

- **Context:** a fallback is needed if the GPU host or its models are unavailable.
- **Decision:** Amazon Polly in eu-west-2, as a selectable engine.
- **Rationale:** stays inside the AWS account in London, needs no keys, and was fast (1.42 s median first audio, no pauses).
- **Consequences:** no cloning in use today. Testers found its stock voices too polished to pass as a member of the public on a phone call, so it is not suitable as the default. Neural voices are charged per character ($16 per million in London).
- **Cloned voice could not be used (tested 4 December):** Polly added voice cloning, invite-only, in November 2026. The account holds one cloned voice, poc-custom-voice-001 (voice ID `vc-3a2a30efe7`), created in eu-west-2 on 3 December from one MP3 recording. Polly reports it as active and generative-only, yet refuses every request to speak with it: "This voice does not support the selected engine: generative".
    - Tried: every engine, PCM and MP3 output, plain text and SSML, real-time and batch-to-S3 synthesis, from both the AWS connector and the GPU host's own role. All refused the same way.
    - The requests match AWS's documented example, so the cause looks service-side or a preview-access gap, not our code.
    - Next step: try Listen on the voice in the Polly console; if that also fails, raise it with the AWS account team, quoting the voice ID and the error.
    - Limits even once it works: cloned voices speak US English (en-US), not British English, so a British caller would sound American; and Polly has no tone instructions like CosyVoice's.

### D4: ElevenLabs for demos only

- **Context:** an ElevenLabs account was already configured on the Voice-Trainer-Restored instance.
- **Decision:** available as an engine for demonstrations; not used for training sessions with case-like content.
- **Rationale:** the fastest and most natural option tested (1.05 s median first audio, no pauses). But reply text is sent to a third-party service outside the AWS account, and its data residency has not been assessed.
- **Consequences:** the API key is held in SSM Parameter Store (encrypted). Using it beyond demos needs a data protection impact assessment and DWP approval.

### D5: Deepgram Flux not adopted

- **Decision:** not adopted; can be removed from the engine list.
- **Rationale:** although it uses an EU endpoint, it paused mid-reply in 5 of 6 test turns (1.89 s median first audio), cannot clone, and adds another third-party key.

### D6: Qwen3-TTS on SageMaker passed its re-test; adoption depends on cost

- **Context:** a JumpStart model that clones voices, run on its own SageMaker endpoint (ml.g6.4xlarge) inside the account in eu-west-2.
- **First test, 3 December:** 2.26 s median first audio, with pauses inside 4 of 21 replies.
- **Re-test, 4 December:** testers judged the voice good. Across 5 replies, median first audio was 2.49 s (range 2.11 to 3.42 s), with no pauses inside any reply. It generated speech in about half its playing time.
- **Decision:** quality is now acceptable for cloned callers. Whether to adopt it is a cost decision, because it needs a second GPU at $2.10 an hour: about $1,533 a month if always on, or about $462 in office hours.
- **Consequences:** first audio is close to Chatterbox (about 2.5 s) and slower than streamed CosyVoice (1.6 to 1.8 s). The re-test is a small sample of one voice (Clone-Audio, frustrated tone), so a wider test with more voices and tones should come before adoption. The endpoint is deleted after testing; the model and configuration are kept so it can be restarted in about 12 minutes.

### D7: Cartesia on SageMaker not adopted

- **Decision:** not adopted.
- **Rationale:** the SageMaker-hosted version does not support voice cloning, which is a must-have (criterion 2).

### D8: Hosting on one self-hosted GPU in eu-west-2

- **Decision:** keep speech-to-text, Chatterbox and CosyVoice together on the single g5.2xlarge host, and run it in office hours only.
- **Rationale:** one GPU carries every self-hosted model with headroom, and keeps all audio in London.
- **Consequences:** office-hours start and stop is not yet scheduled; until it is, the host runs around the clock (see Running cost).

## Running cost

The recommended setup costs about $1,200 a month if left on around the clock, or about $410 a month in office hours. Adding Qwen3-TTS would roughly double or more than double that.

| Item | Always on (per month) | Office hours (per month) |
| --- | --- | --- |
| Recommended: GPU host (g5.2xlarge at $1.54/h) with storage and supporting services | about $1,200 | about $410 |
| Add-on if adopted: Qwen3-TTS endpoint (ml.g6.4xlarge at $2.10/h) | about $1,533 | about $462 |
| Pay per use: Amazon Polly neural voices | $16 per million characters | same |

AWS on-demand prices for eu-west-2 (London), estimated on 3 December 2026. ElevenLabs and Deepgram are billed on their own subscription plans and are not included.

## Open items and review triggers

- [ ] Product Owner approval of decisions D1 to D8
- [ ] Decide whether Qwen3-TTS justifies a second GPU; test more voices and tones first, and delete the endpoint when testing ends
- [ ] Re-record the emotions and british-accent-1 reference clips (failed the voice checker); british_male has a noisy background
- [ ] Record consent for every cloned voice of a real person
- [ ] Data protection impact assessment before ElevenLabs is used beyond demos
- [ ] Schedule the GPU host to start and stop with office hours
- [ ] Remove Deepgram from the engine list
- [ ] Get the Polly cloned voice (`vc-3a2a30efe7`) working: console test, then AWS account team

Revisit these decisions if any of the following happens:

- A cloning TTS model becomes available on Amazon Bedrock or SageMaker in eu-west-2 with first audio under 1.5 s.
- The Qwen3-TTS re-test beats Chatterbox: median first audio under 2 s with no mid-reply pauses.
- DWP approves third-party processing for ElevenLabs.
- Hosting or per-character prices change by more than 20%.
