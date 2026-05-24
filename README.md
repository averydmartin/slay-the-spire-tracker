# Spiracle Slay the Spire 2 Sync Setup & Scheduling Guide

This guide explains how to set up the automatic run uploader utility to sync your Slay the Spire 2 runs to your Spiracle.gg account in the background.

---

## 1. Initial Interactive Setup

Before scheduling the script, run it manually once to configure your credentials:

1. Open PowerShell or Command Prompt.
2. Navigate to the tracker folder:
   ```bash
   cd "C:\Users\cakem\Workspace\Slay the Spire Tracker"
   ```
3. Run the script:
   ```bash
   node spiracle-sync.cjs
   ```
4. Since this is the first time running the script, it will interactively ask you for your **Spiracle.gg Email** and **Spiracle.gg Password**.
5. After entering them, the script will:
   * Write your credentials securely to a local `.env` file in the same folder.
   * Auto-discover all your Slay the Spire 2 run history files on disk.
   * Execute the first synchronization, uploading all historical runs immediately!
   * Create an `uploaded_runs.json` state tracker to remember which files have been uploaded.

---

## 2. Automatic Background Sync Setup (Cross-Platform)

The script features a built-in cross-platform installer that handles configuring background scheduled tasks automatically. This runs silently in the background every hour, using 0% system memory or CPU when inactive.

### Installation

To automatically set up background scheduled syncing, run:
```bash
node spiracle-sync.cjs --install
```

**What this does under the hood:**
*   **Windows:** Programmatically creates a silent background wrapper (`launch-spiracle-sync.vbs`) and registers a Windows Task Scheduler task named `SpiracleSync` to run silently in the background every hour (no flashing command prompt windows!).
*   **macOS:** Generates and registers a user-level launch daemon plist (`~/Library/LaunchAgents/gg.spiracle.sync.plist`) to trigger every hour.
*   **Linux / Steam Deck:** Registers an hourly cron entry mapping directly to the script path.

---

### Uninstallation

To remove the scheduled tasks and clean up background launchers, run:
```bash
node spiracle-sync.cjs --uninstall
```

**What this does under the hood:**
*   Cleans up platform-specific scheduled tasks, LaunchAgents, or cron entries.
*   Deletes generated launcher wrapper scripts.
*   Leaves your `.env` credentials intact if you wish to run syncing manually in the future.

---

## 3. How the Utility Works

When triggered:
1. It loads your Spiracle.gg credentials from `.env`.
2. It logs in securely to the Spiracle.gg database endpoint.
3. It recursively searches your game saves (`%APPDATA%\SlayTheSpire2\steam\`) and Steam userdata subdirectories for `.run` files.
4. It compares the discovered runs against your `uploaded_runs.json` state.
5. If there are new runs, it parses the metadata, uploads the raw run JSON to Spiracle's Supabase bucket, inserts a row into their database, and adds the run path to `uploaded_runs.json` to prevent double-uploading.
6. The script exits immediately.
