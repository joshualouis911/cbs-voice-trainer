# CBS Voice – TTS Product Selection Decision Log

As of 7 December 2026 · Author: Joshua Louis

> Exported from the live decision log in Claude Docs. That doc is the working copy; this file is the snapshot kept with the code.

To support 30 simultaneous calls and scale up and down with demand, Qwen3-TTS on an autoscaling SageMaker endpoint becomes the default caller voice, with Amazon Transcribe for speech recognition and Amazon Polly as the overflow and fallback voice. Chatterbox-Turbo and CosyVoice 3 stay on the single GPU host for development and small sessions. ElevenLabs is kept for demos only; Deepgram and Cartesia are not adopted. Cost is no longer a deciding factor. All decisions are proposed and await Product Owner approval.

## Purpose and scope

This log records which text-to-speech (TTS) products the CBS Voice call-training simulator uses for the simulated caller, and why. It covers the caller's voice, and the speech-to-text and hosting choices that decide how many calls can run at once. The reply model (Claude Haiku 4.5 on Amazon Bedrock) is out of scope.

- **Environment:** GPU host cms-voice-gpu-dl (g5.2xlarge, NVIDIA A10G) in AWS eu-west-2 (London).
- **Evidence:** timing logs from live test calls on 3 December 2026; volume tests at 1 to 6 simultaneous calls and accuracy tests through the live service on 4 December 2026 (see [the test approach](../testing/test-approach.md)).
- **Code:** joshualouis911/cbs-voice-trainer, pull requests #1 to #3 (merged) and #4 to #6 (open).

## Decision summary

| ID | Decision | Outcome | Status |
| --- | --- | --- | --- |
| D1 | Default caller voice | Qwen3-TTS at scale (D6); Chatterbox-Turbo on the single GPU host for development and small sessions | Proposed |
| D2 | Voice for emotionally demanding scenarios | CosyVoice 3, self-hosted, streaming; one call at a time per host | Proposed |
| D3 | Managed fallback and overflow voice | Amazon Polly, eu-west-2 | Proposed |
| D4 | ElevenLabs | Demos only, not for training data | Proposed |
| D5 | Deepgram Flux | Not adopted | Proposed |
| D6 | Qwen3-TTS on SageMaker | Adopted as the default voice at scale, on an autoscaling endpoint | Proposed |
| D7 | Cartesia on SageMaker | Not adopted: cannot clone voices | Proposed |
| D8 | Hosting model | Scales with demand to 30 simultaneous calls; single GPU host kept for development | Proposed |
| D9 | Speech recognition | Amazon Transcribe streaming, with Whisper as fallback | Proposed |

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

**Simultaneous calls, 4 December.** A scripted volume test ran 1, 2, 3, 4 and 6 callers at once, 5 turns each. On one instance, Qwen3-TTS degraded most gently because it runs on its own SageMaker instance; the self-hosted engines queue for the shared GPU host.

| Voice + speech recognition | Calls per instance with the slowest 5% of replies under about 4 s | Slowest 5% of replies at 6 calls | Failed turns at 6 calls |
| --- | --- | --- | --- |
| Qwen3-TTS + Whisper | 3 to 4 | 7.7 s | 0 of 30 |
| Chatterbox-Turbo + Whisper | 3 | 10.0 s | 1 of 30 |
| CosyVoice 3 + Whisper | 1 | 16.4 s | 22 of 30 |

**Accuracy, 4 December.** Scripted caseworker lines were streamed through the live service, and each spoken reply was checked by an independent Whisper. After the 4 December text fixes, every voice except Qwen3-TTS and Deepgram (not rerun) was within 3% word errors: CosyVoice 0.4%, ElevenLabs 0.5%, Chatterbox and Polly 3.0%. For speech recognition, Amazon Transcribe made 0.7% word errors and Whisper 3.6%.

## Decision records

### D1: Default caller voice is Chatterbox-Turbo

- **Context:** most scenarios need a believable, cloned caller voice with steady turn-taking.
- **Options:** Chatterbox-Turbo, CosyVoice 3, Qwen3-TTS (all cloning); Polly, ElevenLabs, Deepgram (stock voices).
- **Decision:** Chatterbox-Turbo, self-hosted on the GPU host.
- **Rationale:** clones from a short clip, keeps all data in eu-west-2, has no per-character charge, and showed no mid-reply pauses. Caching each voice's conditioning made it faster than real time.
- **Consequences:** first audio arrives in about 2.5 s, slower than the cloud options. Emotion is set by exaggeration and guidance settings rather than spoken instructions.
- **Update, 7 December:** at the target of 30 simultaneous calls, Chatterbox would need about 11 GPU hosts and a router to keep each call on one host. Qwen3-TTS on an autoscaling endpoint takes over as the default voice at scale (D6). Chatterbox stays the voice on the single GPU host for development and small sessions.

### D2: CosyVoice 3 for emotionally demanding scenarios

- **Context:** distressed or angry callers need clearer emotion than Chatterbox gives.
- **Decision:** CosyVoice 3 in its own container on the same host, chosen per session, with streamed audio.
- **Rationale:** follows spoken tone instructions (distressed, angry, frustrated) and clones from the same clips. Streaming plus a fix to its first audio chunk cut first audio from 2.0 to 4.15 s down to 1.6 to 1.8 s on live calls, with pauses of 0.41 s at most.
- **Consequences:** quality depends on the reference clip. The voice checker (`tools/voice_qc.py`) failed 2 of 7 current clips (emotions, british-accent-1) for noise or too little speech; these should be re-recorded.
- **Update, 7 December:** CosyVoice handles only one call at a time at good speed; with 6 callers, 22 of 30 turns failed. It stays for emotionally demanding scenarios on the single GPU host but is not part of the scaled setup. The words it appeared to drop were caused by a server rule, fixed on 4 December; its word error rate is now 0.4%.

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
- **Update, 7 December:** Polly also becomes the overflow voice: if the Qwen3-TTS endpoint is at capacity, a call switches to Polly rather than failing. Polly's default limits allow up to 26 concurrent generative requests, or 18 neural; each reply takes under a second to generate but several seconds to play, so 30 callers fit with room to spare.

### D4: ElevenLabs for demos only

- **Context:** an ElevenLabs account was already configured on the Voice-Trainer-Restored instance.
- **Decision:** available as an engine for demonstrations; not used for training sessions with case-like content.
- **Rationale:** the fastest and most natural option tested (1.05 s median first audio, no pauses). But reply text is sent to a third-party service outside the AWS account, and its data residency has not been assessed.
- **Consequences:** the API key is held in SSM Parameter Store (encrypted). Using it beyond demos needs a data protection impact assessment and DWP approval.

### D5: Deepgram Flux not adopted

- **Decision:** not adopted; can be removed from the engine list.
- **Rationale:** although it uses an EU endpoint, it paused mid-reply in 5 of 6 test turns (1.89 s median first audio), cannot clone, and adds another third-party key.

### D6: Qwen3-TTS on an autoscaling SageMaker endpoint is the default voice at scale

- **Context:** a JumpStart model that clones voices, run on its own SageMaker endpoint (ml.g6.4xlarge) inside the account in eu-west-2.
- **First test, 3 December:** 2.26 s median first audio, with pauses inside 4 of 21 replies.
- **Re-test, 4 December:** testers judged the voice good. Across 5 replies, median first audio was 2.49 s (range 2.11 to 3.42 s), with no pauses inside any reply. It generated speech in about half its playing time.
- **Volume test, 4 December:** one instance served up to 6 simultaneous calls with no failed turns. The slowest 5% of replies stayed at about 4 s up to 3 calls, then rose to 6.0 s at 4 calls and 7.7 s at 6. It was the only voice that slowed without failing.
- **Decision:** adopt Qwen3-TTS as the default caller voice for training at scale. Run it on a SageMaker endpoint that autoscales at about 3 calls per instance, from 1 instance up to about 12; 30 simultaneous calls need about 9 or 10. Cost is no longer a deciding factor (7 December).
- **Consequences:** first audio is close to Chatterbox (about 2.5 s) and slower than streamed CosyVoice (1.6 to 1.8 s). The re-test is a small sample of one voice (Clone-Audio, frustrated tone), so a wider test with more voices and tones should come before adoption. The endpoint is deleted after testing; the model and configuration are kept so it can be restarted in about 12 minutes.
- **Scaling:** a new instance took about 11 minutes to start on 4 December, so autoscaling alone cannot absorb a sudden rush. Add a scheduled scale-up about 15 minutes before booked training sessions, with autoscaling for the rest. Polly takes over a call's voice if the endpoint is at capacity (D3). Its accuracy must be rerun after the 4 December text fixes; its last figure, 2.8% word errors, predates them.

### D7: Cartesia on SageMaker not adopted

- **Decision:** not adopted.
- **Rationale:** the SageMaker-hosted version does not support voice cloning, which is a must-have (criterion 2).

### D8: Hosting that scales with demand, up to 30 simultaneous calls

- **Context:** the service must support 30 simultaneous calls and scale up and down with demand (7 December). The 4 December volume test showed one GPU host gives about 3 good-quality calls on Chatterbox and 1 on CosyVoice, because calls queue for the voice engine; the GPU was only 35 to 43% busy.
- **Decision:** split the service into parts that each scale on their own, all in eu-west-2:
    - Voice: Qwen3-TTS on an autoscaling SageMaker endpoint (D6), with Polly for overflow (D3).
    - Speech recognition: Amazon Transcribe streaming (D9).
    - Call handling (Silero turn-taking and connections): the voice server in a slimmed-down mode without its own GPU models, in an Auto Scaling group behind the existing CloudFront, scaled on active calls. Each call stays on one server for its duration.
    - The single GPU host stays for development and small sessions with Chatterbox and CosyVoice.
- **Rationale:** each part grows and shrinks with demand, nothing queues for one shared GPU, and audio and text stay inside the AWS account in London.
- **Consequences:** needs a call-handling mode in the voice server, a scaling metric for active calls, SageMaker autoscaling and scheduled scaling, and a Transcribe concurrent-stream quota of about 50. Not yet proven: a 30-call load test must pass before go-live.

### D9: Amazon Transcribe for speech recognition, Whisper as fallback

- **Context:** Whisper large-v3 shares the GPU host with the voices, and its share of the work grows with every call.
- **Decision:** Amazon Transcribe streaming (eu-west-2, en-GB) as the default speech recognition. Whisper takes over a turn automatically if Transcribe fails. Silero still decides when the trainee starts and stops speaking, for both engines.
- **Rationale:** the most accurate on 4 December (0.7% word errors against Whisper's 3.6%), text ready 0.1 to 0.3 s after the trainee stops because it works while they speak, and no GPU load.
- **Consequences:** charged per second of audio streamed. Audio leaves the host for Amazon Transcribe in London, so the AWS AI-services opt-out must be confirmed for the account before use with DWP data. Tested so far only with clean synthetic voices; real recordings with regional accents are still to test.

## Running cost

Cost is not a deciding factor for the scaled setup (7 December); capacity and the ability to scale are. At 30 simultaneous calls, about 9 or 10 Qwen3-TTS instances run at $2.10 an hour each, about $19 to $21 an hour while all 30 are in use, falling back to one instance when training stops. The single GPU host and its costs below stay for development.

| Item | Always on (per month) | Office hours (per month) |
| --- | --- | --- |
| Recommended: GPU host (g5.2xlarge at $1.54/h) with storage and supporting services | about $1,200 | about $410 |
| Qwen3-TTS, per instance (ml.g6.4xlarge at $2.10/h); about 9 or 10 instances at 30 calls | about $1,533 | about $462 |
| Pay per use: Amazon Polly neural voices | $16 per million characters | same |

AWS on-demand prices for eu-west-2 (London), estimated on 3 December 2026. ElevenLabs and Deepgram are billed on their own subscription plans and are not included.

Amazon Transcribe streaming and the call-handling servers are charged by use and have not yet been costed.

## Open items and review triggers

- [ ] Product Owner approval of decisions D1 to D9
- [ ] Set up autoscaling and a scheduled scale-up on the Qwen3-TTS endpoint; test more voices and tones, and rerun its accuracy after the 4 December text fixes
- [ ] Re-record the emotions and british-accent-1 reference clips (failed the voice checker); british_male has a noisy background
- [ ] Record consent for every cloned voice of a real person
- [ ] Data protection impact assessment before ElevenLabs is used beyond demos
- [ ] Schedule the GPU host to start and stop with office hours
- [ ] Remove Deepgram from the engine list
- [ ] Get the Polly cloned voice (`vc-3a2a30efe7`) working: console test, then AWS account team
- [ ] Build the call-handling-only mode of the voice server and run it in an Auto Scaling group behind CloudFront
- [ ] Raise the Transcribe concurrent-stream quota to about 50 and confirm the Bedrock quota covers 30 calls
- [ ] Run a 30-call load test on Qwen3-TTS + Transcribe; pass mark: slowest 5% of replies under 4 s and no failed turns
- [ ] Confirm the AWS AI-services opt-out for Transcribe and Polly
- [ ] Test Transcribe with real consented recordings in regional accents

Revisit these decisions if any of the following happens:

- A cloning TTS model becomes available on Amazon Bedrock or SageMaker in eu-west-2 with first audio under 1.5 s.
- The 30-call load test misses its pass mark: the slowest 5% of replies over 4 s, or any failed turns.
- DWP approves third-party processing for ElevenLabs.
- The number of trainees who must train at once changes from 30.
