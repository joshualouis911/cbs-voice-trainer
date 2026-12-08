# CBS Voice Training – Architecture and Option Selection

As of 7 December 2026 · Author: Joshua Louis

> Exported from the live doc in Claude Docs. That doc is the working copy; this file is the snapshot kept with the code. Related: [decision log](../decisions/tts-product-selection.md), [test approach](../testing/test-approach.md).

The target setup splits each call into parts that scale on their own inside AWS London (eu-west-2): Amazon Transcribe hears the trainee, Claude on Amazon Bedrock plays the caller, and Qwen3-TTS on autoscaling SageMaker speaks, with Polly as overflow. All choices are proposed and await Product Owner approval.

## Architecture

*(Diagram in the live doc: target architecture for 30 simultaneous calls; dashed = under evaluation or development only.)*

The trainee's audio reaches the call-handling servers through the existing CloudFront. Those servers decide when each turn ends, then send the speech to Transcribe, the text to Claude and the reply to Qwen3-TTS, falling back to Polly when Qwen is at capacity. Nothing leaves the AWS account in London.

## Option selection

Each part of a call has one selected option; the voice is the only part still under evaluation, with Cartesia Sonic being tested against Qwen3-TTS.

| Component | Options considered | Choice | Status | Why |
| --- | --- | --- | --- | --- |
| Speech recognition | Amazon Transcribe streaming; Whisper large-v3 on GPU | Amazon Transcribe (en-GB) | Selected | 0.7% word errors against 3.6%; text ready 0.1–0.3 s after the trainee stops; no GPU load |
| Speech recognition fallback | Whisper large-v3 | Whisper, automatic per turn | Fallback | Keeps the call going if Transcribe fails |
| Turn-taking | Silero VAD; Transcribe's own pause detection | Silero VAD on the call-handling servers | Selected | Same behaviour for every speech engine; tuned for pauses and interruptions |
| AI caller | Claude Haiku 4.5 on Amazon Bedrock | Claude Haiku 4.5 | Selected | In place today; first sentence in about 0.5 s |
| Caller voice at scale | Qwen3-TTS, Cartesia Sonic 3.5/3.6, Chatterbox, CosyVoice, Polly, ElevenLabs, Deepgram | Qwen3-TTS on autoscaling SageMaker | Selected | Clones voices; no failed turns at 6 calls per instance; runs in the account |
| Caller voice, challenger | Cartesia Sonic 3.5 or 3.6 on SageMaker | Test against Qwen3-TTS | Under evaluation | Claimed far lower latency and 8 calls per instance; in-account cloning unconfirmed |
| Overflow and fallback voice | Amazon Polly; Chatterbox | Amazon Polly (eu-west-2) | Fallback | Scales instantly; answered every turn at 10 calls on the fixed server (7 Dec). Cloned voices work only in N. Virginia, an agreed exception (D10) |
| Emotional scenarios and development | CosyVoice 3; Chatterbox-Turbo | Single GPU host | Development only | Good quality but about 3 calls (Chatterbox) and 1 call (CosyVoice) per host |
| Third-party cloud voices | ElevenLabs; Deepgram; Cartesia cloud | None for training | Not adopted | Data leaves AWS London; ElevenLabs kept for demos only |
| Hosting | One GPU host; split services that scale separately | Split: Transcribe, SageMaker, call-handling Auto Scaling group | Selected | Scales up and down to 30 calls; nothing queues for one shared GPU |
| Front door | Existing CloudFront; new distribution | Existing CloudFront | Selected | Reused without affecting other services |
| Region and data | eu-west-2 only | All processing in AWS London | Selected | AI Factory residency rule; AI-services opt-out still to confirm |
| Testing | Scripted synthetic speech; real recordings; trainer sessions | Harness in `tests/voice/`, then real recordings and UAT | Selected | Repeatable on every change; real voices still to test |

Detail and evidence for each choice: decision log D1 to D10 and the test approach.
