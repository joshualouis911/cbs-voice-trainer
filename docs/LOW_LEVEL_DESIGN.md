# AI Telephony Voice Simulator — Low-Level Design (LLD)

**Classification:** Official  
**Target Environment:** AWS `eu-west-2` (London)  
**Compliance Baseline:** *AI Telephony Voice Simulator: Agreed Scope (v1)* & *DWP Core AI HLD Checklist*  
**Status:** Draft for Architect & Technical Review  

---

## 1. Purpose & Scope

This Low-Level Design (LLD) defines the production MVP architecture, data model, authentication/RBAC, Core AI integration, scenario lifecycle, and API contracts for the **AI Telephony Voice Simulator**.

It defines a maintainable, assurance-ready application design covering:
- **DynamoDB-backed MVP Authentication, User Management & RBAC** (`Trainee`, `LearningCoach`, `Admin`), with a clean migration path to Microsoft Entra ID.
- **Database-backed Scenario Lifecycle** (`Draft` → `In Review` → `Published` → `Retired`) for self-service authoring and joint approval (Agreed Scope Sections 4 & 12).
- **100% Core AI LiteLLM Gateway Integration** for all generative AI / LLM calls (zero direct application-to-Bedrock calls), aligned with the DWP Core HLD Checklist.
- **Developmental Feedback & SME Quality Assurance** (Agreed Scope Sections 6 & 7) and **Accessible Dual-Mode Interaction** (Voice + Text/Assistive Mode, Section 8).

---

## 2. System Architecture & Core AI Boundary

### 2.1 Logical Architecture

```text
+-------------------------------------------------------------------------+
| Learner / Learning Coach / Admin Browser (GOV.UK Design System, WCAG)   |
|  - Voice Mode: WebRTC DSP -> 100 Hz High-Pass -> AudioWorklet (16 kHz)  |
|  - Assistive Mode: Keyboard-only Text Input + aria-live Captions        |
+------------------------------------+------------------------------------+
                                     | HTTPS / WSS (TLS 1.2+)
                                     v
+-------------------------------------------------------------------------+
| Front Door (CloudFront / ALB)                                           |
|  - Static UI + Self-hosted WASM/GOV.UK assets                           |
|  - /api/* & /ws/voice routed to Web BFF (long-lived WS timeout)         |
+------------------------------------+------------------------------------+
                                     |
                                     v
+-------------------------------------------------------------------------+
| Web BFF & Application Service (Node.js 22 / Express / ws)               |
|  - Auth & RBAC Middleware (JWT in HTTP-only Secure cookie)              |
|  - User & Scenario Management APIs                                      |
|  - Session Orchestrator, Hold/Resume, Filler Filter, Guidance & Eval    |
|  - OpenTelemetry (OTEL) Trace Exporter -> Core AI OTEL Collector        |
+------+-----------------------------+-----------------------------+------+
       | HTTPS (REST)                | WS / HTTPS (eu-west-2 VPC)  | AWS SDK
       v                             v                             v
+--------------------+  +-------------------------+  +--------------------+
| Core AI LiteLLM    |  | Speech & Voice Tier     |  | AWS Data & Secrets |
| Gateway (HTTPS)    |  | (eu-west-2 VPC)         |  | (eu-west-2)        |
| - Logical Model    |  | - Call Handler (Silero  |  | - DynamoDB (KMS +  |
|   Aliases only     |  |   VAD per-call state)   |  |   Configurable TTL)|
| - Bedrock Guardrail|  | - STT: Transcribe en-GB |  | - Secrets Manager  |
| - Presidio PII     |  |   (+ cms-uk-en-gb vocab)|  |   (LiteLLM API Key)|
| - OTEL -> Langfuse |  | - TTS: Qwen3-TTS / Polly|  | - Optional S3 (KMS)|
+--------------------+  +-------------------------+  +--------------------+
```

### 2.2 Core AI vs. Real-Time Speech Boundary
Per the **DWP Core HLD Checklist**:
- **All LLM Inference via Core AI LiteLLM (Mandatory):** Caller persona dialogue, live checklist/screen classification, and post-call developmental evaluation **must** call the **Core AI LiteLLM OpenAI-compatible REST interface** over HTTPS/TLS using assigned **logical model aliases**. Direct application-to-Bedrock (`bedrock-runtime`) calls are prohibited, and no silent fallback to unmanaged providers is permitted.
- **Real-Time Audio Streaming (STT & TTS):** Core AI LiteLLM is an HTTPS REST LLM proxy and does not carry bi-directional `16 kHz`/`24 kHz` WebSocket audio streams. Therefore, real-time **STT** (Amazon Transcribe Streaming `en-GB` with `cms-uk-en-gb` custom vocabulary; Whisper fallback) and **TTS** (Qwen3-TTS on SageMaker / Amazon Polly `en-GB` overflow) operate over private `eu-west-2` VPC endpoints behind provider interfaces—allowing seamless swap if Core AI later exposes managed speech endpoints.

---

## 3. Technology Stack

| Layer | Technology | Rationale |
| :--- | :--- | :--- |
| **Frontend UI** | React 18, Vite, `govuk-frontend` (GOV.UK Design System) | WCAG 2.2 AA compliance, consistent departmental look-and-feel, accessible forms/tables/tabs. |
| **Browser Audio** | Web Audio API (`100 Hz` `BiquadFilterNode` + `AudioWorklet` `16 kHz` PCM), optional Silero WASM | Strips low-frequency fan/AC hum; zero desktop software installation. |
| **Web BFF / API** | Node.js 22 LTS, Express, `ws`, `argon2` (or `bcryptjs`), `jsonwebtoken` | Single-runtime JS/TS alignment with React; lightweight WebSocket proxying and REST orchestration. |
| **Voice / Speech Tier** | FastAPI (Python), per-call Silero VAD, Amazon Transcribe Streaming (`en-GB`), Qwen3-TTS (SageMaker) / Amazon Polly (`en-GB`) | Supports concurrent real-time voice sessions in `eu-west-2` with UK regional accents and managed Polly overflow. |
| **AI Gateway** | Core AI LiteLLM (OpenAI-compatible REST), Bedrock Guardrails, Presidio PII, OTEL → Langfuse | Enforces model governance, PII redaction, and 30-day centralised AI tracing. |
| **Database** | Amazon DynamoDB (`eu-west-2`, On-Demand, AWS KMS, TTL enabled) | Serverless scaling, native JSON document fit for scenarios/feedback, automatic retention expiry via TTL. |
| **Secrets & Config** | AWS Secrets Manager (IAM role retrieval) + Environment Variables | Keeps LiteLLM API keys and JWT signing secrets out of code, containers, and GitLab variables. |

---

## 4. Authentication, RBAC & User Management (DynamoDB MVP)

Per Core AI HLD Section 2 (*"Keep end-user authentication in the consuming service"*), user identity and authorisation are managed by the application. For MVP, user accounts and credentials live in DynamoDB, designed with a clean interface so **Microsoft Entra ID (OIDC)** can replace password auth post-MVP without changing RBAC checks.

### 4.1 Roles & Permission Matrix

| Capability | `Trainee` | `LearningCoach` | `Admin` |
| :--- | :---: | :---: | :---: |
| Run `Published` scenarios (Voice & Text Mode) | Yes | Yes | Yes |
| View own session transcripts & developmental feedback | Yes | Yes | Yes |
| Preview `Draft` / `InReview` scenarios | No | Yes | Yes |
| Create / edit / submit scenarios (`Draft` → `InReview`) | No | Yes | Yes |
| Approve, `Publish`, or `Retire` scenarios (Sec. 4 gate) | No | No | Yes |
| Create / disable `Trainee` accounts & reset temp passwords | No | Yes | Yes |
| Create / disable `LearningCoach` & `Admin` accounts | No | No | Yes |
| View cohort trainee sessions & submit SME QA flags (Sec. 7) | No | Yes | Yes |
| Export QA & audit logs | No | Yes | Yes |

### 4.2 Security Controls for MVP Auth
- **Password Hashing:** `Argon2id` (preferred) or `bcrypt` (cost factor 12); plaintext passwords are never logged or returned.
- **First-Login & Temp Passwords:** Accounts created by a `LearningCoach` or `Admin` are flagged `mustChangePassword: true` with a one-time temporary password; login enforces password rotation before accessing any simulator route.
- **Session Tokens:** Short-lived JWT (e.g. 60 min) signed with a secret from **AWS Secrets Manager**, stored in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie (never `localStorage`).
- **Brute-Force Protection:** Track failed login attempts per account; lock account for 15 minutes after 5 consecutive failures.
- **Initial Admin Bootstrap:** An idempotent startup/CLI seed script creates the first `Admin` account from AWS Secrets Manager (`INITIAL_ADMIN_SECRET_ARN`) only when no `Active` `Admin` exists, enforcing `mustChangePassword: true` on first sign-in.

---

## 5. DynamoDB Data Model (`eu-west-2`)

All four tables use **On-Demand capacity**, **AWS KMS encryption at rest**, **Point-in-Time Recovery (PITR)**, and **DynamoDB TTL** where retention applies.

### 5.1 Table 1: `cms_voice_users`
Stores user accounts, roles, cohort assignment, and credential hashes.
- **Primary Key:** `PK: userId` (UUIDv4)
- **GSI1 (`email-index`):** `PK: email` (lowercase, unique check via `ConditionExpression: attribute_not_exists(email)`)
- **GSI2 (`role-cohort-index`):** `PK: role`, `SK: cohortId#createdAt`

| Attribute | Type | Description |
| :--- | :--- | :--- |
| `userId` | String | Partition key (UUIDv4) |
| `email` | String | Departmental email / login identifier |
| `fullName` | String | Display name |
| `role` | String | `Trainee` \| `LearningCoach` \| `Admin` |
| `cohortId` | String | Optional training cohort / intake identifier |
| `status` | String | `Active` \| `Disabled` \| `Locked` |
| `passwordHash` | String | Argon2id / bcrypt hash |
| `mustChangePassword` | Boolean | Forces password update on next login |
| `failedLoginCount` | Number | Reset to `0` on successful login |
| `lockedUntil` | String | ISO-8601 timestamp (optional) |
| `createdBy` | String | `userId` of creator |
| `createdAt` / `updatedAt` | String | ISO-8601 timestamps |

### 5.2 Table 2: `cms_voice_scenarios`
Stores versioned scenario definitions so historical sessions always match the exact version practised.
- **Primary Key:** `PK: scenarioId` (slug/UUID), `SK: version` (Number: `1, 2, 3...`)
- **GSI1 (`status-updatedAt-index`):** `PK: status`, `SK: updatedAt`

| Attribute | Type | Description |
| :--- | :--- | :--- |
| `scenarioId` | String | Partition key (e.g. `cms-angry-deo-and-hold`) |
| `version` | Number | Sort key (incremented on publish/amendment) |
| `status` | String | `Draft` \| `InReview` \| `Published` \| `Retired` |
| `isLatestPublished` | Boolean | `true` only on the active `Published` version (updated transactionally on publish so `Trainee` queries return one current version per scenario) |
| `title` / `category` / `summary` | String | Scenario metadata |
| `caller` | Map | `{ name, region, tone, voiceKey, background, opensCall, firstMessage, difficultyPrompts }` |
| `caseData` | Map | 100% synthetic fictional case attributes (`ref`, `dob`, `niNumber`, `address`, etc.) |
| `workspaceTabs` | List | Config-driven UI tabs & fields (Section 12 transferability) |
| `steps` | List | Ordered call checklist steps (`id`, `label`, `screen`, `hint`) |
| `rubric` | List | Communication criteria used by post-call evaluator |
| `createdBy` / `approvedBy` | String | Audit trail for Section 4 joint approval |
| `createdAt` / `updatedAt` | String | ISO-8601 timestamps |

### 5.3 Table 3: `cms_voice_sessions`
Owns longer-term session, transcript, and developmental feedback records (since Core AI Langfuse logs expire after 30 days).
- **Primary Key:** `PK: sessionId` (UUIDv4)
- **GSI1 (`userId-startedAt-index`):** `PK: userId`, `SK: startedAt`
- **GSI2 (`scenarioId-startedAt-index`):** `PK: scenarioId`, `SK: startedAt`
- **TTL Attribute:** `expiresAt` (Unix epoch seconds, calculated from configurable `RETENTION_DAYS` env var)

| Attribute | Type | Description |
| :--- | :--- | :--- |
| `sessionId` | String | Partition key & OTEL `correlation_id` |
| `userId` | String | Learner `userId` |
| `scenarioId` / `scenarioVersion` | String / Number | Exact scenario version practised |
| `difficulty` | String | `standard` \| `challenging` \| `complex` |
| `interactionMode` | String | `voice` \| `text-only` |
| `sttEngine` / `ttsEngine` / `voiceKey` | String | Speech configuration used |
| `modelAliases` | Map | Logical Core AI aliases used (`caller`, `guidance`, `evaluator`) |
| `startedAt` / `endedAt` | String | ISO-8601 timestamps |
| `durationSec` / `holdCount` | Number | Call duration & number of holds |
| `transcript` | List | `[{ turnIndex, role, text, ts, isFiller }]` |
| `completedChecklistIndices` | List | Auto-guided & manual checklist indices |
| `developmentalFeedback` | Map | `{ overallSummary, strengths[], areasForImprovement[], criteria[], callerFeedback }` |
| `telemetry` | Map | Per-turn latency averages (`sttMs`, `llmTtftMs`, `ttsMs`) |
| `expiresAt` | Number | DynamoDB TTL epoch (configurable) |

### 5.4 Table 4: `cms_voice_qa_reviews`
Supports Agreed Scope Section 7 (post-release periodic SME sampling, bias/accent monitoring, and prompt/scenario remediation).
- **Primary Key:** `PK: reviewId` (UUIDv4)
- **GSI1 (`status-createdAt-index`):** `PK: qaStatus`, `SK: createdAt`
- **GSI2 (`sessionId-index`):** `PK: sessionId`
- **TTL Attribute:** `expiresAt` (configurable `RETENTION_DAYS`)

| Attribute | Type | Description |
| :--- | :--- | :--- |
| `reviewId` | String | Partition key |
| `sessionId` | String | Linked `cms_voice_sessions.sessionId` |
| `reviewerId` | String | `LearningCoach` or `Admin` `userId` |
| `qaStatus` | String | `pending` \| `validated` \| `flagged_accent` \| `flagged_bias` \| `flagged_inaccurate` |
| `notes` | String | SME observations & prompt/rubric adjustment notes |
| `modelAlias` / `promptVersion` | String | Traceability to Core AI / Langfuse trace |
| `createdAt` / `updatedAt` | String | ISO-8601 timestamps |
| `expiresAt` | Number | DynamoDB TTL epoch (configurable) |

> **Audio Retention Note:** Voice audio is **transient (not stored)** in MVP. If Section 16 later approves audio retention, audio chunks will be written to a KMS-encrypted **Amazon S3 (`eu-west-2`)** bucket with an S3 Lifecycle expiry rule, storing only the `s3Key` reference in `cms_voice_sessions`.

---

## 6. Scenario Maintenance & Approval Workflow

```text
  [LearningCoach]                [Admin / Product Lead]
   Creates/Edits                    Reviews & Approves
        |                                  |
        v                                  v
    ( Draft )  --Submit-->  ( InReview )  --Approve-->  ( Published )
        ^                        |                           |
        |-----Request Changes----|                      Retire / Supersede
                                                             v
                                                        ( Retired )
```

- **Drafting & Preview:** `LearningCoach` users create or clone scenarios via a structured GOV.UK Scenario Builder form (editing caller persona, synthetic `caseData`, workspace tabs, checklist steps, and rubric). Only `LearningCoach` and `Admin` can launch `Draft` / `InReview` scenarios in preview mode.
- **Versioning & Immutability:** Editing a `Published` scenario creates a new `version` in `Draft` rather than mutating the live version in place, ensuring active trainees and historical `cms_voice_sessions` remain consistent.
- **Transferability (Section 12):** Scenarios contain zero code; new departmental organisations can import/export scenario JSON bundles via the Admin UI.

---

## 7. Core AI Integration, Guardrails & Observability

### 7.1 LiteLLM Client Specification (Web BFF)
- **Endpoint & Protocol:** `POST ${CORE_AI_LITELLM_BASE_URL}/v1/chat/completions` over HTTPS/TLS 1.2+.
- **Authentication:** Bearer token (`Authorization: Bearer <key>`) fetched at startup/rotation from **AWS Secrets Manager** (`CORE_AI_SECRET_ARN`) using the workload's IAM role.
- **Logical Model Aliases (Env-Configured, Never User-Supplied):**
  - `CORE_AI_CALLER_ALIAS` (caller persona turns)
  - `CORE_AI_GUIDANCE_ALIAS` (lightweight checklist/tab classifier)
  - `CORE_AI_EVALUATOR_ALIAS` (post-call developmental feedback)
- **Resilience & Safe Failure:**
  - Connect/request timeout: `8s` for live caller turns, `15s` for post-call evaluation.
  - Bounded retries: max `2` retries with exponential jitter (`300ms`, `900ms`) on `429` / `503` only (never retry `400`/`401`/`403` guardrail rejections).
  - Token & loop circuit-breakers: enforce `max_tokens` per request (`<= 400` live caller turn, `<= 1200` post-call evaluation), a per-session turn cap (`MAX_SESSION_TURNS`, e.g. `60`), and a hard call duration cap (`MAX_SESSION_DURATION_MIN`, e.g. `20`) to prevent runaway loops or unbounded spend.
  - Safe failure: If Core AI returns a guardrail block or outage, return a safe user-facing message (e.g. *"Caller service temporarily unavailable — please retry or switch to Text fallback"*); **never** bypass Core AI to call Bedrock directly.

### 7.2 Guardrails, PII & Schema Validation
- **Central Guardrails & Presidio:** Rely on Core AI's centrally enforced Amazon Bedrock Guardrails and Presidio PII redaction (never pass parameters attempting to disable or override them).
- **Prompt Minimisation:** Send only the current scenario's synthetic context and conversation turns (exclude user emails, `userId`s, or secrets from prompts).
- **Output Validation:** Validate all structured JSON outputs (`/api/classify`, `/api/evaluate`) against strict schemas before returning to the browser; reject or safely repair malformed JSON and strip any numerical pass/fail fields.

### 7.3 Observability (OTEL → Langfuse)
- Every session generates a `correlation_id` (`sessionId`) propagated across WebSocket turns, guidance calls, and post-call evaluation.
- Export OpenTelemetry spans to the **Core AI OTEL Collector** with safe metadata attributes only: `application`, `environment`, `team`, `use_case`, `model_alias`, `prompt_version`, `correlation_id`, `workflow_step` (never log raw PII, auth cookies, or API keys).

### 7.4 Threat Model & Cryptographic Assurance
- **Threat Model Coverage (Pre-Build Sign-off):** Prompt injection / persona jailbreak (mitigated via server-side prompt construction, strict JSON schema validation, and Core AI Bedrock Guardrails), cross-cohort data access (mitigated via server-side RBAC on every DynamoDB query), and WebSocket/audio DoS (mitigated via JWT-authenticated upgrade, frame-size limits, and `MAX_SESSION_DURATION_MIN`).
- **Cryptographic Compliance:** TLS 1.2+ in transit and AWS KMS at rest across DynamoDB and Secrets Manager; any non-FIPS algorithm usage (if applicable to speech/audio dependencies) must be logged as an approved cryptographic exception with InfoSec before `prod` go-live.

---

## 8. API & WebSocket Contracts

### 8.1 Authentication & User Management
- `POST /api/auth/login` — Validates email/password against `cms_voice_users`, checks lock status, sets `HttpOnly` JWT cookie.
- `POST /api/auth/logout` — Clears session cookie.
- `POST /api/auth/change-password` — Required when `mustChangePassword === true`.
- `GET /api/auth/me` — Returns `{ userId, fullName, role, cohortId }` (never `passwordHash`).
- `GET /api/users` *(Coach/Admin)* — Lists users filtered by `cohortId` / `role`.
- `POST /api/users` *(Coach/Admin; role-scoped)* — Creates `Trainee` (or `LearningCoach` for `Admin`) with temporary password.
- `PATCH /api/users/:id` *(Coach/Admin)* — Enable/disable account or update cohort.
- `POST /api/users/:id/reset-password` *(Coach/Admin)* — Issues new temporary password & sets `mustChangePassword: true`.

### 8.2 Scenarios, Sessions & SME QA
- `GET /api/scenarios` — Returns `Published` scenarios for `Trainee`; all statuses for `LearningCoach` / `Admin`.
- `POST /api/scenarios` *(Coach/Admin)* — Creates `Draft` scenario (`version: 1`).
- `PUT /api/scenarios/:id` *(Coach/Admin)* — Creates new `Draft` version or updates existing `Draft`.
- `PATCH /api/scenarios/:id/status` *(Coach: `Draft->InReview`; Admin: `InReview->Published|Retired`)* — Enforces approval workflow.
- `WS /ws/voice` *(Authenticated)* — Streams `16 kHz` PCM audio + `start_session`, `set_hold`, `end_session` events; enforces server-side max session duration cap.
- `POST /api/chat-turn` *(Authenticated)* — Assistive Text Mode turn routed via Core AI LiteLLM.
- `POST /api/evaluate` *(Authenticated)* — Generates & persists developmental feedback in `cms_voice_sessions`.
- `GET /api/sessions` — Own sessions for `Trainee`; cohort sessions for `LearningCoach` / `Admin`.
- `POST /api/qa-reviews` & `GET /api/qa-reviews` *(Coach/Admin)* — Creates/lists Section 7 SME QA flags & exports JSON audit bundles.

---

## 9. Runtime & Infrastructure Integration Contract (For DevOps)

To keep infrastructure-as-code ownership cleanly with DevOps while meeting **Core AI HLD Sections 6–8**, the application requires:
1. **Compute & Networking (`eu-west-2`):** Containerised `web` (Node 22) and `voice` (FastAPI) services in private subnets behind an ALB/CloudFront; ALB idle timeout `>= 600s` (prefer `3600s`) and sticky sessions for `/ws/voice`.
2. **IAM & Secrets:** Workload IAM role granting read access to `CORE_AI_SECRET_ARN` in AWS Secrets Manager, `dynamodb:*` scoped to the 4 `cms_voice_*` tables, `kms:Decrypt/GenerateDataKey` on the table KMS key, and `transcribe:StartStreamTranscription` / `polly:SynthesizeSpeech` / `sagemaker:InvokeEndpoint` for the speech tier.
3. **Environment Segregation:** Isolated `dev`, `test`, `staging`, and `prod` accounts/environments, each with its own Core AI LiteLLM key, model aliases, and DynamoDB tables.
4. **CI/CD & Continuity:** GitLab CI/CD pipeline running `npm test`, `vite build`, SAST/dependency/container/IaC scanning, and promotion gates; DynamoDB PITR & multi-AZ ECS tasks aligned to continuity targets (RTO `<= 1 hr`, RPO `<= 24 hr`).
5. **Offboarding & Decommissioning:** User offboarding sets `cms_voice_users.status = Disabled` and revokes active session cookies; environment teardown revokes Core AI LiteLLM keys, exports any retained QA audit logs, and schedules DynamoDB table and KMS key deletion per the approved retention policy.

---

## 10. Open Decisions & Confirmations Required Before Build

| ID | Area | Decision / Confirmation Needed | Owner |
| :--- | :--- | :--- | :--- |
| **OD-1** | **Data Retention (Sec. 16)** | Confirm exact `RETENTION_DAYS` value for DynamoDB TTL on `cms_voice_sessions` and `cms_voice_qa_reviews` (must account for Core AI's 30-day Langfuse limit). | Product Manager & DPIA Lead |
| **OD-2** | **Core AI Speech Onboarding** | Confirm whether STT (Transcribe) & TTS (Qwen3-TTS / Polly) remain on `eu-west-2` VPC endpoints in our consuming account or will be onboarded behind Core AI. | Core AI Platform & Solution Architect |
| **OD-3** | **Audio Recording (Sec. 16)** | Confirm MVP remains transcript-only (audio transient) or requires S3 KMS storage. | Product Manager & InfoSec |
| **OD-4** | **Cohorts & Reporting (Sec. 16)** | Confirm whether `LearningCoach` sees individual Trainee transcripts/feedback or anonymised/cohort-aggregated views only. | L&D Lead & Product Manager |
| **OD-5** | **Entra ID Migration Timeline** | Confirm target phase to replace DynamoDB MVP password auth with Departmental Microsoft Entra ID (OIDC). | Product Manager & DevOps |
