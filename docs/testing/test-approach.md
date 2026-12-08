# CBS Voice Training – Test Approach

As of 7 December 2026 · Author: Joshua Louis

> Exported from the live test approach in Claude Docs. That doc is the working copy; this file is the snapshot kept with the code. Related: [TTS product selection decision log](../decisions/tts-product-selection.md).

## Purpose and scope

The service is tested at every handoff a trainee's call passes through: their speech in, the words the service hears, the AI caller's reply, and the voice that speaks it back. Each handoff is tested on its own, then together in scripted calls, then under load. This approach sets out what is tested, how, the pass criteria, the baseline results from 4 December 2026, and the repeat tests on the fixed server on 7 December 2026.

![Scripted tests check both sides of every turn with synthetic speech](img/how-voice-tests-work.png)

The automated tests use synthetic speech, not a person. Polly reads the caseworker script and the audio is streamed into the live service as microphone audio, exactly as a browser sends it. Each turn is checked twice: the words the service heard against the script, and the caller's recorded reply, transcribed by an independent Whisper, against the text it meant to say. Real human voices, the browser and the network are covered by A-02, E-03 and UAT-01, which have not been run yet.

**In scope**

| Component | What it does | Options under test |
| --- | --- | --- |
| Speech recognition (STT) | Turns the trainee's speech into text | Whisper large-v3 on the GPU server; Amazon Transcribe (eu-west-2, en-GB) |
| Turn-taking | Decides when the trainee has finished, has interrupted, or is carrying on | Silero VAD with the silence, barge-in and continuation settings |
| AI caller | Plays the customer from the scenario prompt | The LLM and each scenario's system prompt |
| Text preparation | Makes the reply speakable: dates, years, amounts, dashes, stage directions | Server rules applied before every voice |
| Voice (TTS) | Speaks the caller's reply | Chatterbox, CosyVoice, Qwen3-TTS, Polly, ElevenLabs, Deepgram; cloned voices |
| Web app | Scenario picker, settings, call screen, transcript, feedback | Browser front end and its API |
| Feedback narration | Reads the end-of-call evaluation aloud | The narrate endpoint |

**Out of scope for this approach:** the AWS account and network set-up, CloudFront itself (only its routing to the service is checked), and the content accuracy of scenario policy material, which subject-matter experts review.

## Test levels

Nine levels run from fast code checks to trainee acceptance. The first four run on every change; the rest run before a release or a configuration decision.

| Level | What it proves | How it runs | When |
| --- | --- | --- | --- |
| 1. Unit | Text rules give the right words: years, dates, amounts, dashes, chunk splitting, stage directions | Python tests on the rule functions, no GPU or AWS | Every commit |
| 2. Component | Each engine works alone: STT returns text, each voice returns audio, the LLM replies | Health check plus one call per engine | Every deploy |
| 3. Service accuracy | Words survive each handoff: what was said vs heard, what was meant vs spoken | `accuracy.py` through the live WebSocket, judged by an independent Whisper | Every deploy that touches speech, text rules or engines |
| 4. Conversation (end to end) | Turn-taking behaves: no talking over the trainee, pauses joined, interruptions stop the voice, no self-talk | Scripted callers with timed pauses and interruptions | Every deploy that touches turn-taking |
| 5. Performance and volume | Reply time and failures as simultaneous calls rise | `loadtest.py` at 1, 2, 3, 4 and 6 calls per configuration | Before release; after engine or hardware change |
| 6. Resilience | Calls survive faults: Transcribe falls back to Whisper, a voice engine down, endpoint unavailable, server restart | Faults injected during scripted calls | Before release |
| 7. Security and data | No secrets in Git or the browser; audio and transcripts stay in eu-west-2; AWS AI-services opt-out in place | Code and config review, account policy check | Before release; quarterly |
| 8. Accessibility | The web app works by keyboard and screen reader, with captions of both sides | WCAG 2.2 AA review of the call and feedback screens | Before release |
| 9. User acceptance | Trainers and trainees find calls realistic and useful | Facilitated sessions on real scenarios, scored against a feedback form | Before go-live; each new scenario |

## Acceptance criteria

A release passes when every row below meets its threshold at the agreed number of simultaneous calls. The thresholds are proposed from the 4 December baseline and need sign-off from the product owner.

| Area | Measure | Proposed threshold | Latest result |
| --- | --- | --- | --- |
| Speech recognition | Word error rate on the scripted caseworker set | ≤ 5% | Transcribe 0.7%, Whisper 3.6% |
| Speech recognition | Key facts heard exactly: amounts, dates, reference numbers, names | 100% | Whisper heard "arrears" as "Arias" |
| Voice | Spoken vs intended word error rate, per engine | ≤ 3% | 0.4% to 3.0% |
| Voice | Replies that drop 3 or more words | 0 | 0 after fixes |
| Voice | Amounts, dates and reference numbers spoken correctly | 100% | Reference numbers still misread |
| Turn-taking | AI starts speaking while the trainee is mid-sentence | 0 in the scripted pause set | Pauses joined correctly in tests |
| Turn-taking | User turns created by the AI's own audio (self-talk) | 0 | 0 |
| Responsiveness | Time to first audio after the trainee stops, median / slowest 5% | ≤ 2.5 s / ≤ 4 s | Polly + Transcribe 1.7 s / 2.3 s at 4 calls, 1.8 s / 2.1 s at 10 (7 Dec); Chatterbox 2.8 s / 5.6 s at 4 calls (4 Dec) |
| Reliability | Turns with no reply | 0 | Polly + Transcribe 0 of 115 turns at 1 to 10 calls; Qwen 0 at 6 calls, 5 of 50 at 10 (7 Dec) |
| Resilience | A failed Transcribe turn completes on Whisper | 100% of injected faults | Built, not yet fault-tested |
| Data | Audio and transcripts processed only in eu-west-2; AI-services opt-out confirmed | Yes | Region confirmed; opt-out to check |
| Voice | British accent and pronunciation in a blind listening test (UAT-02) | Average ≥ 4 of 5; no word flagged by more than 2 listeners | Not yet run; pack of 27 clips ready (7 Dec) |

**Capacity target:** 30 trainees at once, scaling up and down with demand (agreed 7 December; see decisions D6, D8 and D9 in the decision log).

## Test catalogue

Each test has an ID so results and defects can refer to it. Tests marked *auto* run from the harness scripts; the rest need a person.

| ID | Area | Test | Input | Expected result |
| --- | --- | --- | --- | --- |
| U-01 | Text rules | Years and dates read the British way | "1978", "4 May 1986", "04/05/86" | "nineteen seventy-eight", "the fourth of May…" *auto* |
| U-02 | Text rules | Amounts written out | "£1,250", "£12.75", "£3.5m" | "one thousand two hundred and fifty pounds" and similar *auto* |
| U-03 | Text rules | Chunking never splits a number | Replies with amounts at every chunk length | No piece ends in "£1," *auto* |
| U-04 | Text rules | Stage directions removed, speech kept | "pauses – Right…" vs "Thank you – I…" | First removed, second kept *auto* |
| U-05 | Text rules | Reference numbers read digit by digit | "472918" | "four seven two nine one eight" *auto* |
| U-06 | Text rules | Bare stage directions not spoken | "Take your time. long pause I'm just…" vs "I said pause the call" | First loses "long pause", second kept *auto* |
| U-07 | Text rules | UK respellings for the US-region cloned voices only | "Keighley", "schedule", a lone "Z"; a cloned voice and Amy | Clone gets "Keethly", "shedjool", "zed"; Amy unchanged; transcript unchanged *auto* |
| C-01 | Engines | Health shows every engine | `/health` | All configured STT and TTS engines `true` *auto* |
| C-02 | Voices | Cloned voice quality check | New clip through `voice_qc.py` | Pass: round-trip words match, no noise warning *auto* |
| A-01 | STT accuracy | Scripted caseworker lines, both voices | 10 lines × Polly Brian and Amy | Word error rate and key facts within criteria *auto* |
| A-02 | STT accuracy | Real trainee recordings | 20 consented clips, mixed accents and headsets | Word error rate within criteria |
| A-03 | Voice accuracy | Spoken vs intended, every engine | AI replies from A-01 sessions | Within criteria; no dropped words *auto* |
| A-04 | Voice accent and content | British test script through the live call path (`accent_eval.py`) | 29 lines × each voice: accent giveaways, UK formats, names and places, emotional lines | Word errors within criteria; British voices labelled English on ≥ 90% of clips; US forms and mispronounced names flagged *auto* |
| A-05 | Cloned voice likeness | Clone compared with the speaker's own recordings (`clone_eval.py`) | 8 lines per clone; stock voices as the stranger reference | Likeness ≥ 0.90 and close to the speaker compared with themselves *auto* |
| E-01 | Turn-taking | Pause mid-sentence, then carry on | Line with a 1.2 s pause | One user turn; AI does not reply to the first half *auto* |
| E-02 | Turn-taking | Interrupt the AI | Speech 1 s into an AI reply | Voice stops; trainee's words become the next turn *auto* |
| E-03 | Turn-taking | Echo of the AI's voice | AI audio played into the mic | No user turn created |
| E-04 | Scenarios | Each scenario runs start to finish | Every scenario in the library | Opening line, 5 turns, feedback generated |
| E-05 | Feedback | Narration matches the written feedback | End-of-call evaluation | Spoken text matches; amounts and dates correct |
| E-06 | Turn-taking | Short piece, then the rest of the sentence | "OK," then "I can see your case here." under load | Answered once as one turn; no turn left without a reply *auto* |
| P-01 | Volume | Simultaneous calls per configuration | 1, 2, 4, 6, 10 callers × 5 turns | Median and slowest-5% time to first audio, failures *auto* |
| P-02 | Soak | Steady load for 2 hours | Target number of calls, looping | No growth in reply time or memory; no host loss |
| R-01 | Resilience | Transcribe fails mid-call | Block Transcribe access during a call | Turn completes on Whisper |
| R-02 | Resilience | Voice engine unavailable | Stop CosyVoice or delete the Qwen endpoint | Picker hides it; live call gets a clear message |
| R-03 | Resilience | Server restart during a call | Restart the GPU container | Browser shows the call ended; new call works |
| S-01 | Security | No secrets in Git or the browser bundle | Repo and built JS scan | No keys, `.env` or `.pem` files |
| S-02 | Data | Region and AI-services opt-out | AWS Organizations policy check | All processing in eu-west-2; opt-out applies to Transcribe and Polly |
| X-01 | Accessibility | Call and feedback screens | Keyboard and screen reader walkthrough | WCAG 2.2 AA issues logged and fixed |
| UAT-01 | Acceptance | Trainer-led sessions | 3 scenarios × 5 trainees | Realism and usefulness scored ≥ 4 of 5 |
| UAT-02 | Acceptance | Blind British listening test | 27 shuffled clips (4 voices + real speakers), 5 to 10 British listeners, scoring sheet | Natural and British accent ≥ 4 of 5; clones not reliably told from the real speaker |

## Test data, tools and environment

Tests run against the shared GPU server in eu-west-2 using scripted speech, so every run is repeatable and needs no live trainee.

**Test data**

- **Scripted caseworker lines:** 10 lines covering a greeting, ID checks, a payment amount and date, Collect and Pay, a deduction from earnings order, a case reference, arrears, Direct Pay and escalation. Spoken by Polly Brian and Amy (en-GB, neural).
- **Scripted caller persona:** Sarah Jones, a receiving parent with missed payments, with a fixed date of birth, address and postcode, so facts can be checked in replies.
- **Real recordings (to collect):** about 20 short clips from consenting staff with a range of regional accents, headsets and background noise. Store them outside Git, like the cloned-voice clips.
- **Voice clips for cloning:** about 30 seconds per voice, best 10–15 seconds first, checked with `voice_qc.py` before use.
- **British test script:** 29 lines in `accent_eval.py` covering accent giveaways (car, water, can't, schedule, zed), UK formats (pounds, dates, postcodes, National Insurance and 07700 numbers), names and places (Keighley, Siobhan, Niamh) and emotional lines with bare stage directions.
- **Listening-test pack:** 27 shuffled, unlabelled clips and a separate answer key in the private London bucket under `listening-test/2026-12-07/`, scored on the [Caller voice listening test – scoring sheet](https://claude.ai/artifact/MhdJtgaN4X6LUoXEti9P5b). It holds real people's voices, so it stays out of Git.

**Tools**

| Tool | Purpose | Output |
| --- | --- | --- |
| `accuracy.py` | Runs scripted calls through the live WebSocket and judges each reply with an independent Whisper | `sessions.jsonl`, `judged.jsonl`, a WAV per reply |
| `acc_summary.py` | Summarises accuracy per STT and TTS engine | Word error rate, exact lines, worst examples |
| `loadtest.py` | Runs 1 to 10 simultaneous scripted callers per configuration | Reply time and failures per turn |
| `analyze.py` | Joins load results with server timing logs and GPU samples | Median and slowest-5% reply times, stalls, GPU use |
| `voice_qc.py` | Checks a cloned-voice clip before upload | Pass / Warn / Fail with reasons |
| `accent_eval.py` | British accent and content check through the live call path, and the listening-test pack | Word errors, accent labels, likeness, shuffled clips and an answer key |
| `clone_eval.py` | Checks how closely a Polly clone matches its speaker | Likeness against real and stock-voice references, word errors, time to first audio |
| `tx_ws_probe.py` | Compares the WebSocket Transcribe client with the SDK on the same clips | Text and finish time per client |

**Environment**

- GPU server `i-00145ed0b25fa009e` (g5.2xlarge, A10G) running the voice server and CosyVoice containers; web app on port 3000.
- Qwen3-TTS on a SageMaker endpoint, started only for its tests and deleted after (about $2.10 an hour).
- Scripts run inside the voice-server container and reach the service at `127.0.0.1:8000`, so network latency from browsers is not included. Add a browser-side check for that before go-live.
- The scripts are in the repository under `tests/voice/` ([PR #7](https://github.com/joshualouis911/cbs-voice-trainer/pull/7)), with a README on how to run them; results are kept on the server under `/home/ubuntu/loadtest/`.
- The Josh and Clone-Audio Polly clones run in N. Virginia (us-east-1), the only region where cloning works for this account; every other voice and Transcribe run in London (decision D10).

## Testing the accent of cloned voices

Polly clones English voices only as US English, so every new clone is checked for a British accent and British content before it is offered in scenarios. Four checks run in order; a clone goes into the app only when all four pass.

| Check | Test | What it answers | Pass when |
| --- | --- | --- | --- |
| 1. Recording quality | C-02, `voice_qc.py` | Is the source recording clean enough to clone? | Pass from `voice_qc.py`; 2 to 10 minutes of one consenting speaker recommended |
| 2. Likeness | A-05, `clone_eval.py` | Does the clone sound like the speaker? | Likeness ≥ 0.90 and within about 0.05 of the speaker compared with themselves |
| 3. Accent and content | A-04, `accent_eval.py` | Does it keep a British accent and say British words, formats, names and places correctly? | Word errors ≤ 5%; share of clips labelled English close to the real speaker's own; no US forms or misread names left unflagged |
| 4. Human ear | UAT-02 listening test | Do British listeners hear it as natural and British? | Average ≥ 4 of 5; no word flagged by more than 2 listeners |

**Step by step**

1. **Check the recording.** Run `voice_qc.py` on the speaker's recording and confirm the speaker's consent before the clone is made.
2. **Make the clone in N. Virginia** (us-east-1), the only region where cloning works for this account, and add it to `POLLY_VOICES` as `<voice id>:generative:us-east-1` so the server sends it the respelled text.
3. **Measure likeness** with `clone_eval.py`, using clips of the speaker that were not used to make the clone. It scores the clone against the speaker compared with themselves (the best possible) and against stock Polly voices (strangers).
4. **Run the British script** with `accent_eval.py`, which sends 29 lines through the server's own text clean-up and Polly code, exactly as a live call does: accent giveaways (car, water, can't, bath, schedule, route, zed), UK formats (pounds, dates, postcodes, National Insurance and 07700 numbers), names and places (Keighley, Leicester, Siobhan, Niamh) and emotional lines with bare stage directions. Include Amy and Brian as the British reference, and the speaker's own recordings so the accent label can be compared with how the real speaker scores.
5. **Read the report.** Word errors after Whisper's English normaliser; US terms heard (aluminum, spelled, zee); stage directions spoken; the share of clips labelled England, Scotland or Wales by the CommonAccent classifier.
6. **Fix what respelling can fix.** Add any misread UK word or name to `US_VOICE_RESPELL`, add a line for it to the script, and rerun step 4. Check the change by ear too: "shed-yool" was heard as "shady hole" and had to become "shedjool". Drop a respelling that makes the voice worse; some words, such as "aluminium", cannot be fixed this way.
7. **Run the listening test.** Put the clone's clips into the shuffled pack with the stock voices and the real speaker, and have 5 to 10 British listeners score them on the scoring sheet without knowing which is which.
8. **Record the result** in the baseline results and defect log, and decide whether the clone is offered in scenarios.

Commands (inside the voice-server container; see `tests/voice/README.md`):

```
python clone_eval.py /tmp/clone_eval us-east-1 josh=vc-e785390338:/tmp/clone_prep/josh_*.wav
python accent_eval.py /tmp/accent_out \
  --voice "Josh=vc-e785390338:generative:us-east-1@/tmp/clone_prep/josh_*.wav" --voice Amy=Amy:generative
```

**Reading the accent label.** The classifier says which accent a clip sounds like, not whether it is good. Compare each clone with its own speaker, not with 100%: the real josh-voice recordings are labelled mostly Indian English, so the Josh clone's 45–59% English labels reflect the speaker as well as the clone. A clone that scores well below its own speaker, or that the listeners hear as American, fails.

**Results so far (7 December):** Clone-Audio passed checks 2 and 3 (likeness 0.92, word errors 4.2–4.8%, 90–100% of clips labelled English). Josh passed check 2 (likeness 0.93) but had more word errors (6.2–6.8%) and kept some US forms such as "aluminum". Neither has had the listening test yet.

## How to run a test cycle

![Every change reruns the tests that cover it before release](img/test-cycle.png)

A change only reaches the release gate when the fast tests meet the criteria; a failure goes back to the branch and the cycle reruns from the start.

1. **Branch and unit tests.** Make the change on a feature branch and run the unit tests for the text rules. They take seconds and need no GPU.
2. **Deploy safely.** Check the live file's checksum matches the expected version, back it up, apply the change, and confirm the new checksum. Restore automatically on any mismatch. Then check `/health` lists every engine.
3. **Accuracy and turn-taking.** Run `accuracy.py` on the engines the change touches, then `acc_summary.py`. Compare against the acceptance criteria and the last results.
4. **Release gate.** Before a release, run volume (P-01, and P-02 when capacity changes), resilience, security, accessibility and user acceptance.
5. **Record and release.** Add the run to the results log with date, version, configuration and figures. Merge the PR only when every criterion passes.

**Defects.** Log each failure with the test ID, the configuration, the reply text and its audio file, and the expected result. Fix on the branch, then rerun the failed test and the regression set (U, C, A and E tests) before closing it.

**Regression.** Every deploy reruns all U, C, A and E tests, because a text-rule change can affect every voice.

## Baseline results

On 7 December 2026, after fixes to the voice server (pull request #8), Polly + Transcribe answered every turn from 1 to 10 simultaneous calls, with replies starting in about 1.8 s; one Qwen3-TTS instance stays clean up to 2 to 3 calls.

**Fixed server, 7 December 2026** (loadtest.py, 5 turns per caller; median / slowest 5% time to first audio)

| Configuration | 1 call | 2 calls | 4 calls | 6 calls | 10 calls | Unanswered turns |
| --- | --- | --- | --- | --- | --- | --- |
| Polly + Transcribe | 1.7 / 2.1 s | 1.7 / 2.6 s | 1.7 / 2.3 s | 1.9 / 2.5 s | 1.8 / 2.1 s | 0 of 115 |
| Qwen3-TTS (1 instance) + Transcribe | 3.6 / 4.0 s | 3.4 / 5.3 s | 4.3 / 7.3 s | 5.9 / 8.3 s | 9.6 / 12.6 s | 5 of 115, all at 10 calls |

Before the fixes that day, Polly + Transcribe left 2 to 4 turns unanswered at 2 to 4 calls and hung at 6. The Transcribe client's CPU use fell from a whole core to about 30% at 10 calls, and no turn fell back to Whisper.

**British accent and cloned voices, 7 December 2026** (accent_eval.py, 29-line British script, live call path)

| Voice | Word errors | Clips labelled English | Likeness to real speaker (speaker vs themselves) |
| --- | --- | --- | --- |
| Amy (London) | 3.9% | 100% | – |
| Brian (London) | 3.9% | 97% | – |
| Clone-Audio clone (N. Virginia) | 4.2–4.8% | 90–100% | 0.92 (0.96) |
| Josh clone (N. Virginia) | 6.2–6.8% | 45–59% | 0.93 (0.97) |

Most word errors are number formatting shared by every voice. All four said "Keighley" as "Cayley"; a respelling fixed it for the clones. The Josh clone keeps some US forms such as "aluminum", and the classifier labels the real josh-voice recordings mostly as Indian English. Full figures: [Voice engine comparison and British accent results – 7 Dec 2026](https://claude.ai/artifact/StfYyELKma6pRG4GdiiN6D).

**Before the fixes, 4 December 2026**

On 4 December 2026 the service passed the accuracy criteria after five fixes, but one GPU server supports only about 3 good-quality calls at once on Chatterbox, 3–4 on Qwen and 1 on CosyVoice.

![Slowest 5% of replies by simultaneous calls, 4 December 2026](img/load-test-p95.png)

*Source: `loadtest.py` on the GPU server, 4 December 2026, 5 turns per caller.*

| Configuration | 1 call | 2 calls | 3 calls | 4 calls | 6 calls | Failed turns at the highest step |
| --- | --- | --- | --- | --- | --- | --- |
| Qwen + Whisper | 4.6 s | 3.9 s | 4.1 s | 6.0 s | 7.7 s | 0 of 30 |
| Chatterbox + Whisper | 3.9 s | 3.6 s | 3.9 s | 5.6 s | 10.0 s | 1 of 30 |
| CosyVoice + Whisper | 2.5 s | 6.9 s | 9.3 s | 13.3 s | 16.4 s | 22 of 30 |
| Chatterbox + Transcribe (ran on a degrading server) | 2.8 s | 6.8 s | 15.1 s | 24.5 s | – | 9 of 20 at 4 calls |

Calls queue for the voice engine, not for the GPU's compute: the GPU was 35–43% busy at peak. Qwen degrades most gently because it runs on its own SageMaker instance.

**Accuracy after fixes** (accuracy.py, 20 caseworker lines per STT engine, 12 replies per voice)

| Engine | Role | Word error rate | Notes |
| --- | --- | --- | --- |
| Amazon Transcribe | Speech recognition | 0.7% | 4.1% before the last-word fix |
| Whisper large-v3 | Speech recognition | 3.6% | Heard "arrears" as "Arias" |
| CosyVoice | Voice | 0.4% | 4.0% before the stage-direction fix |
| ElevenLabs | Voice | 0.5% | Misread amounts before the words fix |
| Deepgram | Voice | 2.2% | Not rerun after fixes |
| Qwen3-TTS | Voice | 2.8% | Not rerun after fixes |
| Chatterbox | Voice | 3.0% | Remaining differences are formatting |
| Polly | Voice | 3.0% | Remaining differences are formatting |

**Defect log**

| Date | Defect | Found by | Status | Fix |
| --- | --- | --- | --- | --- |
| 4 Dec 2026 | Case reference "472918" read as one large number or with digits dropped | A-03 | Open | Read reference numbers digit by digit (U-05) |
| 4 Dec 2026 | AI caller restated arrears as £2,500 when told £1,250 | A-01 | Open | Scenario prompt or LLM; speech recognition heard it correctly |
| 4 Dec 2026 | Stage-direction rule deleted the start of replies containing a dash | A-03 | Fixed | Commit bbe9007 |
| 4 Dec 2026 | Voices misread amounts such as £1,250 | A-03 | Fixed | Commit bbe9007: amounts written out |
| 4 Dec 2026 | Amounts split at the comma between voice chunks | A-03 | Fixed | Commit 8038511 |
| 4 Dec 2026 | Transcribe dropped the last word of a turn | A-01 | Fixed | Commit 8038511 |
| 4 Dec 2026 | GPU server became unresponsive after the volume test | P-01 | Open | Rebooted; the soak test (P-02) will check for a leak |
| 7 Dec 2026 | One speech detector shared by every call misjudged pauses once 2 or more calls ran; turns went unanswered | P-01 | Fixed | PR #8: a detector per call |
| 7 Dec 2026 | Audio dropped while a turn was transcribed; short pieces such as "OK," answered on their own | P-01 | Fixed | PR #8: keep listening; join short pieces (E-06) |
| 7 Dec 2026 | Transcribe SDK's network thread used a whole CPU core; calls slowed and hung from 6 calls | P-01 | Fixed | PR #8: Transcribe over WebSocket |
| 7 Dec 2026 | A quick reply after a short caller answer erased that answer | P-01 | Fixed | PR #8 |
| 7 Dec 2026 | Polly spoke a bare stage direction ("long pause") | Live test call | Fixed | PR #8: bare directions stripped (U-06) |
| 7 Dec 2026 | Every voice says "Keighley" as "Cayley" | A-04 | Fixed for cloned voices; open for London voices | PR #8: respellings for the US-region voices (U-07) |
| 7 Dec 2026 | Josh clone says "aluminum" | A-04 | Open | No respelling worked; the listening test (UAT-02) decides if it matters |

## Risks, gaps and next tests

The biggest gap is that every accuracy figure so far comes from clean synthetic voices, not real trainees.

| Risk or gap | Effect | Mitigation |
| --- | --- | --- |
| Only Polly voices tested as the caseworker | Accents, headsets and noise could raise error rates | Run A-02 with real consented recordings |
| Tests run inside the server | Browser and network delay are not measured | Add a browser-side timing check before go-live |
| One accuracy run per change | Small samples (12 replies per voice) can miss rare faults | Repeat A-01 and A-03 three times before a release decision |
| The AI caller can change facts | Trainees may be marked against wrong details | Add fact checks on replies to A-01; tighten scenario prompts |
| GPU server lost its management connection under load | A live training session could drop | Run the soak test P-02 and watch memory |
| Scaled setup not yet proven at 30 calls | Reply times or failures at full load are unknown | Run P-01 in steps up to 30 calls on Qwen3-TTS + Transcribe |
| Cloned voices speak US English and run in N. Virginia | Some American forms; reply text leaves London for those voices | Respellings (U-07), the listening test (UAT-02), and Product Owner and data protection sign-off (D10) |
| Most respellings not yet heard | A respelling can make a voice worse, as "shed-yool" did | Add a line per respelling to A-04 and drop any that fail |

**Next tests**

- [ ] Read reference numbers digit by digit, then rerun A-03 (U-05)
- [ ] Collect 20 consented recordings and run A-02 on Whisper and Transcribe
- [ ] Write unit tests U-01 to U-05 and run U and C tests on every PR (the harness is now in `tests/voice/`)
- [ ] Run P-01 in steps up to 30 calls on Qwen3-TTS + Transcribe with autoscaling, then the P-02 soak test for 2 hours at the target number of calls
- [ ] Run the resilience tests R-01 to R-03
- [ ] Confirm the AWS AI-services opt-out for Transcribe and Polly (S-02)
- [ ] Rerun Qwen and Deepgram accuracy after the text fixes
- [ ] Agree the acceptance thresholds with the product owner
- [ ] Run the British listening test UAT-02 with 5 to 10 listeners and record the scores
- [ ] Extend A-04 with a line for every respelling and drop those that make a voice worse
- [ ] Rerun P-01 for Chatterbox and CosyVoice on the fixed server
- [ ] Run P-01 for Polly + Transcribe up to 30 calls once the Transcribe quota is raised to 50 streams
