# CBS Voice Training – Lessons Learnt

As of 8 December 2026 · Author: Joshua Louis

> Exported from the live log in Claude Docs. That doc is the working copy; this file is the snapshot kept with the code. Related: [decision log](../decisions/tts-product-selection.md), [test approach](../testing/test-approach.md).

Most of what made the caller feel wrong was timing and turn-taking, not voice quality or the AI's words. This log covers the CBS Voice training simulator work from 3 to 7 December 2026: adding six voice engines, two speech-recognition options and streaming (3 to 4 December), then volume testing, fixes for simultaneous calls, Polly cloned voices and British accent testing (7 December).

## Summary

1. **Measure before tuning.** Adding per-turn timing logs on day one turned vague complaints ("gaps", "slow") into specific causes, and made every later product comparison objective.
2. **Turn-taking needs as much design as the voice.** Echo, eager end-of-turn detection and dropped speech caused more bad calls than any engine. Each needed its own fix, and headphones remain the simplest safeguard.
3. **Clone quality is set by the reference clip.** A clean 10 to 15 seconds matters more than the engine; two of seven voices failed a basic quality check.
4. **Test the fallback and edge paths, not just the happy path.** The post-call feedback played as static for every voice, because the response format was never checked end to end.
5. **Cost, residency and access decide product choices as much as quality.** Qwen3-TTS sounded good but needs a second GPU; ElevenLabs was fastest but sends data outside AWS; Polly cloning works only in N. Virginia, so using it needed an agreed residency exception.
6. **Test with several calls at once early.** Every fault that left turns unanswered on 7 December was invisible with one call and showed up at 2 calls or more. Once fixed, the same server went from hanging at 6 calls to answering every turn at 10.
7. **A cloned voice is only as British as its language model.** Polly clones keep the speaker's voice but speak US English. Respellings fix names and places, but not every word, so a listening test with British listeners is still needed.

## Issue log

Every problem found during testing, newest first.

| Date | Issue | Root cause | Fix | Lesson |
| --- | --- | --- | --- | --- |
| 7 Dec | Turns went unanswered once 2 or more calls ran | One speech detector was shared by every call. It keeps memory between audio slices, so calls corrupted each other's pause detection | A separate copy of the detector for each call | Check whether a model keeps state before sharing it between users |
| 7 Dec | Calls slowed and hung from 6 calls with Transcribe | The Transcribe SDK's network thread used a whole CPU core | Talk to Transcribe over its WebSocket API; CPU fell to about 30% at 10 calls | Profile the server under load, not just the models; a client library can be the bottleneck |
| 7 Dec | Short answers such as "OK," were lost or answered on their own | Audio was dropped while a turn was being transcribed, and a quick reply could erase the caller's short answer | Keep listening during transcription; hold short pieces for the rest of the sentence; a 20 s fallback line so a call never goes silent | Every turn needs a guaranteed answer, even when something upstream fails |
| 7 Dec | Polly said "long pause" aloud | The reply model wrote a stage direction without brackets or asterisks | Strip bare directions as well as bracketed ones | Prompts reduce bad output but do not stop it; clean the text before speech |
| 7 Dec | Cloned voices said Keighley as "Cayley" and used US forms such as "aluminum" | Polly clones English only as US English | Respell about 70 UK words for the US-region voices only; "aluminium" could not be fixed | Test accent and content with a British script, not just likeness |
| 7 Dec | A respelling made a word worse: "shed-yool" was heard as "shady hole" | Respellings were checked by transcript, not by ear | Tried variants and switched to "shedjool" | Listen to every pronunciation fix before keeping it |
| 7 Dec | Polly clone from London still refused | Cloning works for this account only in N. Virginia | Two clones made in N. Virginia and added to the app as an agreed residency exception (D10) | Try a new feature in another region before ruling it out, then agree the residency exception explicitly |
| 4 Dec | Caller talked over a caseworker who paused mid-thought | A 0.6 s pause ended the turn, and the microphone was ignored while the reply was being generated | Wait 1 s after short phrases; keep listening during generation; join speech that resumes within 3 s into the same turn | Design turn-taking for how people really speak, including pauses |
| 4 Dec | Session ran on Whisper although Transcribe was chosen | Browser was still running an old copy of the app | Hard refresh | Show the app version on screen so testers can confirm they have the latest |
| 4 Dec | Amazon Transcribe took 2.5 s on a 10 s clip | The whole recording was sent after the caseworker stopped | Stream audio to Transcribe while they speak: 120 to 150 ms after they stop | Use streaming services as streams |
| 4 Dec | Polly cloned voice could not be used | Polly refuses the voice despite it being active; likely preview access | Still open for London; clones made in N. Virginia work (7 Dec) | Check access to a preview feature before planning around it |
| 3 Dec | Caller answered its own voice | Streamed audio plays after the server has sent it; the server listened again too early and heard the tail | Listen only after estimated playback end, and drop transcripts that match the caller's last reply | Track what the user hears, not what the server has sent |
| 3 Dec | Years read as "one thousand seventy-eight" | Engines read four digits as a quantity | Rewrite years and dates into words before any engine | Normalise text once, ahead of every engine |
| 3 Dec | Static noise after every session | Feedback endpoint returned JSON; the browser played it as raw audio | Return audio bytes | Test every path end to end, including the end-of-call feedback |
| 3 Dec | Caller stopped after "Yeah," | Interruption detection fired on speaker echo after 0.13 s | Need 0.26 s of confident speech, ignored for the first 0.8 s of a reply | Tune interruption thresholds with speakers, not just headphones |
| 3 Dec | CosyVoice took 2 to 4 s to start speaking | It generated whole sentences, and its streaming chunk size never reset between requests | Stream audio; reset the chunk size per request: 1.6 to 1.8 s | Read the model's source when behaviour drifts across requests |
| 3 Dec | Pauses inside replies | Long text chunks, and Chatterbox recomputing each voice on every sentence | Ramped chunk sizes; cache each voice's conditioning | Per-turn timing logs show where the time goes |
| 3 Dec | Qwen3-TTS endpoint would not start | GPU memory set too high (0.85), then an IAM permissions boundary | Memory 0.45; boundary removed by the account owner | Check quotas and IAM boundaries before a managed-model trial |
| 3 Dec | Hand-copied patches introduced one-character errors | Large encoded patches retyped by hand | Checksum before and after every deploy, with automatic restore on mismatch | Never trust a deploy without verifying the result |

## Lessons by theme

### Latency

- The caseworker feels the time from finishing speaking to hearing the caller, not total processing time. Speech recognition (0.05 to 0.45 s) and the reply model's first sentence (about 0.5 s) were never the problem; the voice engine's first audio was.
- Streaming audio as it is generated is the biggest single gain. CosyVoice went from 2 to 4 s to under 2 s once it streamed and its chunk size was fixed.
- Cloud voices start fastest (ElevenLabs 1.05 s, Polly 1.42 s), but speed alone does not decide: ElevenLabs sends data outside the account, and Polly clones only in N. Virginia.

### Turn-taking and echo

- Three settings interact: how long a pause ends a turn, how much speech counts as an interruption, and when the server starts listening again. Changing one without the others moved the problem rather than fixing it.
- Laptop speakers feed the caller's voice back into the microphone. Each echo fix helps, but headphones remove the problem completely and should be the default for training.
- People pause and carry on. Joining a resumed sentence into the same turn worked better than any single timing value.

### Simultaneous calls

- Single-call tests hid every concurrency fault. Load-test at 2, 4, 6 and 10 calls after any change to turn-taking or speech recognition.
- Shared models need checking for hidden state. The speech detector remembers recent audio, so one shared copy let calls interfere; a copy per call costs almost nothing.
- The bottleneck was not always the GPU. On 7 December it was a CPU thread in the Transcribe client; on 4 December, calls queued for the voice engine while the GPU was under half busy.
- Polly + Transcribe needs no GPU for speech, so it scales most easily: every turn answered at 10 calls, with the slowest 5% of replies under 2.6 s. One Qwen3-TTS instance handles about 3 calls.

### Voice quality

- The reference recording sets the ceiling. Noise, long silences or too little speech in the first 10 to 15 seconds give a slow or unnatural clone on every engine.
- An automatic check (noise, speech share, gaps, then a test sentence transcribed back) catches bad clips before caseworkers hear them.
- Text needs preparing for speech: dates, years and stage directions all came out wrong until normalised before the voice engine.

### Cloned voices and accent

- Likeness and accent are different tests. Both Polly clones sound like their speakers (0.92 to 0.93) yet slip into US forms, because Polly clones English only as US English.
- Judge a clone's accent against its own speaker. The accent classifier labels the real Josh recordings mostly Indian English, so a low English score was partly the speaker, not the clone.
- Longer recordings help. Clone-Audio, from 35 seconds, scored slightly lower likeness than Josh, from 5 minutes.
- Respelling fixes names and places, but not every word, and a bad respelling can make things worse. Check each one by ear and with the British script.
- Consent is declared per voice when the clone is made, so only voices with confirmed consent were cloned.

### Product selection

- Logged timings made the comparison objective; subjective impressions ("sounds polished", "sounds good") were still needed for realism and were recorded alongside.
- Rank criteria before testing: data residency and cloning ruled out the fastest options before latency was considered.
- Watch running costs during trials. A SageMaker endpoint costs about $2.10 an hour whether used or not, so it was deleted after each test and its configuration kept for a quick restart.
- Treat small samples with care. Qwen3-TTS's good re-test was five replies in one voice.

### Delivery and operations

- Patching a live server is fast but fragile. Checksums before and after each change, backups and automatic restore caught three copy errors that would otherwise have gone live.
- Keep the server and Git identical after every change, so the repository is always the true record.
- Some steps sit with the account owner (IAM roles, permissions boundaries, API keys). Plan for them early rather than discovering them mid-test.
- Settings changed in the app reset when the GPU server restarts, and new voices need a reload. Both surprised testers and should be fixed or clearly documented.

## What went well

- **Fast feedback loop.** A tester on live calls, with timing logs read straight after, meant most issues were found, fixed and re-tested within the hour.
- **One engine interface.** Every voice engine sits behind the same interface with a fall-back to Chatterbox, so six engines and two speech-recognition options were added without touching the call logic or the scenarios.
- **Data stayed in London.** All self-hosted models, Polly, Transcribe and SageMaker ran in eu-west-2; the two services that do not (ElevenLabs, Deepgram) were limited to demos.
- **Secrets kept out of code.** API keys went into SSM Parameter Store; voice recordings and keys were kept out of Git.
- **Decisions written down as they were made.** The decision log, this lessons log and the scenario guide were written alongside the work rather than afterwards.

## Recommendations and follow-up actions

- [ ] Make headphones the standard for training sessions, and say so on the call screen
- [ ] Reload voices automatically when a new voice is uploaded, and run the voice checker as part of the upload
- [ ] Keep voice-detection settings across GPU server restarts
- [ ] Show the app version on screen, so testers can confirm they have the latest copy
- [ ] Re-record the emotions and british-accent-1 reference clips
- [ ] Replace hand-patched deploys with a scripted deploy from Git (build, checksum, restart, smoke test)
- [ ] Add an automated end-to-end call test (scripted speech in, transcript and audio checked) to run after every deploy
- [ ] Schedule the GPU host to office hours, and set a reminder to delete any test endpoint at the end of the day
- [ ] Widen the Qwen3-TTS test to more voices and tones before deciding on a second GPU
- [ ] Raise the Polly cloned-voice error with the AWS account team
- [ ] Run the 1-to-10-call load test after every change to turn-taking or speech recognition, and a 30-call test before go-live
- [ ] Run the British listening test on the cloned voices and check the untested respellings by ear
- [ ] Get Product Owner and data protection sign-off before cloned voices are used with case-like content (D10)
- [ ] Get the Transcribe concurrent-stream limit raised to 50 before 30 trainees use it at once
