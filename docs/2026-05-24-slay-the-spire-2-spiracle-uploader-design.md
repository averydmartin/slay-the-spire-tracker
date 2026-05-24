# Slay the Spire 2 Run Auto-Uploader Design Specification

This document details the design and implementation details of a zero-dependency, standalone Node.js script designed to run on-demand (e.g. via Windows Task Scheduler), detect newly completed *Slay the Spire 2* runs, and securely upload them directly to [Spiracle.gg](https://spiracle.gg) for user stats tracking.

## 1. Background & Goals

*Slay the Spire 2* saves run logs in a custom JSON-based format with a `.run` file extension. The community site `Spiracle.gg` provides tools to upload these files manually to visualize runs.

This utility automates that process in a zero-dependency format:
- **Auto-Discovery:** Scans local user directories for `.run` files across different Steam and game profiles automatically.
- **Incremental Syncing:** Tracks uploaded runs using a state file `uploaded_runs.json` to prevent duplicate network calls.
- **Zero-Dependency:** Implemented using native Node.js APIs (`fs`, `path`, `https`, `readline`) to ensure it works on any system with Node.js installed, without requiring `npm install`.

---

## 2. System Architecture

The tool is a single-file Node.js utility running in a scheduled poller model.

```mermaid
graph TD
    A[Start Sync Utility] --> B{Does .env exist?}
    B -- No --> C[Interactively prompt for credentials & write .env]
    B -- Yes --> D[Read credentials from .env]
    C --> D
    D --> E[Login to Spiracle.gg Supabase Auth]
    E --> F[Scan %APPDATA%/SlayTheSpire2/steam/ recursively for history folders]
    F --> G[Gather all local .run files]
    G --> H[Load uploaded_runs.json state file]
    H --> I[Filter out already uploaded runs]
    I --> J{Are there new runs?}
    J -- No --> K[Exit with status log]
    J -- Yes --> L[For each new run...]
    L --> M[Read & parse .run file]
    M --> N[Upload raw JSON blob to Supabase storage bucket 'run-files']
    N --> O[Insert run metadata row in Supabase table 'runs']
    O --> P[Add run file path to uploaded_runs.json]
    P --> Q[Check next run / Complete execution & Exit]
```

---

## 3. Database Credentials & API Specifications

The script connects directly to Spiracle.gg's production backend database using public client credentials extracted from the React application:

*   **Supabase Project URL:** `https://czspbgvttishvzcynwzf.supabase.co`
*   **Supabase Public Anon Key:** `sb_publishable_NdlByihN77XPihjl0QpaQA_HqY5iSOG`

### API Endpoint Details

#### 1. Authentication
*   **Endpoint:** `POST https://czspbgvttishvzcynwzf.supabase.co/auth/v1/token?grant_type=password`
*   **Headers:**
    *   `apikey: sb_publishable_NdlByihN77XPihjl0QpaQA_HqY5iSOG`
    *   `Content-Type: application/json`
*   **Payload:**
    ```json
    {
      "email": "<user_email>",
      "password": "<user_password>"
    }
    ```
*   **Response:** Returns `access_token` and `user.id`.

#### 2. Profile Details Retrieval (Optional, matches web client metadata)
*   **Endpoint:** `GET https://czspbgvttishvzcynwzf.supabase.co/rest/v1/profiles?id=eq.<user_id>&select=display_name,email`
*   **Headers:**
    *   `apikey: sb_publishable_NdlByihN77XPihjl0QpaQA_HqY5iSOG`
    *   `Authorization: Bearer <access_token>`
*   **Response:** Profile metadata array. Used to resolve the target `username` for the upload payload.

#### 3. Supabase Storage Upload
*   **Endpoint:** `POST https://czspbgvttishvzcynwzf.supabase.co/storage/v1/object/run-files/<user_id>/<run_uuid>.json`
*   **Headers:**
    *   `apikey: sb_publishable_NdlByihN77XPihjl0QpaQA_HqY5iSOG`
    *   `Authorization: Bearer <access_token>`
    *   `Content-Type: application/json`
*   **Payload:** Raw string contents of the local `.run` file.

#### 4. Run Metadata Insertion
*   **Endpoint:** `POST https://czspbgvttishvzcynwzf.supabase.co/rest/v1/runs`
*   **Headers:**
    *   `apikey: sb_publishable_NdlByihN77XPihjl0QpaQA_HqY5iSOG`
    *   `Authorization: Bearer <access_token>`
    *   `Content-Type: application/json`
    *   `Prefer: return=representation`
*   **Payload:**
    ```json
    {
      "user_id": "<user_id>",
      "title": "<character_name> #<count>",
      "character": "<character_name>",
      "result": "victory | defeat",
      "floor_reached": 12,
      "ascension": 20,
      "seed": "SEED_STRING",
      "duration_secs": 1234,
      "player_count": 1,
      "deck_size": 25,
      "relic_count": 10,
      "killed_by": "Goblin Nob | null",
      "was_abandoned": false,
      "game_mode": "STANDARD",
      "storage_path": "<user_id>/<run_uuid>.json",
      "username": "<display_name>"
    }
    ```

---

## 4. Run File Auto-Discovery Logic

On Windows, *Slay the Spire 2* run history files are stored at:
`%APPDATA%\SlayTheSpire2\steam\<Steam-ID>\<profile>\saves\history\`

The script will:
1. Resolve the `%APPDATA%` environment variable.
2. Recursively traverse directory trees starting at `%APPDATA%\SlayTheSpire2\steam\`.
3. Locate all subdirectories named `saves\history` or containing `.run` files.
4. Extract the full file paths of all `.run` files discovered.

---

## 5. Security & State Management

- **Credentials Safety:** Credentials are saved only in the local `.env` file, which is added to the project's `.gitignore` to ensure it is never committed.
- **State Integrity:** The local `uploaded_runs.json` contains full file paths. This ensures that even if you rename files or modify directories, double uploads are avoided. If the state file is deleted, a full sync of all historical runs will occur safely (Supabase endpoints allow storage overwrite check or handle upsert constraints).

---

## 6. Setup & Scheduling Instructions

To schedule this poller to run in the background without needing user interaction:
1. Open **Windows Task Scheduler**.
2. Click **Create Basic Task**.
3. Set the trigger to **Daily** or **When I log on**, and set it to recur every hour/30 minutes.
4. Set Action to **Start a Program**.
5. Set Program/script to: `node`
6. Set Add arguments to: `C:\path\to\frame\scripts\spiracle-sync.js`
7. Save and enable the task.
