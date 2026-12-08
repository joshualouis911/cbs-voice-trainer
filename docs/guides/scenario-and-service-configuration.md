# CBS Voice Training – Scenario and Service Configuration Guide

As of 7 December 2026 · Author: Joshua Louis

> Exported from the live guide in Claude Docs. That doc is the working copy; this file is the snapshot kept with the code. Related: [decision log](../decisions/tts-product-selection.md), [test approach](../testing/test-approach.md).

This guide explains how to build a new training scenario in the voice training simulator, add a caller voice, and configure the service. The first sections are for scenario authors; Configuring the service has an administrator part.

## How a training call works

*(Diagram in the live doc: CBS Voice training call, 4 steps per caller turn.)*

The caseworker talks to an AI caller. Each time they finish speaking, the GPU voice server detects the end of the turn, turns the speech into text, has the reply model answer in character from the scenario, and speaks the reply in the scenario's voice. A typical reply starts 1.6 to 2.5 seconds after the caseworker stops. The web app holds the scenarios and voices, moves the mock Siebel screens as the call progresses, and scores the call at the end.

## Creating a scenario

A scenario is built in the app's scenario editor and saved on the web server, so it is available to every caseworker straight away. No code change or restart is needed.

1. Open the voice training simulator and choose **Create new scenario** (the dashed card on the home page).
2. **Scenario details:** give it an icon, a title caseworkers will recognise (for example "Paying parent reports new ROC") and a one-line description.
3. **Caller profile:** set the caller's name, tone and voice. Decide whether the caller speaks first: tick **Caller speaks first** for an inbound call where the caller explains the problem, or untick it so the caseworker greets first.
4. **Background:** describe who the caller is, why they are calling and how they behave. The AI reads this before every reply, so it is the most important field (see Writing a believable caller).
5. **First message (optional):** leave it empty and the AI writes a natural opening from the background, or type an exact opening line.
6. **Case data:** fill in what the caseworker's Siebel screen should show: case reference, parents, children, income, maintenance, status, security details. The caller also knows these facts.
7. **What the caller holds back:** add facts to give only when asked, facts to withhold until probed, and any disclosures with a specific trigger.
8. **Procedure steps:** add one step per stage of the call, each with a label, the Siebel screen it happens on and a hint for the caseworker. Use **+ Add step** for more.
9. **Create scenario** (or **Save changes** when editing). The scenario appears on the home page for everyone.
10. **Test it** before caseworkers use it (see Testing a new scenario).

Scenarios you create can be edited or deleted later from the home page; deleting removes it for everyone. The built-in scenarios that ship with the app are fixed.

## Scenario fields reference

Every field in the editor, in the order it appears. Only title, caller name and background are essential; everything else improves realism or scoring.

| Field | What it does | Example |
| --- | --- | --- |
| Icon, Title, Description | How the scenario appears on the home page | 📞 · Paying parent reports new ROC · PP confused about ROC vs CiFBA |
| Caller name | The name the caller gives and answers to | John Smith |
| Tone | Sets how the caller behaves and, for the voice engines that support it, how they sound. One of: neutral, calm, nervous, confused, upset, distressed, frustrated, angry, demanding | frustrated |
| Voice | Which cloned voice speaks for the caller. Default male or female British voice, or any uploaded voice | josh-voice |
| Caller speaks first | Ticked: the caller opens with their problem. Unticked: the caller waits for the caseworker's greeting | Unticked for a call the caseworker answers |
| Background | The caller's situation, motivation, knowledge and personality. The AI stays in character from this | See Writing a believable caller |
| First message | An exact opening line. Leave empty and the AI writes one from the background | Hello, I'm calling because my income has changed |
| Case data | What the Siebel screen shows and the caller knows: case reference, paying and receiving parent, children, income, maintenance, status, last action, NI number, date of birth, phone, address | Children: Emily (8), Jack (5) |
| Details you give only when asked | Facts the caller confirms if asked but never volunteers. One per line | Employer name is Acme Ltd |
| Details you withhold until specifically probed | Facts the caller keeps back unless the caseworker probes that area. One per line | You started a second cash-in-hand job 3 months ago |
| Disclosures with a trigger | A hidden fact plus the exact condition for revealing it. More precise than the withheld list | Fact: second job · Reveal when: asked about changes to income or employment |
| Procedure steps | The stages the caseworker should work through, each with a label, a Siebel screen and a hint. Used for on-screen guidance and scoring | Complete security · Security Questions · Ask at least one more security question |

Dates in any field can be written naturally (12/03/1978 or 12 March 1978). The caller says years and dates the British way, for example "nineteen seventy-eight".

## Writing a believable caller

The caller is only as good as the background. Write it as a short brief to an actor: who they are, what they want from this call, what they know and get wrong, and how they react.

**Cover these five things in the background:**

1. **Who and why:** their role on the case (paying or receiving parent) and the reason for calling, in their own terms. "Reporting that his partner's daughter now lives with him", not "ROC notification".
2. **What they believe:** include misunderstandings the caseworker must untangle. "Thinks ROC and CiFBA are the same thing." "A mate at work said this would cut his payments."
3. **How they talk:** two or three phrases they would actually say. "I've got another kid now so I should be paying less."
4. **What sets them off or calms them:** "Gets frustrated if the caseworker uses jargon; settles if it is explained plainly."
5. **Where the call starts:** for example "partially passed IVR security, confirmed date of birth only".

**Decide what the caller gives up, and when:**

- Put core facts the caller would naturally state (names, children, the problem) in the background or case data.
- Put facts a real caller would only give if asked (employer, start dates, partner's name) in **Details you give only when asked**.
- Put facts the caller would rather hide (a second job, a change they have not reported) in **Details you withhold**, or as a **Disclosure with a trigger** when you want a precise test, such as "reveal only if asked whether anyone else lives in the household".

**Choose the tone deliberately.** Tone changes behaviour as well as voice:

- **neutral / calm:** cooperative; good for teaching a procedure.
- **nervous / confused:** hesitant, mixes up terms; tests plain explanation.
- **upset / distressed:** emotional, short broken answers; tests empathy and pacing. Pair with the CosyVoice engine for the clearest emotion.
- **frustrated / angry / demanding:** interrupts, challenges, asks for a manager; tests de-escalation.

**Avoid:**

- Real people's details. Use invented names, dates and references that look plausible.
- Contradictions between the background and the case data (for example two different dates of birth); the caller may give either.
- Stage directions such as *sobs*. The caller expresses emotion through words. Directions in brackets or asterisks, and bare ones such as "long pause" or "sighs", are stripped before speech, but they still show in the transcript.
- Very long backgrounds. Half a page is plenty; more dilutes the key facts.

## Call steps and Siebel screens

Steps turn a conversation into a procedure the caseworker can be guided and scored on. Write one step per stage of the call, in the order a good caseworker would do them.

- **Label:** what the caseworker should achieve, as an action. "Complete security", "Clarify ROC vs CiFBA".
- **Screen:** the mock Siebel screen this stage happens on (table below).
- **Hint:** the guidance shown while the caseworker is on that step. State the rule, what to ask and what not to do. This is also what the trainee is scored against, so be specific: "Ask at least ONE more security question. Do not proceed until security is fully passed."

| Screen in the editor | Use it for |
| --- | --- |
| Security Questions | Identity and data protection checks |
| Case Overview | Opening the call, reason for calling, general case questions |
| Income Details | Reviewing the paying parent's current income |
| COI Action | Recording a change of income |
| Payments | Payment history, missed payments, arrears |
| Notes | Recording what was agreed on the call |
| Change Address | Address updates |
| New ROC | Adding a relevant other child |

During the call the app listens to the conversation and moves the caseworker to the screen that matches the topic, highlighting the fields to check. The caseworker can also click tabs themselves.

At the end of the call, the call is scored against the steps and against the quality metrics in **Evaluation Settings panel on the home page** (for example empathy or clarity). Metrics apply to every scenario; add or edit them there, each with a short description of what the AI should look for. The caller then gives spoken feedback on how the call felt.

## Adding a cloned caller voice

Any scenario can use its own caller voice, cloned from a short recording. Only the first 10 to 15 seconds are used, so a clean short recording beats a long noisy one.

**Record it well:**

- About 30 seconds of one person speaking, with the first 10 to 15 seconds being the best continuous speech. The engines cut a 6 to 12 second clip from the start, ending at a natural pause.
- Keep talking: more than half the clip should be speech, with no silence longer than about 1.5 seconds.
- A quiet room, no music, TV or other voices; a steady distance from the microphone; clear but not distorted.
- Speak the way the caller should sound. Pace and manner carry through to the clone.
- WAV if possible (MP3 works). One speaker only.
- **Consent:** if it is a real person's voice, get their agreement first and record it. Never commit voice files to Git.

**Add it:**

1. On the home page, open **Voice References**.
2. Enter a short voice key with no spaces (for example `angry_male_01`), choose the file and upload it. You can play it back from the list to check it.
3. Ask the service administrator to run the voice checker (`tools/voice_qc.py`) on it. It reports Pass, Warning or Fail, with reasons (noise, too little speech, long gaps, mis-spoken test sentence), and saves a sample of the clone to listen to.
4. The administrator then reloads the voices on the GPU server so every engine picks up the new voice (see Configuring the service).
5. Select the voice in the scenario's **Voice** field and test a call.

A Warning is usable; a Fail should be re-recorded. Two current voices fail for these reasons: **emotions** (only 12% speech, with a 3.4 second silence) and **british-accent-1** (background noise).

## Configuring the service

Most choices are made on the home page and remembered by your browser. Deeper settings are for the service administrator.

### On the home page

**Caller voice engine:** applies to every call you start until you change it.

| Engine | Use it for | Clones the scenario voice |
| --- | --- | --- |
| Chatterbox-Turbo (default) | Most scenarios; steady and natural | Yes |
| CosyVoice 3 | Emotional callers (distressed, angry, frustrated); fastest cloning voice that stays in London | Yes |
| Qwen3-TTS clone | Under evaluation; only available while its SageMaker endpoint is switched on | Yes |
| Amazon Polly | Fallback and overflow voice, and the fastest under load (replies in about 1.8 s at 10 calls). Stock voices sound polished rather than like a caller | Stock British voices, plus two cloned voices from N. Virginia (Josh, Clone-Audio) |
| ElevenLabs | Demonstrations only, not training sessions with case-like content | No (stock voices) |
| Deepgram | Not recommended; to be removed | No |

**Polly cloned voices.** Choose Amazon Polly, then "Josh - cloned voice (US region)" or "Clone-Audio - cloned voice (US region)". These two voices run in N. Virginia, so the caller's reply text leaves London when they are used: an agreed exception for testing, not for case-like content until it is signed off (decision D10). They speak US English, so the server respells UK names, places and some words for them before speaking (Keighley as "Keethly"); the transcript keeps the real words. A few words still come out American, such as "aluminum".

**Speech recognition:** Whisper large-v3 on the GPU (default) or Amazon Transcribe in AWS London. Both are accurate in British English; Transcribe is the more accurate (0.7% word errors against 3.6%), returns faster and takes no GPU, so choose it when several calls run at once. If Transcribe fails on a turn, that turn falls back to Whisper.

**Voice Detection Settings:** how long a pause ends the caseworker's turn (default 600 ms) and how sensitive speech detection is (default 0.5). These apply to everyone straight away, but go back to the defaults when the GPU server restarts.

### For the service administrator

These are environment variables on the GPU voice container (`cms-voice-gpu`, started by `deploy/voice-stack.sh`). Change them and restart the container.

| Setting | Default | What it controls |
| --- | --- | --- |
| `DEFAULT_TTS_ENGINE` | chatterbox | Engine used when the browser does not choose one |
| `LLM_MODEL_ID` | Claude Haiku 4.5 (Bedrock, EU) | The model that plays the caller |
| `SILENCE_SHORT_MS` / `SHORT_UTTERANCE_MS` | 1000 / 1200 | After a short phrase (under 1.2 s), wait 1 s of silence before ending the turn |
| `CONTINUATION_WINDOW_S` | 3 | Speech within 3 s of the caller starting to reply, while it is still playing, counts as the same turn, not an interruption |
| `BARGE_IN_FRAMES` / `BARGE_IN_VAD` / `BARGE_IN_GRACE_MS` | 8 / 0.7 / 800 | How much speech it takes to interrupt the caller, and how long after the caller starts before it can be interrupted |
| `PLAYBACK_MARGIN_MS` / `AI_COOLDOWN_MS` | 400 / 200 | Extra time after the caller finishes before listening resumes (stops the caller hearing its own echo) |
| `TRANSCRIBE_LANG` / `TRANSCRIBE_REGION` | en-GB / eu-west-2 | Amazon Transcribe language and region |
| `COSY_STREAM` / `COSY_STREAM_FIRST_HOP` | 1 / 20 | CosyVoice streaming on (GPU container), and how much speech it prepares before the first audio (set on the `cms-voice-cosyvoice` container; lower starts faster but risks small pauses) |
| `QWEN_TTS_ENDPOINT` | cms-voice-qwen3tts-test | SageMaker endpoint for Qwen3-TTS |
| `TRANSCRIBE_CLIENT` | ws | How the server talks to Amazon Transcribe: ws (its WebSocket API) or sdk (the older client, which uses a whole CPU core under load) |
| `FRAGMENT_WORDS` / `FRAGMENT_WAIT_S` / `FRAGMENT_MAX_WAIT_S` | 3 / 1.2 / 6 | A short unfinished piece ("OK,", "Thank you") waits for the rest of the sentence; it is answered alone after 1.2 s of quiet, and never held longer than 6 s |
| `TURN_TIMEOUT_S` | 20 | If no reply audio has started within 20 s, the caller says a short line ("Sorry, could you say that again?"), so a call never goes silent |
| `POLLY_VOICES` | 5 stock voices and the 2 clones | The Polly voices offered in the app, written Voice:engine or Voice:engine:region; a region other than eu-west-2 sends that voice's text there |
| `US_VOICE_RESPELL` | Built-in list of about 70 | Respellings for the US-region cloned voices only: UK places, Irish, Welsh and Scottish names, abbreviations and US-pronounced words |

**After a new voice is uploaded,** reload the voices so every engine sees it: restart the `cms-voice-gpu` container, and either call `POST /voices/refresh` on the CosyVoice sidecar (port 8010) or restart `cms-voice-cosyvoice`. Neither restart affects saved scenarios.

All AI processing runs in AWS London (eu-west-2) except ElevenLabs and Deepgram. API keys for those two are held in SSM Parameter Store, never in code.

## Testing a new scenario

Run at least two test calls before handing a scenario to caseworkers: one done well, and one done badly, to check the caller reacts to both. Use headphones, so the microphone does not pick up the caller's voice.

- [ ] The caller opens (or waits) as intended, and the opening matches the background
- [ ] The caller uses the right name, children and dates, matching the case data
- [ ] Facts marked "only when asked" are given when asked and not before
- [ ] Withheld facts and disclosures stay hidden until the right question is asked
- [ ] The tone comes through in both words and voice, without stage directions read aloud
- [ ] Years and dates are spoken naturally ("nineteen seventy-eight")
- [ ] The app moves to the expected Siebel screen for each step, with the right hint
- [ ] Pausing mid-sentence does not make the caller talk over you
- [ ] The end-of-call score reflects the steps you did and missed
- [ ] The spoken feedback at the end plays as speech, not static
- [ ] With a Polly cloned voice, listen for UK names, places and words in your scenario said the American way, and report any

If the caller drifts out of character or gives away a withheld fact too early, tighten the background or move the fact to a trigger-based disclosure, then test again.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| A new option or picker is missing on the home page | The browser is showing an old copy of the app | Hard refresh (Ctrl+Shift+R) |
| An engine shows "(offline)", "(unavailable)" or "(endpoint off)" | That engine's service is down or switched off (Qwen runs only while its SageMaker endpoint is on) | Pick another engine, or ask the administrator to start it |
| The caller stops after a word or two | The microphone heard the caller's own voice from the speakers and treated it as an interruption | Use headphones |
| The caller answers itself | Same echo problem, picked up at the end of its reply | Use headphones; if it persists, raise `PLAYBACK_MARGIN_MS` |
| The caller talks over you when you pause | Your pause was long enough to end your turn | Carry on talking: speech within 3 s is joined to your turn. If it happens often, raise the silence setting |
| Long wait before the caller speaks | Normal first audio is 1.6 to 2.5 s; longer usually means a slow engine or long first sentence | Try Polly (fastest under load) or CosyVoice; keep first messages short |
| A cloned voice sounds noisy, slow or unlike the speaker | Poor reference recording | Run the voice checker; re-record a clean 10 to 15 seconds |
| A newly uploaded voice is not used | The engines load voices at start-up | Ask the administrator to reload voices (see Configuring the service) |
| The caller gives away a withheld fact too early | The fact is also in the background or case data | Keep it only in the withheld list or a trigger-based disclosure |
| Static noise after the call | Fixed on 3 December; an old page copy may still show it | Hard refresh |
| The caller says nothing after your turn | Fixed on 7 December: with several calls running, the server misjudged pauses and lost turns | If it happens, note the time and report it; the caller now says a short line after 20 s |
| The caller says a stage direction aloud, such as "long pause" | The model wrote a direction without brackets | Stripped since 7 December; if one still gets through, report the wording so it can be added |
| A cloned Polly voice says a UK name or word the American way | Polly clones speak US English | Ask the administrator to add a respelling to `US_VOICE_RESPELL` and check it with `accent_eval.py` |

Timing for every turn is in the GPU server log as `[TIMING]` lines (speech recognition, reply model, first audio, pauses), which is the first place to look when reporting a problem.
