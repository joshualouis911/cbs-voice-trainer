# CBS Voice – TTS Product Selection Decision Log

As of 7 December 2026 · Author: Joshua Louis

> Exported from the live decision log in Claude Docs. That doc is the working copy; this file is the snapshot kept with the code.

To support 30 simultaneous calls and scale up and down with demand, Qwen3-TTS on an autoscaling SageMaker endpoint becomes the default caller voice, with Amazon Transcribe for speech recognition and Amazon Polly as the overflow and fallback voice. Chatterbox-Turbo and CosyVoice 3 stay on the single GPU host for development and small sessions. ElevenLabs is kept for demos only; Deepgram and Cartesia are not adopted. Cost is no longer a deciding factor. On 7 December, fixes to the voice server let one server carry 10 simultaneous calls with no unanswered turns, and two Polly cloned voices hosted in N. Virginia were added to the app as an agreed exception to the London rule (D10). All decisions are proposed and await Product Owner approval.

## Purpose and scope

This log records which text-to-speech (TTS) products the CBS Voice call-training simulator uses for the simulated caller, and why. It covers the caller's voice, and the speech-to-text and hosting choices that decide how many calls can run at once. The reply model (Claude Haiku 4.5 on Amazon Bedrock) is out of scope.

- **Environment:** GPU host cms-voice-gpu-dl (g5.2xlarge, NVIDIA A10G) in AWS eu-west-2 (London).
- **Evidence:** timing logs from live test calls on 3 December 2026; volume tests at 1 to 6 simultaneous calls and accuracy tests through the live service on 4 December 2026; volume, accent and cloned-voice tests on the fixed server on 7 December 2026 (see [the test approach](../testing/test-approach.md)).
- **Code:** joshualouis911/cbs-voice-trainer, pull requests #1 to #8, all merged.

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
| D10 | Polly cloned voices | Josh and Clone-Audio clones in the app, spoken in N. Virginia (us-east-1) as a residency exception | Proposed |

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
| **Amazon Polly** | **1.42 s** | Yes† | none |
| CosyVoice 3, streaming | 1.6–1.8 s | Yes | brief, at most 0.41 s |
| Deepgram Flux | 1.89 s | No | 5 of 6 turns |
| Qwen3-TTS, 3 Dec | 2.26 s | Yes | 4 of 21 turns |
| Qwen3-TTS, re-test 4 Dec | 2.49 s | Yes | none |
| Chatterbox-Turbo | about 2.5 s | Yes | none |
| CosyVoice 3, before streaming | 3.46 s | Yes | 2 of 10 turns |

\* ElevenLabs can clone on its own platform; only its stock TTS was tested. The Chatterbox figure is approximate.
† Polly clones work only in N. Virginia (D10, 7 December); they start as fast as its stock voices.

Source: `[TIMING]` logs on cms-voice-gpu-dl, 3 Dec 2026 12:49–21:00; CosyVoice streaming from 3 live test calls after the first-chunk fix; Qwen3-TTS re-test 4 Dec 2026.

ElevenLabs starts fastest but sends reply text outside the AWS account. Since 7 December Polly can also clone, so it is now the fastest cloning voice, though its clones work only in N. Virginia (D10). Of the clones that stay in London, streamed CosyVoice starts first, ahead of Chatterbox at about 2.5 s. Speech-to-text (246 ms) and the reply model's first sentence (524 ms) are the same for every engine.

**Simultaneous calls, 4 December.** A scripted volume test ran 1, 2, 3, 4 and 6 callers at once, 5 turns each. On one instance, Qwen3-TTS degraded most gently because it runs on its own SageMaker instance; the self-hosted engines queue for the shared GPU host.

| Voice + speech recognition | Calls per instance with the slowest 5% of replies under about 4 s | Slowest 5% of replies at 6 calls | Failed turns at 6 calls |
| --- | --- | --- | --- |
| Qwen3-TTS + Whisper | 3 to 4 | 7.7 s | 0 of 30 |
| Chatterbox-Turbo + Whisper | 3 | 10.0 s | 1 of 30 |
| CosyVoice 3 + Whisper | 1 | 16.4 s | 22 of 30 |

**Accuracy, 4 December.** Scripted caseworker lines were streamed through the live service, and each spoken reply was checked by an independent Whisper. After the 4 December text fixes, every voice except Qwen3-TTS and Deepgram (not rerun) was within 3% word errors: CosyVoice 0.4%, ElevenLabs 0.5%, Chatterbox and Polly 3.0%. For speech recognition, Amazon Transcribe made 0.7% word errors and Whisper 3.6%.

**Simultaneous calls, 7 December, on the fixed server.** Three server faults made the 4 December volume figures worse than the engines really are: one speech detector shared by every call, audio dropped while a turn was being transcribed, and the Transcribe SDK's network thread using a whole CPU core. With those fixed (pull request #8), the same scripted test, 5 turns per call, gave:

| Voice + speech recognition | Unanswered turns, 1 to 10 calls | Slowest 5% of replies at 4 calls | At 6 calls | At 10 calls |
| --- | --- | --- | --- | --- |
| Amazon Polly + Transcribe | 0 of 115 | 2.3 s | 2.5 s | 2.1 s |
| Qwen3-TTS (1 instance) + Transcribe | 5 of 115, all at 10 calls | 7.3 s | 8.3 s | 12.6 s |

Polly's waits stay flat because the voice is generated outside the server. One Qwen3-TTS instance gives clean calls, with the slowest 5% of replies under 5.3 s, up to 2 to 3 calls. Transcribe took about 0.17 s per turn at every level. The Chatterbox and CosyVoice figures above predate the fixes and have not been rerun.

**British accent and content, 7 December.** A 29-line British script (place names, Irish and Welsh names, UK money, date and postcode formats, and words that give away an American accent) was spoken through the live call path, then checked by Whisper and an accent classifier. Word errors were 3.9% for Amy and Brian, 4.2–4.8% for the Clone-Audio clone and 6.2–6.8% for the Josh clone, mostly how numbers were written out. Every voice said "Keighley" as "Cayley", and the Josh clone used some US forms such as "aluminum".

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
- **Consequences:** cloned voices work only in N. Virginia, with the issues below (D10). Testers found its stock voices too polished to pass as a member of the public on a phone call, so it is not suitable as the default. Neural voices are charged per character ($16 per million in London).
- **Cloned voices (retested 7 December):** Polly voice cloning (invite-only, launched November 2026) works for this account in N. Virginia (us-east-1) but not in London. Two clones made in N. Virginia on 7 December speak normally and are now in the app (D10). The London clone poc-custom-voice-001 (`vc-3a2a30efe7`, made 3 December) still refuses every request, with the same error: "This voice does not support the selected engine: generative". Testing the working clones showed these issues:
    - **Region:** only N. Virginia works, so a cloned voice's reply text leaves London, against the residency rule (agreed exception, D10). Each clone belongs to the account and region it was made in. Next step for London: raise `vc-3a2a30efe7` and its error with the AWS account team.
    - **Language and accent:** English clones are US English (en-US) only; there is no British English option. The clones keep the speaker's voice well (likeness 0.92 to 0.93, against 0.96 to 0.97 for the speaker compared with themselves) but slip into US forms: the Josh clone said "aluminum" and "spelled", and no respelling fixed "aluminum". The accent classifier labelled 45–59% of Josh clips and 90–100% of Clone-Audio clips as English.
    - **UK names and places:** clones misread them (Keighley as "Cayley"), so the server respells about 70 UK places, names, abbreviations and words for the US-region voices only. Keighley and schedule are confirmed fixed; most of the rest have not yet been checked by ear.
    - **Recordings:** each clone needs 10 seconds to 15 minutes of one consenting speaker; Polly recommends 2 to 10 minutes. Clone-Audio, from 35 seconds, scored slightly lower likeness than Josh, from 5 minutes 13 seconds.
    - **Emotion:** a clone keeps the delivery style of its recordings, and Polly takes no tone instructions like CosyVoice's, so an angry or distressed caller needs recordings made in that style.
    - **Consent and control:** the speaker's consent is declared to AWS when each clone is made. Polly watermarks cloned audio, and updates to Polly's model can change how a clone sounds over time. Adding tags when making a clone was refused, as the role lacks the tagging permission.
    - **Speed:** no penalty. Polly returns first audio from a clone in about 0.25 s, the same as its stock voices.
- **Update, 7 December:** Polly also becomes the overflow voice: if the Qwen3-TTS endpoint is at capacity, a call switches to Polly rather than failing. Polly's default limits allow up to 26 concurrent generative requests, or 18 neural; each reply takes under a second to generate but several seconds to play, so 30 callers fit with room to spare.
- **Update, 7 December (capacity):** on the fixed server, Polly + Transcribe answered every turn from 1 to 10 simultaneous calls, with the slowest 5% of replies at 2.1 to 2.6 s.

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
- **Rerun, 7 December (fixed server, with Transcribe):** one instance answered every turn up to 6 calls. The slowest 5% of replies were 4.0 s at 1 call, 5.3 s at 2, 7.3 s at 4 and 8.3 s at 6; at 10 calls, 5 of 50 turns went unanswered and the slowest 5% took 12.6 s. Sizing is unchanged at about 3 calls per instance, so about 10 instances for 30 calls. On the same server, Polly stayed under 2.6 s at 10 calls.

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
- **Update, 7 December:** the voice server's own limits are fixed. Each call now has its own speech detector, Transcribe runs over its WebSocket API, audio is kept while a turn is transcribed, and a turn that gets no reply within 20 s gets a short fallback line. One server carried 10 simultaneous calls with Polly and no unanswered turns; its busiest thread peaked at about 30% CPU. A 30-call test is still needed.

### D9: Amazon Transcribe for speech recognition, Whisper as fallback

- **Context:** Whisper large-v3 shares the GPU host with the voices, and its share of the work grows with every call.
- **Decision:** Amazon Transcribe streaming (eu-west-2, en-GB) as the default speech recognition. Whisper takes over a turn automatically if Transcribe fails. Silero still decides when the trainee starts and stops speaking, for both engines.
- **Rationale:** the most accurate on 4 December (0.7% word errors against Whisper's 3.6%), text ready 0.1 to 0.3 s after the trainee stops because it works while they speak, and no GPU load.
- **Consequences:** charged per second of audio streamed. Audio leaves the host for Amazon Transcribe in London, so the AWS AI-services opt-out must be confirmed for the account before use with DWP data. Tested so far only with clean synthetic voices; real recordings with regional accents are still to test.
- **Update, 7 December:** the server now talks to Transcribe over its WebSocket API (setting `TRANSCRIBE_CLIENT=ws`; the SDK remains as `TRANSCRIBE_CLIENT=sdk`). The SDK's network thread had used a whole CPU core under load. A side-by-side check gave the same text, and no turn fell back to Whisper in the 7 December tests. The request to raise the quota to 50 concurrent streams is still open with AWS.

### D10: Polly cloned voices from N. Virginia in the app

- **Context:** Polly voice cloning works for this account only in N. Virginia (us-east-1) so far; the London clone cannot speak (D3). Polly clones English only as US English (en-US).
- **Decision:** add two cloned voices, made on 7 December, to the app's Polly voice list: Josh (`vc-e785390338`, from josh-voice.wav, 5 min 13 s) and Clone-Audio (`vc-53716c4878`, from Clone-Audio.wav, 35 s). When either is chosen, the caller's reply text is sent to N. Virginia to be spoken; every other voice stays in London. Agreed by Joshua Louis on 7 December as an exception to the London residency rule.
- **Evidence:** likeness to the real speaker 0.93 (Josh) and 0.92 (Clone-Audio), against 0.97 and 0.96 for each speaker compared with themselves; Polly returns first audio in about 0.25 s. On the British script, word errors were 6.2–6.8% (Josh) and 4.2–4.8% (Clone-Audio), mostly number formatting. The accent classifier labelled 45–59% of Josh clips and 90–100% of Clone-Audio clips as English; it labels the real josh-voice recordings mostly as Indian English.
- **Consequences:** for these two voices only, the server respells UK place names, Irish, Welsh and Scottish names, some abbreviations and some US-pronounced words before speaking (for example Keighley as "Keethly", schedule as "shedjool"). "Aluminium" could not be fixed by respelling. Speaker consent was confirmed by Joshua Louis when the voices were made. The residency exception needs Product Owner and data protection sign-off before use with case-like content. A British listening test (27 clips) decides whether the clones are fit for scenarios.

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

- [ ] Product Owner approval of decisions D1 to D10
- [ ] Set up autoscaling and a scheduled scale-up on the Qwen3-TTS endpoint; test more voices and tones, and rerun its accuracy after the 4 December text fixes
- [ ] Re-record the emotions and british-accent-1 reference clips (failed the voice checker); british_male has a noisy background
- [ ] Record consent for every cloned voice of a real person
- [ ] Data protection impact assessment before ElevenLabs is used beyond demos
- [ ] Schedule the GPU host to start and stop with office hours
- [ ] Remove Deepgram from the engine list
- [ ] Get the London Polly cloned voice (`vc-3a2a30efe7`) working, so cloned voices can stay in London: console test, then AWS account team (clones in N. Virginia work)
- [ ] Build the call-handling-only mode of the voice server and run it in an Auto Scaling group behind CloudFront
- [ ] Raise the Transcribe concurrent-stream quota to about 50 (requested 7 December, open with AWS) and confirm the Bedrock quota covers 30 calls
- [ ] Run a 30-call load test on Qwen3-TTS + Transcribe; pass mark: slowest 5% of replies under 4 s and no failed turns
- [ ] Confirm the AWS AI-services opt-out for Transcribe and Polly
- [ ] Test Transcribe with real consented recordings in regional accents
- [ ] Run the British listening test (27 clips, 5 to 10 listeners) and decide whether the Josh and Clone-Audio clones are fit for scenarios
- [ ] Product Owner and data protection sign-off for speaking reply text in N. Virginia with the cloned voices (D10)
- [ ] Check the untested respellings for the cloned voices by ear and with accent_eval.py; drop any that make a voice worse
- [ ] Rerun the Chatterbox and CosyVoice volume tests on the fixed server

Revisit these decisions if any of the following happens:

- A cloning TTS model becomes available on Amazon Bedrock or SageMaker in eu-west-2 with first audio under 1.5 s.
- The 30-call load test misses its pass mark: the slowest 5% of replies over 4 s, or any failed turns.
- DWP approves third-party processing for ElevenLabs.
- The number of trainees who must train at once changes from 30.
