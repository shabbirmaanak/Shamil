# Al-Jisr Document OCR — Business Logic & System Architecture Specification

---

## 1. Executive Summary & Purpose

The **Al-Jisr Document OCR** system is an enterprise-grade paleographic digitization, transcription, and human-in-the-loop Ground-Truth engine purpose-built for **Lisan al-Da'wat (لسان الدعوة - LSD)** manuscripts, lithographs, circulars, and community literature.

### Core Objectives
1. **Accurate Paleographic OCR:** Digitize historical and contemporary LSD printed texts, handling complex typography, Nastaliq/Naskh ligatures, and diacritics.
2. **The Ground-Truth Flywheel:** Convert every user reading session into verified fine-tuning data pairs (image crop $\rightarrow$ validated LSD text) for proprietary Vertex AI / HuggingFace model training.
3. **Zero-Trust Resource & Quota Accounting:** Prevent billing abuse through server-side document verification prior to queueing.
4. **Honest Confidence Architecture:** Expose model uncertainty transparently to readers rather than masking hallucinated readings.

---

## 2. System Actors & Role-Based Access Control (RBAC)

| Actor / Role | Permitted Capabilities | Restrictions |
| :--- | :--- | :--- |
| **Pending User** | None (blocked by Onboarding Gate). | Cannot access `/lsd-ocr` or any `/api/ocr/*` route. |
| **Tester (`can_access_ocr=True`)** | Upload, process, view, and edit own documents up to daily page quota. | No access to document library search or other users' documents. |
| **Reader (`can_access_ocr_library=True`)** | All Tester capabilities + full-text library search and persistent page image retention. | Storage bounded by `ocr_library_mb_limit`. |
| **Manager** | View aggregated departmental processing metrics and throughput. | Cannot perform hard deletes across accounts. |
| **Admin** | Full system visibility via `/api/admin/ocr-documents`, cross-user deletion (D6), quota adjustments, export of golden training pairs. | None. |

---

## 3. Core Architectural Invariants

The Document OCR subsystem adheres to four non-negotiable system invariants:

### Invariant #1: Immutable Raw Ground Truth (D4)
* **The Rule:** The raw model output (`text_clean`) is **never overwritten** by user edits.
* **The Logic:**
  * When a user corrects a page via `PUT /api/ocr/documents/{id}/pages/{page_index}`, the payload is written strictly to `edited_text`.
  * The pair `(rendered_page_image, text_clean, edited_text)` forms the proprietary training corpus. Overwriting `text_clean` would erase the negative/positive comparison essential for Supervised Fine-Tuning (SFT) and Direct Preference Optimization (DPO).

### Invariant #2: Server-Side Page Measurement at the Gate
* **The Rule:** Client-reported `page_count` is strictly an advisory estimate and is **never trusted** for billing or quotas.
* **The Logic:**
  * The frontend requests a pre-signed URL (`POST /api/ocr/upload-url`) and uploads directly to Supabase Storage (`lsd-ocr-uploads`).
  * When registering the document (`POST /api/ocr/documents`), the backend reads the cross-reference (xref) table using PDFium to count actual physical pages before accepting the job.
  * *Fallback:* If a transient storage read fails, the system accepts the client claim as a temporary estimate, enqueues the job, and reconciles the quota during the worker pass.

### Invariant #3: Arabic Typography Purity (Invariant #9)
* **The Rule:** All Arabic/LSD script displayed in the UI must use the `Kanz-al-Marjaan` font family with OpenType layout features enabled.
* **The Logic:**
  * Lisan al-Da'wat includes unique phonetic ligatures and character combinations not present in Modern Standard Arabic.
  * Every transcribed page passes through `lsd_text.postprocess()` before assignment to `text_display`.
  * The browser applies:
    ```css
    font-feature-settings: "liga" 1, "calt" 1, "rlig" 1, "dlig" 1, "ccmp" 1;
    ```

### Invariant #4: Title and Description Integrity (Phase 32-E)
* **The Rule:** Neither `title` nor `description` may be blank, empty, or whitespace-only during creation or updates.
* **The Logic:**
  * Documents without metadata become unsearchable orphaned objects in the community library.
  * Validated via Pydantic (`min_length=1`, `strip_whitespace=True`) on `POST /api/ocr/documents` and `PATCH /api/ocr/documents/{id}`.

---

## 4. Quotas, Capacity & Financial Controls

```
               ┌───────────────────────────────┐
               │    Upload Document Request    │
               └───────────────┬───────────────┘
                               │
                Server measures actual pages (N)
                               │
                               ▼
               ┌───────────────────────────────┐
               │  Atomic Quota Check & Debit   │
               │ (p_pages <= remaining_quota)  │
               └───────┬───────────────┬───────┘
                       │               │
                 Yes (Allowed)      No (Exceeded)
                       │               │
                       ▼               ▼
                 Enqueue Job      HTTP 429 Too Many Requests
              (status='queued')  "Daily page limit exceeded"
```

### 4.1. Daily Processing Quota (`daily_ocr_pages_limit`)
* Every user has an explicit daily page limit (default: 40 pages/day).
* Deduction occurs **atomically** via the PostgreSQL RPC `increment_daily_ocr_pages` before worker handoff.
* If a document fails permanently during slicing/rendering, the unread pages are refunded back to the user's daily balance.

### 4.2. Storage Quota (`ocr_library_mb_limit`)
* Users with persistent library access (`keep_pages=True`) have an image storage cap (default: 1024 MB).
* Verified via the `ocr_library_bytes_used(user_id)` database function.
* If the user's library reaches capacity:
  * Document OCR still proceeds, but individual high-resolution page images are purged after text extraction (`keep_pages` forced to `False`).
  * Only extracted text and metadata are retained.

---

## 5. Document Lifecycle & State Machine

```mermaid
stateDiagram-v2
    [*] --> queued: POST /api/ocr/documents
    queued --> processing: Worker picks up document
    
    state processing {
        [*] --> rendering_pages: PDFium slice & render
        rendering_pages --> reading_pages: Send to Gemini Vision
        reading_pages --> postprocessing: Apply LSD ligatures
        postprocessing --> [*]
    }

    processing --> completed: All pages processed successfully
    processing --> failed: Fatal parse or API error
    processing --> stopped: Max attempts reached / cancelled
    
    failed --> queued: POST /api/ocr/documents/{id}/resume
    stopped --> queued: POST /api/ocr/documents/{id}/resume (resets attempt_count to 0)

    completed --> archived: User DELETE /api/ocr/documents/{id}
    completed --> purged: Admin DELETE /api/admin/ocr-documents/{id} (Hard Delete D6)
```

### State Definitions

1. **`queued`**: Document registered, page count validated, quota debited. Ready for background workers.
2. **`processing`**: Background worker actively slicing pages, rendering images, and querying the vision model.
   * `stage` column updates dynamically: `rendering_pages` $\rightarrow$ `reading_page_1_of_N` $\rightarrow$ `finalizing`.
3. **`completed`**: All pages successfully extracted and stored in `ocr_pages`.
4. **`failed`**: Unrecoverable error encountered (e.g., corrupt PDF stream, repeated rate limits).
5. **`stopped`**: Worker attempt count exceeded (`attempt_count >= 3`). Paused to prevent crash loops.

### Resume Semantics (`POST /api/ocr/documents/{id}/resume`)
* **Behavior:** Resets `attempt_count = 0`, sets `status = 'queued'`, and clears `error_message`.
* **Rationale:** The retry ceiling exists to prevent unattended crash loops. When a user manually clicks "Resume", the job is human-attended, making it safe to re-enqueue.

---

## 6. Human-in-the-Loop & Correction Logic

### Page Correction Contract (`PUT /api/ocr/documents/{id}/pages/{page_index}`)
1. **Authentication & Ownership:** Only the document owner or a system administrator can modify page text.
2. **Field Separation:**
   * `text_clean`: Immutable raw model reading.
   * `edited_text`: User-supplied ground-truth transcription.
   * `search_text`: Computed from `edited_text` (or `text_clean` if unedited) with Tatweel/Kashida characters removed.
3. **Counter Increment:** Updates `pages_edited` on the parent `ocr_documents` row.
4. **Admin Metric:** The admin dashboard monitors `SUM(pages_edited)` across the platform as the primary measure of fine-tuning corpus growth.

---

## 7. Storage, Retention & Deletion Architecture

### Three Tiers of Document Deletion

| Operation | Trigger | Image Files | Text & Records | Training Value |
| :--- | :--- | :--- | :--- | :--- |
| **Release Document** (`POST .../release`) | User reclaims quota | **Deleted** from `lsd-ocr-pages` | **Retained** | Retained (text only) |
| **User Archive** (`DELETE .../documents/{id}`) | User deletes from view | **Retained** | `archived_at` set (hidden from user) | **Fully Retained** |
| **Admin Hard Delete** (`DELETE /api/admin/...`) | Admin GDPR / cleanup (D6) | **Permanently purged** | **Permanently purged** | Erased |

---

## 8. Search & Linguistic Discovery Logic (`GET /api/ocr/search`)

```
                        ┌───────────────────────────────┐
                        │        Search Query (q)       │
                        └───────────────┬───────────────┘
                                        │
                         Linguistic Normalization (Heh folding)
                                        │
                ┌───────────────────────┴───────────────────────┐
                ▼                                               ▼
   ┌─────────────────────────┐                     ┌─────────────────────────┐
   │  documents_by_title     │                     │        documents        │
   │  Matches on Title /     │                     │  Matches inside Page    │
   │  User Description       │                     │  Body Text              │
   └────────────┬────────────┘                     └────────────┬────────────┘
                │                                               │
                └───────────────────────┬───────────────────────┘
                                        │
                                        ▼
                        Combined JSON Search Response
                        (Titles rendered first in UI)
```

1. **Title-First Ordering:** Searches against the user's title and description are weighted higher and returned ahead of in-body page matches (`documents_by_title` before `documents`).
2. **Dialectical Heh-Variant Folding:** Lisan al-Da'wat manuscripts intermix Arabic *Taa Marbuta* (`ة`), Arabic *Haa* (`ه`), Urdu/Persian *Choti Hee* (`ہ`), and *Do-Chashmi Hee* (`ھ`). The search engine normalizes these characters into a common canonical key prior to running `tsvector` queries.
3. **Annotation-Style Match Marks:** Returned snippets provide exact character offsets (`start`, `end`, `marks: [[int, int]]`) mapped to the client's rendered page text, enabling native highlighting without client-side text re-parsing.

---

## 9. Confidence Scoring & Uncertainty Indicators

Each page produces a confidence classification:
* **`high`**: Uniform print, clear contrast, standard lexicon matches. Displayed with a subtle green indicator.
* **`medium`**: Partial lithograph fading, minor ligatures ambiguous. Displayed with an amber banner encouraging review.
* **`low`**: Torn page, heavy bleed-through, or multiple unrecognized character clusters. Displayed with an amber warning banner.

### Script Purity & Unclear Span Tracking
* **`unclear_spans`**: An array of `[{ word, reason }]` noting exact words where the model flagged ink smudges, wormholes, or torn folios.
* **`script_purity_violations`**: Detects accidental model drift into Devnagari/Gujarati script, Latin English intrusions, or modern Arabic phrasing incompatible with Lisan al-Da'wat grammar.

---

## 10. Summary Checklist for Implementation

- [x] **Page Count Integrity:** Verify PDFium parses xref table before database registration.
- [x] **Atomic Quota:** Decrement `daily_ocr_pages_limit` via database RPC prior to calling LLM APIs.
- [x] **Ground Truth Preservation:** Write corrections exclusively to `edited_text`; keep `text_clean` untouched.
- [x] **Typography Enforcement:** Pass all Arabic strings through `lsd_text.postprocess()` using `Kanz-al-Marjaan`.
- [x] **Multi-Tier Deletion:** Separate user soft-delete (archive) from admin hard-delete (D6).
- [x] **Search Normalization:** Strip Tatweel and fold Heh variants on all indexed text.
