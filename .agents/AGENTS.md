# ZERO WORKSPACE BRANCHING / ZERO REPOSITORY INVOCATION (MANDATORY)
- **ALREADY IN WORKSPACE:** You are executing directly inside the existing, active repository.
- **STRICT PROHIBITION:** You MUST NEVER run `git clone`, `git init`, `git worktree add`, or create new repository folders.
- **NO SUBAGENTS / NO BUREAUCRACY:** Do NOT spawn subagents, do not spawn background coordinators, and do not create branched workspaces. Work directly and immediately on the files in this directory.

# Nerd Tutors Workspace Specifications

> [!IMPORTANT]
> **AUTHORITATIVE SYSTEM ARCHITECTURE & DOCUMENTATION REPOSITORY (`docs/system/`)**:
> The detailed, production-grade architecture guides, protocol specifications, data models, and API contracts for this system are permanently maintained inside [docs/system/](docs/system/). Any agent or developer working on this codebase MUST consult the corresponding guide in `docs/system/` before modifying subsystem logic:
> - **Admin Portal & Batch Evaluator**: [docs/system/01-admin-portal.md](docs/system/01-admin-portal.md)
> - **Student Dashboard & Performance Matrix**: [docs/system/02-dashboard-analytics.md](docs/system/02-dashboard-analytics.md) & [docs/system/dashboard-matrix.md](docs/system/dashboard-matrix.md)
> - **Evaluation Engine & OCR Pipeline**: [docs/system/03-evaluation-ocr-engine.md](docs/system/03-evaluation-ocr-engine.md) & [docs/system/evaluation-ocr.md](docs/system/evaluation-ocr.md)
> - **Serverless APIs (`batch-evaluate`, `ocr-evaluate`, `create-cache`)**: [docs/system/04-serverless-apis.md](docs/system/04-serverless-apis.md) & [docs/system/auxiliary-apis.md](docs/system/auxiliary-apis.md)
> - **Firestore Data Schemas & Models**: [docs/system/05-firestore-data-models.md](docs/system/05-firestore-data-models.md) & [docs/system/data-schemas.md](docs/system/data-schemas.md)

## 1. Evaluation & OCR Grading Standards (`api/ocr-evaluate.js`)
* **Strict Evaluation Standard:** The evaluation prompt MUST prioritize strict, objective moderator rules (strict MCQ option matches, zero marks for off-topic content, terminology/spelling check penalties, brevity caps, etc.). Do not relax these into proportional/moderate rubrics.
* **Safety Nets:** Clamping of individual scores to `[0, maxMarks]` and programmatic sum recalculation is enforced at the end of the API handler to ensure mathematical correctness.
* **Rephrased Model Answers:** The API schema expects a student-friendly, simplified 2-3 sentence `modelAnswer` based on the marking scheme.

## 2. Dashboard & Report Card Layout
* **Side-by-Side Split Panel:** The default report card preview and printed PDF layout (used in `results.html`, `ocr-scan.html`, `settings.html`, and `admin.js`) displays a split screen:
  * **Left Side:** Final Score block, grade/performance metrics, badge counts (Correct, Partial, Incorrect).
  * **Right Side:** Question-by-Question performance badges grid (Checks, Exclamations, Crosses) and dynamic legend.
* **Print Styling:**
  * `@page { size: A4 portrait; margin: 8mm 10mm; }` is used inside printing style blocks to enforce standard narrow PDF borders.
  * In `@media print`, `body` is styled with `margin: 0 !important; padding: 0 !important;` so `@page` controls the narrow print boundary cleanly without double margins.
  * Ensure color backgrounds print by applying `-webkit-print-color-adjust: exact !important;` and `print-color-adjust: exact !important;`.
  * The evaluation date goes in the top metadata table (date-only via `.toLocaleDateString()`), and the detailed evaluation time (via `.toLocaleTimeString()`) is placed at the bottom of the left Final Score card to preserve clean formatting.

## 3. Data Export & Filtering Console (`dashboard.html` / `dashboard.js`)
* Use a clean, advanced filter box on the student dashboard that filters by Class (10th vs 12th) and dynamically updates available sessions.
* Export outputs as a single unified CSV containing structured test session details rather than multiple fragmented cards.

## 4. Comprehensive System Memory (Implementation Log)

This section contains the exact implementations, structures, and business logic created to prevent any context loss across sessions.

### A. API Authentication (hardened)
* **Purpose**: Only verified callers may use the paid AI endpoints. There are NO hardcoded passwords, secrets or admin-email fallbacks anywhere in the code.
* **Accepted credentials** (`verifyAuth()` in [api/_security.js](api/_security.js)):
  1. **Firebase ID token** (`Authorization: Bearer <idToken>`), verified with RS256 against Google's securetoken certs and checked for `aud`/`iss` = Firebase project (`FIREBASE_PROJECT_ID`, default `nerd-tutors-001`), `exp`, `iat`, `sub`. The user is **admin** only if `email_verified` is true and the email is in `HARDCODED_ADMIN_EMAILS` / `ADMIN_EMAILS`. Anonymous Firebase users are authenticated but rate limited.
  2. **HMAC-signed gate token** (`X-Gate-Token`, or `Authorization: Gate|Bearer <token>`) issued by [api/verify-gate.js](api/verify-gate.js). The username must still be a registered credential (removing it revokes its tokens). Gate users are treated as admin.
* **Never accepted**: `X-User-Email` or any other unverified header, plain base64 `username:password` tokens, `admin:<anything>` style tokens.
* **Secrets come only from env vars**: `GATE_SECRET` (min 32 chars) and `GATE_CREDENTIALS` (`user1:pass1,user2:pass2`). In production, gate login fails closed (`/api/verify-gate` returns 503) until both are set. The previously published default secret and passwords are refused in production. In development a random per-process secret is used if `GATE_SECRET` is unset.
* **Frontend**: [js/client-auth.js](js/client-auth.js) `getNerdAuthHeaders(extra, { allowAnonymous })` reads the Firebase session itself and sends its ID token (plus a signed gate token if one is stored). Student-facing pages (`ocr-scan.html`, `test.html` via `gemini-config.js`) pass `allowAnonymous: true` so visitors are signed in anonymously and rate limited. Do not reintroduce hardcoded tokens or email headers.
* **Admin-only endpoints**: `batch-evaluate`, `manage-gate`, `check-vertex`. All other AI endpoints require an authenticated caller.

### B. In-Place Firestore Re-Evaluation
* **Purpose**: Allow moderators to re-submit a student's answer sheet to correct grading anomalies or modify rules without generating duplicate test result entries.
* **Component Map**:
  - [ocr-scan.html](ocr-scan.html):
    - Stores the initial submission's Firestore document ID in `currentSavedResultId` and the input payload string in `lastPayloadString`.
    - Displays a `🔄 Re-evaluate` button in the print actions panel after grading finishes.
    - Click event triggers `api/ocr-evaluate` with the cached payload, then updates the existing Firestore document in-place using `updateDoc()` and re-renders the updated report card without duplication.

### C. Programmatic Grading Override System
* **Purpose**: Compensate for cognitive limits in smaller Vision-OCR models by programmatically enforcing strict academic board standards.
* **Logic Location**: Inside the results parsing loop in [api/ocr-evaluate.js](api/ocr-evaluate.js#L520-L560).
* **Rule Overrides**:
  1. **Strict MCQ check**: Checks if `maxMarks === 1` AND question identifiers contain `"mcq"` or represent `Q1` to `Q8`. If the feedback text contains negative words (e.g. `"incorrect"`, `"wrong"`, `"should be"`, `"instead of"`, `"0/1"`), it forces `resObj.score = 0`. This keeps composite sections (like `Section A` worth 8 marks) safe from block-wide wipeouts.
  2. **Off-Topic check**: Checks if `maxMarks <= 3` (individual subjective questions) AND feedback contains `"off-topic"`, `"unrelated"`, or `"does not address"`. If matched, forces `resObj.score = 0` (strict zero marks).
  3. **Math Clamping**: Programmatically forces `resObj.score` into `[0, maxMarks]` and recalculates `totalScore` as the mathematical sum of all questions.

### D. Mobile Camera Upload Integration
* **Purpose**: Resolve the mobile OS browser bug where the `multiple` attribute disables the native camera capture menu.
* **Component Map**:
  - [ocr-scan.html](ocr-scan.html):
    - HTML has two inputs: `#fileInput` (multiple, accept="image/*") and `#cameraInput` (accept="image/*", capture="environment").
    - UI dropzone contains two buttons: `📷 Open Camera` and `📁 Choose Files`.
    - Event handlers map both inputs to the unified `handleFiles` function, allowing students to capture images page-by-page sequentially using the camera, accumulating them in the upload queue.

---

## 5. Direct Single-Pass Vision Architecture (Gemini 4 Argon Primary + Gemini 3.8 Flash Backup)
* **Strategy**:
  * **Primary Evaluator (`gemini-4-argon`)**: Google's frontier deep-reasoning multimodal model.
    * **Direct Single-Pass Vision (Default Primary)**: Directly processes high-resolution student answer sheets (`mediaResolution: "MEDIA_RESOLUTION_HIGH"`), reasoning over handwritten answers, layout, and diagrams against questions and the CBSE 2.0 deterministic rules matrix ([api/cbse-rules.json](api/cbse-rules.json)) in a single API round-trip with qualitative `thinkingConfig: { thinkingLevel: "low" }`.
    * **Latency & Cost Optimization**: Single-Pass completes evaluations in **~8–12 seconds** (down from 100s+ in Dual-Pass), cuts token usage by over 65% (~8k–10k vs 33k tokens), and reduces evaluation cost from ₹11.03 to ~₹3.00 per paper with identical board-grade accuracy.
    * **Optional Forced Dual-Pass**: Preserved via `body.forceDualPass === true` if explicit text transcription is ever needed.
  * **Resilient Failover Backup (`gemini-3.8-flash`)**:
    * If `gemini-4-argon` encounters rate limits (429), server errors (503/504), or regional unavailability, the system automatically and seamlessly fails over to `gemini-3.8-flash` Direct Single-Pass (and subsequent Dual-Pass if required).
    * `result.modelUsed` and `result.backupModelActivated` track the exact model path executed for full observability.
* **Core File**: [api/ocr-evaluate.js](api/ocr-evaluate.js).

---

## 6. Gate Passwords Management & Access Keys Registry
* **Source of truth**: the `GATE_CREDENTIALS` Vercel env var. Those entries are read-only in the admin UI.
* **Component Map**:
  - [api/manage-gate.js](api/manage-gate.js): Admin-only API (`add`, `update`, `delete`, `sync`, `GET`). It manages only the runtime credentials file (`/tmp/gate-credentials.json` on Vercel, which is per-instance and temporary). It never returns passwords and never seeds default credentials.
  - [api/verify-gate.js](api/verify-gate.js): Validates passwords against env + runtime credentials and returns HMAC-signed tokens. Throttles repeated failed logins per IP.
  - [js/admin-modules/gate-manager.js](js/admin-modules/gate-manager.js): Admin UI for the Firestore `gateCredentials` registry and `/api/manage-gate`.
  - `api/gate-credentials.json` is git-ignored and must never be committed.

---

## 7. Question-Wise Student Performance Matrix (`dashboard.html` / `js/matrix-manager.js`)
* **Purpose**: Comprehensive item-response grid displaying Question Numbers (Q1..Q34) as rows and individual Students as columns with awarded marks, class accuracy rates, and cell drilldown drawers.
* **Component Map**:
  - [dashboard.html](dashboard.html): Added `#matrixPage` section and sidebar navigation item `#matrix`.
  - [js/matrix-manager.js](js/matrix-manager.js): Core matrix data engine with natural question sorting (`Q1`, `Q2` ... `Q10`, `Q17(i)`, `Q17(ii)`, `Q34b(ii)`), dynamic session filtering, toughest/easiest question detection, and CSV export.
  - [dashboard.css](dashboard.css): Sticky question column and header styling with green/amber/red performance pills.

---

## 8. No Gate Login Page (Anonymous, Rate-Limited Student Access)
* **No Gate Redirects:** `gate-guard.js` is a no-op and `login-gate.html` immediately redirects to `ocr-scan.html`. Students are never sent to a gate login screen.
* **But APIs are NOT unauthenticated:** student pages sign in anonymously with Firebase and send the ID token, so evaluations are authenticated and rate limited (`RATE_LIMIT_PER_MINUTE`, default 3; `RATE_LIMIT_PER_DAY`, default 25). Unlimited use requires signing in as an admin (verified admin email) or a signed gate token. See section 4A.
* **Preservation of User Work:** If any network anomaly occurs on the frontend, the UI must NEVER discard uploaded files, student details, or cached state. Everything must be safely preserved in memory.

---

## 9. Deterministic Evaluation, Seed Pinning & Binary MCQ Hard-Lock
* **Deterministic Seed Pinning:** `generationConfig` in `api/ocr-evaluate.js` and `api/evaluate.js` is hard-locked with `seed: 42` and `temperature: 0.0` to eliminate non-deterministic variance across repeated evaluations of identical student papers.
* **Strict Binary MCQ Gate & Dynamic Detection:** MCQs are dynamically detected for either `0.5` or `1.0` marks from the question paper/marking scheme. Scoring is strictly all-or-nothing binary (`score = maxMarks` if correct, `score = 0.0` if wrong). MCQs can NEVER be inflated to 2+ marks or given fractional partial marks.
* **Mathematical Sum Invariant & Question Weight Safeguard:** Prompt contains an explicit pre-flight audit example teaching the model that sum discrepancies must be reconciled by restoring Section B/C descriptive questions (e.g. 4 marks each), never inflating MCQs. In addition, regex safeguards in JavaScript programmatically restore descriptive question weights (e.g. Q7–Q12 restoring to `maxMarks = 4.0`).

---

## 10. Defend/Refute Stance Governance & Feedback Token Optimization
* **Defend vs Refute Stance Enforcement:** When an exam question requires students to Defend or Refute a statement, choosing the incorrect stance is a fatal premise error. It is capped to a maximum of 1.0 mark in both the system prompt and programmatically via `wrongStance` detection in `api/ocr-evaluate.js`.
* **Strict Objective Marking (No Leniency):** Eliminates unwarranted full marks on subjective questions; answers missing core technical keywords or value points receive immediate 0.5 to 1.0 mark deductions, aligning with strict human board moderators.
* **Feedback Token Budget:** Individual question feedback is strictly capped at 15 words, and improvement recommendations are limited to a maximum of 2 concise items (max 15 words each).
---

## 11. Google Gemini Asynchronous Batch API (50% Cost Reduction Architecture)
* **Official 50% Batch Discount:** Google's Batch API evaluates bulk requests asynchronously at an official 50% discount on both prompt and candidate tokens compared to standard generation.
* **Inline Requests vs Input Files:**
  * **Inline Requests (`ai.batches.create` with `src: inlinedRequests`):** Ideal for payloads under 20MB. An array of `GenerateContentRequest` objects containing contents, system instructions, and structured schemas (`responseMimeType: 'application/json'`). Results are retrieved via `dest.inlinedResponses`.
  * **Input Files (JSONL via File API):** For massive multi-gigabyte sets (up to 2GB), requests are written line-by-line (`{"key": "req-1", "request": {...}}`), uploaded via File API (`ai.files.upload`), and evaluated with output written to a completed destination file.
* **Job States & Lifecycle:**
  * `JOB_STATE_PENDING`: Enqueued in Google Cloud's distributed scheduler.
  * `JOB_STATE_RUNNING`: Active processing underway.
  * `JOB_STATE_SUCCEEDED`: Evaluation complete. Results ready for download/extraction.
  * `JOB_STATE_FAILED`: Unrecoverable execution error.
  * `JOB_STATE_CANCELLED`: Job aborted by client.
  * `JOB_STATE_EXPIRED`: Job exceeded 48-hour execution window.
* **Polling & Webhook Retrieval:**
  * Client polls via `ai.batches.get({ name: batchJob.name })` or subscribes to webhook event `batch.succeeded`.
  * Results are extracted from `batchJob.dest.inlinedResponses` (or file buffer if file-based), parsed through CBSE zero-error safety nets (clamping, binary MCQ hard-lock, defend/refute caps), and batch-inserted into Firestore `testResults`.

---

## 12. Six-Layer Context & Instruction Architecture
The AI receives instructions exclusively through a decoupled 6-layer hierarchy to prevent prompt bloat and token duplication:
1. **Layer 1: Exam Session Paper & Key:** Questions, official CBSE marking scheme, and maximum marks (stored in Google Context Cache).
2. **Layer 2: Teacher Override Directives (`otherInstructions`):** Allow-listed teacher preferences for that specific test session (stored in Google Context Cache).
3. **Layer 3: Universal CBSE Board Guardrails:** Strict binary MCQs (1 or 0, never fractional), Defend/Refute stance caps, value points over rigid terminology, zero language/spelling deductions in non-language subjects, 15-word feedback budget, math sum invariant, and unattempted question detection (stored in Google Context Cache).
4. **Layer 4: Targeted Subject Directives (`cbse-rules.json`):** Dynamically filtered by session subject (`ECONOMICS_030`, `ACCOUNTANCY_055`, `BUSINESS_STUDIES_054`, or `SOCIAL_SCIENCE_087`). Irrelevant subjects are strictly excluded to avoid cognitive cross-contamination.
5. **Layer 5: Cognitive Thinking Guardrails:** Pinned `thinkingLevel: "medium"`, 1-step MCQ verification, anti-discursive thinking rules preventing verbatim essay transcription in internal thoughts (stored in Google Context Cache).
6. **Layer 6: Mandatory Output JSON Schema:** Rigid JSON structure (`totalScore`, `maxMarks`, `overallFeedback`, `improvements`, `results: [...]`) enforced with `responseMimeType: 'application/json'`.

* **Anti-Duplication Rule for Live Prompts:** When `cachedContentId` is active, the runtime prompt sent with student images MUST remain ultra-lean (~30 tokens) and NEVER repeat the thinking guardrails, teacher overrides, or CBSE rules, as they already exist in Google's active memory.

---

## 13. Academic Research Benchmarks vs. NerdTutors Implementation Matrix
Derived from the 23 Oct 2026 academic study *"Reliable AI Marking of Handwritten Exam Sheets: Failures and Fixes"*:

| Research Vulnerability & Best Practice | NerdTutors Production Defense | Implementation Status |
|---|---|---|
| **Invented weights & sum mismatches** | Deterministic JavaScript clamp (`0 <= score <= maxMarks`) and programmatic sum recalculation | ✅ Active in `api/ocr-evaluate.js` |
| **MCQ over-award & lenient partial marks** | Strict binary code gate: MCQs dynamically locked to 0.5 or 1.0; wrong option letter forced to `score = 0.0` | ✅ Active in `api/ocr-evaluate.js` |
| **Student prompt injection (hidden/visible)** | Student image/text fenced as untrusted data; explicit anti-injection system prompt; strict schema-only output | ✅ Active in `api/ocr-evaluate.js` |
| **Stance error on Defend/Refute questions** | Wrong stance automatically capped to maximum 1.0 mark in prompt and JavaScript | ✅ Active in `api/ocr-evaluate.js` |
| **Prompt caching of paper & scheme** | Google Cloud Vertex AI Context Caching (75% token discount); student images placed after cached prefix | ✅ Active in `api/create-cache.js` |
| **Batch API evaluation (50% discount)** | Asynchronous Batch Prediction API with status polling and Firestore sync | ✅ Active in `api/batch-evaluate.js` |
| **Run-to-run variance at temperature 0** | Locked `temperature: 0.0` AND hard-pinned `seed: 42` across all API calls | ✅ Active in `api/ocr-evaluate.js` |
| **Blank & skipped question hallucinations** | Explicit presence check: omitted questions forced to `score: 0` with "The question was not attempted" | ✅ Active in `api/ocr-evaluate.js` |
| **Transcriber over-correction hiding mistakes** | Gemini 4 Argon Direct Single-Pass Vision reads raw handwriting directly against rubric without autocorrecting | ✅ Active in `api/ocr-evaluate.js` |

---

## 14. The Chronological Grading Engine Evolution & Token Optimization Odyssey

The evaluation subsystem underwent a documented evolution across 118 commits (`M167` through `M284`), solving high latency, transcriber hallucinations, and severe token bloat to achieve an optimized production grading engine.

### The 5+1 Historical Phases

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ Phase 1: Dual-Pass Synchronous Pipeline (M167–M184)                                    │
│ OCR Transcribe -> LLM Grade | ~100s latency | 33,000 tokens | ₹11.03 / student paper   │
└──────────────────────────────────────────┬─────────────────────────────────────────────┘
                                           │
                                           ▼
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ Phase 2: Direct Single-Pass Multimodal Vision (M185–M189)                              │
│ Gemini 4 Argon reads handwriting directly | 8–12s latency | ~9,000 tokens | ~₹3.00     │
└──────────────────────────────────────────┬─────────────────────────────────────────────┘
                                           │
                                           ▼
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ Phase 3: Vertex AI Asynchronous Batch Predictions (M248–M269)                          │
│ 50% official Google Cloud discount | 30–100 papers asynchronously | Benchmark: ₹4.00   │
└──────────────────────────────────────────┬─────────────────────────────────────────────┘
                                           │
                                           ▼
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ Phase 4: Forensic Token & Cost Crisis (M262–M273)                                      │
│ Baseline Run 1: 19,931 tokens | ₹7.40 / paper | Multi-tile vision & thinking explosion │
│ Failed Low-Thinking Attempt (M272): Starved reasoning, marks collapsed 24/30 -> 19/30   │
└──────────────────────────────────────────┬─────────────────────────────────────────────┘
                                           │
                                           ▼
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ Phase 5: The Cost-Cutting Optimization Sprint (M279–M284)                              │
│ • M279: Zero-Feedback Mandate on full-mark answers (candidate output: 1,335 -> 771)    │
│ • M280: Marking-scheme deduplication (prompt text: 9,396 -> 6,433)                     │
│ • M281/M282: 768px Medium Resolution 1-Tile Lock (image tokens: 6,552 -> 3,192)        │
│ • M283: Positive forward reasoning directives & universal header matching             │
│ • M284: Stripping thinkingTrace and usageMetadata from database payloads               │
└──────────────────────────────────────────┬─────────────────────────────────────────────┘
                                           │
                                           ▼
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ Phase 6: Final Production Ground Truth Benchmark (Job 5211983770504134656)             │
│ 10,396 tokens | ₹2.57 / 6-page paper (65.3% net savings) | 24.0 / 30 100% board grade │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

### Empirical Ground Truth Comparison (6-Page Class XII Accountancy Paper)

| Metric | Phase 1 (Dual-Pass) | Phase 4 Baseline (Run 1) | Phase 4 Low-Thinking (M272) | Phase 6 Final Production (M284) |
|---|---|---|---|---|
| **Model** | Flash + Kimi/Argon | `gemini-4-argon` | `gemini-4-argon` | `gemini-4-argon` |
| **Thinking Level** | N/A | `"medium"` (unconstrained) | `"low"` (starved) | `"medium"` (forward guided) |
| **Vision Resolution** | Uncompressed | 1200px Multi-tile | 768px Medium | **768px Single-Tile (`MEDIUM`)** |
| **Text Prompt Tokens** | ~18,000 | 9,396 | 9,227 | **6,433 (-31.5%)** |
| **Image Tokens** | ~8,000 | 6,552 (1,092/pg) | 3,192 (532/pg) | **3,192 (532/pg, -51.3%)** |
| **Total Prompt Tokens** | ~26,000 | 15,948 | 12,419 | **9,625 (-39.6%)** |
| **Output Candidates** | ~4,500 | 1,335 | 1,500 | **771 (-42.2%)** |
| **Total Billable Tokens**| **~33,000** | **19,931** | **14,602** | **10,396 (-47.8%)** |
| **Cost per 6-Page Paper**| **₹11.03** | **₹7.40** | **₹4.48** | **₹2.57 (65.3% net savings)** |
| **Grading Accuracy** | Inconsistent | 24.0 / 30 | 19.0 / 30 (FATAL ERROR) | **24.0 / 30 (100% EXACT)** |

---

## 15. Google Cloud Vertex AI Asynchronous Batch Architecture & Operational Invariants

The production batch engine in [api/batch-evaluate.js](api/batch-evaluate.js) and [js/admin-modules/bundle-evaluator.js](js/admin-modules/bundle-evaluator.js) enforces six core invariants:

1. **768px Single-Tile Geometric Lock**:
   - Client image downscaling in `readAndCompressImage(file, maxDim = 768, quality = 0.80)`.
   - Vertex AI generation config locked with `mediaResolution: "MEDIA_RESOLUTION_MEDIUM"`.
   - Every 768px page fits into **exactly 1 vision tile (258 text-equivalent tokens)**, eliminating multi-tile boundary fragmentation while preserving razor-sharp handwriting legibility.
2. **Marking-Scheme Priority & Prompt Deduplication**:
   - If `markingScheme` is supplied, it completely supersedes `questions` in the prompt payload, saving ~3,000 prompt tokens per student request.
3. **Zero-Feedback Mandate for Full Marks**:
   - Prompt directive: Answers earning `score === maxMarks` must return `"feedback": ""` and `"improvements": []`.
   - Deterministic programmatic clamp in `api/batch-evaluate.js` wipes feedback on full-mark items, saving 500–1,200 output tokens per paper.
4. **Positive Forward Step-by-Step Reasoning Directives**:
   - Avoids negative prohibitions ("Never chat / Do not deliberate") which trigger cognitive deliberation overhead.
   - Uses positive sequential instructions: *"Begin immediately with Question 1, Item 1... award due marks in a single step... advance sequentially"*.
   - Retains `thinkingLevel: "medium"` to safeguard complex multi-step accounting ledger accuracy.
5. **Universal Header Matching**:
   - Dynamic label alignment: matches question identifiers and weights directly to Marking Scheme headers, preventing composite grouping errors.
6. **Payload & Storage Hygiene**:
   - Strips `thinkingTrace` and `usageMetadata` from Firestore document writes in [bundle-evaluator.js](js/admin-modules/bundle-evaluator.js), keeping database footprints lean and fast.

---

## 16. Master Documentation Index & System Architecture Map

All system specifications and operational runbooks are maintained across the following authoritative documentation files:

| Documentation Guide | Clean Repository Path | Key Contents & Operational Scope |
|---|---|---|
| **Admin Portal & Batch Registry** | [docs/system/01-admin-portal.md](docs/system/01-admin-portal.md) | Paper Bundle Evaluator, 768px canvas compression, asynchronous batch dispatch, student renaming, reverse-chronological batch registry. |
| **Dashboard & Matrix Analytics** | [docs/system/02-dashboard-analytics.md](docs/system/02-dashboard-analytics.md) | Item-response matrix (Q1..Q34), cohort performance, score distribution graphs, student drilldown drawers. |
| **Evaluation & OCR Engine** | [docs/system/03-evaluation-ocr-engine.md](docs/system/03-evaluation-ocr-engine.md) | Dual operational modes (Interactive Single-Pass vs Asynchronous Batch), resolution strategies, Zero-Feedback Mandate. |
| **Serverless API Endpoints** | [docs/system/04-serverless-apis.md](docs/system/04-serverless-apis.md) | Full contract specifications for `api/ocr-evaluate.js`, `api/batch-evaluate.js`, `api/create-cache.js`, `api/extract-pdf.js`. |
| **Firestore Data Schemas** | [docs/system/05-firestore-data-models.md](docs/system/05-firestore-data-models.md) | Document data schemas for `testSessions`, `testResults`, `questions`, `gateCredentials`, payload hygiene rules. |
| **Auxiliary APIs & Cloud Engines** | [docs/system/auxiliary-apis.md](docs/system/auxiliary-apis.md) | Vertex AI Batch API implementation details, JSONL generation, service account auth, cost formulas. |
| **Evaluation Architecture Deep Dive**| [docs/system/evaluation-ocr.md](docs/system/evaluation-ocr.md) | Multimodal visual reasoning mechanics, academic benchmarks, deterministic clamp invariants. |



