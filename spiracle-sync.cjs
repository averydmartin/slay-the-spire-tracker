/**
 * Slay the Spire 2 Run Auto-Uploader to Spiracle.gg
 * Zero-dependency Node.js script to run on-demand or schedule.
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ENV_PATH = path.join(__dirname, '.env');
const STATE_PATH = path.join(__dirname, 'uploaded_runs.json');

/**
 * Ask a terminal question returning a promise
 */
function askQuestion(query) {
    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
    });
    return new Promise((resolve) => rl.question(query, (ans) => {
        rl.close();
        resolve(ans.trim());
    }));
}

/**
 * Loads configuration from .env file.
 * If missing and interactive, prompts user, writes .env, and proceeds.
 * If missing and non-interactive, exits with error.
 */
async function loadEnvOrPrompt() {
    if (fs.existsSync(ENV_PATH)) {
        const envContent = fs.readFileSync(ENV_PATH, 'utf8');
        const env = {};
        envContent.split(/\r?\n/).forEach(line => {
            const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
            if (match) {
                let key = match[1];
                let value = match[2] || '';
                // remove quotes if present
                if (value.startsWith('"') && value.endsWith('"')) {
                    value = value.slice(1, -1);
                } else if (value.startsWith("'") && value.endsWith("'")) {
                    value = value.slice(1, -1);
                }
                env[key] = value;
            }
        });

        if (env.SPIRACLE_EMAIL && env.SPIRACLE_PASSWORD) {
            return {
                email: env.SPIRACLE_EMAIL,
                password: env.SPIRACLE_PASSWORD
            };
        }
    }

    // .env missing or incomplete
    if (!process.stdin.isTTY) {
        console.error("Error: Local configuration .env file is missing or incomplete, and the terminal is non-interactive.");
        console.error("Please create a '.env' file in the script directory containing:");
        console.error("SPIRACLE_EMAIL=your_email\nSPIRACLE_PASSWORD=your_password");
        process.exit(1);
    }

    console.log("Welcome to Spiracle Slay the Spire 2 Uploader setup!");
    console.log("Configuration .env file not found. Let's set it up now.");
    
    const email = await askQuestion("Enter your Spiracle.gg email address: ");
    if (!email) {
        console.error("Error: Email cannot be empty.");
        process.exit(1);
    }

    const password = await askQuestion("Enter your Spiracle.gg password: ");
    if (!password) {
        console.error("Error: Password cannot be empty.");
        process.exit(1);
    }

    const envContent = `SPIRACLE_EMAIL=${email}\nSPIRACLE_PASSWORD=${password}\n`;
    fs.writeFileSync(ENV_PATH, envContent, 'utf8');
    
    // Restrict file permissions for security
    try {
        if (process.platform === 'win32') {
            execFileSync('icacls', [ENV_PATH, '/inheritance:r', '/grant:r', `${process.env.USERNAME || 'Users'}:R`], { stdio: 'ignore' });
        } else {
            fs.chmodSync(ENV_PATH, 0o600);
        }
    } catch (e) {
        console.warn("Warning: Could not restrict local .env file permissions:", e.message);
    }
    
    console.log(`Saved credentials successfully to: ${ENV_PATH}\n`);

    return { email, password };
}

/**
 * Loads list of already uploaded run files
 */
function loadState() {
    if (!fs.existsSync(STATE_PATH)) {
        return [];
    }
    try {
        const content = fs.readFileSync(STATE_PATH, 'utf8');
        const parsed = JSON.parse(content);
        return Array.isArray(parsed.uploaded) ? parsed.uploaded : [];
    } catch (e) {
        console.warn(`Warning: Could not parse state file ${STATE_PATH}, starting with clean state.`);
        return [];
    }
}

/**
 * Saves list of already uploaded run files atomically
 */
function saveState(uploadedList) {
    const data = JSON.stringify({ uploaded: uploadedList }, null, 2);
    const tempPath = `${STATE_PATH}.tmp`;
    try {
        fs.writeFileSync(tempPath, data, 'utf8');
        fs.renameSync(tempPath, STATE_PATH);
    } catch (e) {
        console.error(`Error: Failed to save state to ${STATE_PATH}`, e.message);
        if (fs.existsSync(tempPath)) {
            try { fs.unlinkSync(tempPath); } catch (_) {}
        }
    }
}

/**
 * Executes a native HTTPS request to the Supabase endpoint
 */
function supabaseRequest(path, method, headers = {}, body = null) {
    const url = `https://czspbgvttishvzcynwzf.supabase.co${path}`;
    const options = {
        method: method,
        headers: {
            'apikey': 'sb_publishable_NdlByihN77XPihjl0QpaQA_HqY5iSOG',
            'Content-Type': 'application/json',
            ...headers
        }
    };

    return new Promise((resolve, reject) => {
        const req = https.request(url, options, (res) => {
            let responseBody = '';
            res.on('data', (chunk) => { responseBody += chunk; });
            res.on('end', () => {
                const isSuccess = res.statusCode >= 200 && res.statusCode < 300;
                if (isSuccess) {
                    try {
                        resolve(responseBody ? JSON.parse(responseBody) : {});
                    } catch (e) {
                        resolve(responseBody);
                    }
                } else {
                    let errMsg = `Request failed with status ${res.statusCode}: ${responseBody}`;
                    try {
                        const parsed = JSON.parse(responseBody);
                        if (parsed.message || parsed.error_description) {
                            errMsg = parsed.message || parsed.error_description;
                        }
                    } catch (_) {}
                    reject(new Error(errMsg));
                }
            });
        });

        req.on('error', (err) => {
            reject(err);
        });

        if (body) {
            req.write(typeof body === 'string' ? body : JSON.stringify(body));
        }
        req.end();
    });
}

/**
 * Authenticates with Supabase to get user session and ID
 */
async function login(email, password) {
    const response = await supabaseRequest('/auth/v1/token?grant_type=password', 'POST', {}, {
        email,
        password
    });
    if (!response.access_token || !response.user?.id) {
        throw new Error("Invalid session response received from authentication.");
    }
    return {
        accessToken: response.access_token,
        userId: response.user.id
    };
}

/**
 * Retrieves display name / email profile for a user
 */
async function getProfile(accessToken, userId) {
    try {
        const response = await supabaseRequest(`/rest/v1/profiles?id=eq.${userId}&select=display_name,email`, 'GET', {
            'Authorization': `Bearer ${accessToken}`
        });
        if (Array.isArray(response) && response.length > 0) {
            return response[0];
        }
        return null;
    } catch (e) {
        console.warn("Warning: Could not fetch user profile details:", e.message);
        return null;
    }
}

/**
 * Uploads raw .run JSON string contents to Supabase Storage
 */
async function uploadRunFile(accessToken, userId, runUuid, runDataString) {
    const storagePath = `${userId}/${runUuid}.json`;
    const response = await supabaseRequest(`/storage/v1/object/run-files/${storagePath}`, 'POST', {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
    }, runDataString);
    return storagePath;
}

/**
 * Inserts run metadata record into runs database table
 */
async function insertRunMetadata(accessToken, metadata) {
    const response = await supabaseRequest('/rest/v1/runs', 'POST', {
        'Authorization': `Bearer ${accessToken}`,
        'Prefer': 'return=representation'
    }, metadata);
    return response;
}

/**
 * Recursively searches a folder for all files ending with .run
 * Includes safety check for depth to prevent infinite loops.
 */
function walkDir(dir, depth = 0) {
    if (depth > 5) return []; // safety depth limit
    let results = [];
    if (!fs.existsSync(dir)) return [];
    
    try {
        const list = fs.readdirSync(dir, { withFileTypes: true });
        for (const file of list) {
            const fullPath = path.join(dir, file.name);
            if (file.isDirectory()) {
                results = results.concat(walkDir(fullPath, depth + 1));
            } else if (file.isFile() && file.name.endsWith('.run')) {
                results.push(fullPath);
            }
        }
    } catch (e) {
        // Silence permission errors, but log others
        if (e.code !== 'EACCES' && e.code !== 'EPERM') {
            console.warn(`Warning: Could not read directory ${dir}:`, e.message);
        }
    }
    return results;
}

/**
 * Auto-discovers all Slay the Spire 2 .run history files
 */
function discoverRunFiles() {
    const pathsToSearch = [];
    const homeDir = process.env.HOME || process.env.USERPROFILE;
    
    // 1. AppData Path
    let appDataDir = '';
    if (process.platform === 'win32') {
        appDataDir = process.env.APPDATA ? path.join(process.env.APPDATA, 'SlayTheSpire2', 'steam') : '';
    } else if (process.platform === 'darwin') {
        appDataDir = homeDir ? path.join(homeDir, 'Library', 'Application Support', 'SlayTheSpire2', 'steam') : '';
    } else {
        appDataDir = homeDir ? path.join(homeDir, '.config', 'SlayTheSpire2', 'steam') : '';
    }
    if (appDataDir) pathsToSearch.push(appDataDir);

    // 2. Steam UserData Path
    if (process.platform === 'win32') {
        const commonSteamDirs = [
            'C:\\Program Files (x86)\\Steam\\userdata',
            'C:\\Program Files\\Steam\\userdata',
            'D:\\Steam\\userdata',
            'E:\\Steam\\userdata'
        ];
        commonSteamDirs.forEach(dir => {
            if (fs.existsSync(dir)) {
                pathsToSearch.push(dir);
            }
        });
    } else if (process.platform === 'linux') {
        if (homeDir) {
            pathsToSearch.push(path.join(homeDir, '.local/share/Steam/userdata'));
        }
    }

    let allRuns = [];
    const uniqueFiles = new Set();

    for (const dir of pathsToSearch) {
        if (fs.existsSync(dir)) {
            const files = walkDir(dir);
            for (const file of files) {
                // Ensure it belongs to Slay the Spire 2 (either 'SlayTheSpire2' or Steam App ID '2868840')
                if (file.toLowerCase().includes('slaythespire2') || file.includes('2868840')) {
                    if (!uniqueFiles.has(file)) {
                        uniqueFiles.add(file);
                        allRuns.push(file);
                    }
                }
            }
        }
    }

    return allRuns;
}

/**
 * Parses a Slay the Spire 2 run file and uploads it to Spiracle.gg
 */
async function parseAndUploadRun(filePath, accessToken, userId, username, runCount) {
    const stats = fs.statSync(filePath);
    if (stats.size > 2 * 1024 * 1024) {
        throw new Error(`File exceeds maximum size limit of 2MB (${(stats.size / 1024 / 1024).toFixed(1)}MB)`);
    }

    const rawContent = fs.readFileSync(filePath, 'utf8');
    const runData = JSON.parse(rawContent);
    
    const player = runData.players && runData.players[0];
    if (!player) {
        throw new Error("Invalid run file structure: main player details missing.");
    }
    
    const flatMapPoints = Array.isArray(runData.map_point_history) ? runData.map_point_history.flat() : [];
    
    const character = (player.character || 'unknown').replace(/^CHARACTER\./i, "");
    const result = runData.win ? "victory" : "defeat";
    const floor_reached = flatMapPoints.length;
    const ascension = typeof runData.ascension === 'number' ? runData.ascension : 0;
    const seed = String(runData.seed || "");
    const duration_secs = typeof runData.run_time === 'number' ? runData.run_time : 0;
    const player_count = Array.isArray(runData.players) ? runData.players.length : 1;
    const deck_size = Array.isArray(player.deck) ? player.deck.length : 0;
    const relic_count = Array.isArray(player.relics) ? player.relics.length : 0;
    const killed_by = runData.killed_by_encounter || null;
    const was_abandoned = !!runData.was_abandoned;
    const game_mode = runData.game_mode || "";
    
    // Generate UUID for this run
    const runUuid = crypto.randomUUID();
    
    // Upload storage file
    const storagePath = await uploadRunFile(accessToken, userId, runUuid, rawContent);
    
    // Set formatted title (e.g. Ironclad #4)
    const capitalizedChar = character.charAt(0).toUpperCase() + character.slice(1).toLowerCase();
    const title = `${capitalizedChar} #${runCount}`;
    
    // Insert DB record
    await insertRunMetadata(accessToken, {
        id: runUuid,
        user_id: userId,
        title,
        character,
        result,
        floor_reached,
        ascension,
        seed,
        duration_secs,
        player_count,
        deck_size,
        relic_count,
        killed_by,
        was_abandoned,
        game_mode,
        storage_path: storagePath,
        username
    });
}

/**
 * Syncs any new runs on disk to Spiracle.gg
 */
async function syncRuns() {
    const state = loadState();
    const runFiles = discoverRunFiles();
    
    const newRuns = runFiles.filter(file => !state.includes(file));
    if (newRuns.length === 0) {
        console.log("Success: No new runs found. All runs are already synced!");
        return;
    }
    
    console.log(`Found ${newRuns.length} new runs to sync.`);
    
    const credentials = await loadEnvOrPrompt();
    console.log("Authenticating with Spiracle.gg...");
    const session = await login(credentials.email, credentials.password);
    console.log("Authentication successful!");
    
    let username = null;
    const profile = await getProfile(session.accessToken, session.userId);
    if (profile) {
        username = profile.display_name?.trim() || profile.email?.split('@')[0] || null;
    }
    
    console.log(`Starting sync for ${newRuns.length} runs...`);
    
    // Sort runs chronologically by modification time
    const sortedRuns = newRuns.map(filePath => {
        try {
            const stats = fs.statSync(filePath);
            return { filePath, mtime: stats.mtimeMs };
        } catch (_) {
            return { filePath, mtime: 0 };
        }
    }).sort((a, b) => a.mtime - b.mtime);
    
    let successCount = 0;
    let failCount = 0;
    
    for (let i = 0; i < sortedRuns.length; i++) {
        const { filePath } = sortedRuns[i];
        console.log(`[${i + 1}/${sortedRuns.length}] Syncing run: ${path.basename(filePath)}...`);
        try {
            const runCount = state.length + 1;
            await parseAndUploadRun(filePath, session.accessToken, session.userId, username, runCount);
            
            // Record success state
            state.push(filePath);
            saveState(state);
            successCount++;
            console.log(`  ✓ Successfully uploaded run!`);
        } catch (e) {
            failCount++;
            console.error(`  ✗ Failed to upload:`, e.message);
        }
    }
    
    console.log(`\nSync finished! ${successCount} runs uploaded successfully. ${failCount} failures.`);
}

/**
 * Programmatically installs the silent background scheduler
 */
async function installService() {
    console.log("Installing Spiracle Slay the Spire 2 Sync service...");
    const scriptPath = path.resolve(__filename);
    const scriptDir = path.dirname(scriptPath);
    
    if (process.platform === 'win32') {
        const vbsPath = path.join(scriptDir, 'launch-spiracle-sync.vbs');
        const vbsContent = [
            'Set WshShell = CreateObject("WScript.Shell")',
            `WshShell.Run "node """ & "${scriptPath}" & """", 0, false`
        ].join('\r\n') + '\r\n';
        
        try {
            // 1. Write the VBS wrapper
            fs.writeFileSync(vbsPath, vbsContent, 'utf8');
            console.log(`Created silent background launcher: ${vbsPath}`);
            
            // 2. Register with Task Scheduler securely (using execFileSync)
            execFileSync('schtasks', [
                '/create',
                '/tn', 'SpiracleSync',
                '/tr', `wscript.exe "${vbsPath}"`,
                '/sc', 'hourly',
                '/mo', '1',
                '/f'
            ], { stdio: 'ignore' });
            console.log("✓ Successfully created Windows Scheduled Task 'SpiracleSync'!");
            console.log("  The uploader is now configured to run silently in the background every hour.");
        } catch (e) {
            console.error("✗ Failed to install Windows Scheduled Task:", e.message);
            console.error("  You may need to run this command prompt as Administrator or schedule it manually.");
        }
    } else if (process.platform === 'darwin') {
        const homeDir = process.env.HOME || process.env.USERPROFILE;
        if (!homeDir) {
            console.error("✗ Failed to install: HOME directory not resolved.");
            return;
        }
        const plistDir = path.join(homeDir, 'Library', 'LaunchAgents');
        const plistPath = path.join(plistDir, 'gg.spiracle.sync.plist');
        
        const plistContent = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>gg.spiracle.sync</string>
    <key>ProgramArguments</key>
    <array>
        <string>${process.execPath}</string>
        <string>${scriptPath}</string>
    </array>
    <key>StartInterval</key>
    <integer>3600</integer>
    <key>RunAtLoad</key>
    <true/>
</dict>
</plist>`;
        
        try {
            if (!fs.existsSync(plistDir)) {
                fs.mkdirSync(plistDir, { recursive: true });
            }
            fs.writeFileSync(plistPath, plistContent, 'utf8');
            console.log(`Created LaunchAgent definition: ${plistPath}`);
            
            try {
                execFileSync('launchctl', ['unload', plistPath], { stdio: 'ignore' });
            } catch (_) {}
            execFileSync('launchctl', ['load', plistPath]);
            console.log("✓ Successfully registered LaunchAgent plist!");
            console.log("  The uploader is now configured to run in the background every hour on macOS.");
        } catch (e) {
            console.error("✗ Failed to install macOS LaunchAgent:", e.message);
        }
    } else {
        // Linux/Steam Deck cron job securely
        try {
            let currentCron = '';
            try {
                currentCron = execFileSync('crontab', ['-l'], { encoding: 'utf8' }).trim();
            } catch (_) {}
            
            const cronLine = `0 * * * * "${process.execPath}" "${scriptPath}" > /dev/null 2>&1`;
            if (currentCron.includes(scriptPath)) {
                console.log("✓ Cron job already registered.");
                return;
            }
            
            const newCron = currentCron ? `${currentCron}\n${cronLine}\n` : `${cronLine}\n`;
            
            const tempCronFile = path.join(scriptDir, 'temp_cron');
            fs.writeFileSync(tempCronFile, newCron, 'utf8');
            execFileSync('crontab', [tempCronFile]);
            fs.unlinkSync(tempCronFile);
            
            console.log("✓ Successfully created crontab entry!");
            console.log("  The uploader is now configured to run in the background every hour on Linux/Steam Deck.");
        } catch (e) {
            console.error("✗ Failed to install crontab entry on Linux:", e.message);
        }
    }
}

/**
 * Programmatically uninstalls the background scheduler
 */
async function uninstallService() {
    console.log("Uninstalling Spiracle Slay the Spire 2 Sync service...");
    const scriptPath = path.resolve(__filename);
    const scriptDir = path.dirname(scriptPath);
    
    if (process.platform === 'win32') {
        const vbsPath = path.join(scriptDir, 'launch-spiracle-sync.vbs');
        
        // 1. Remove Task Scheduler securely
        try {
            execFileSync('schtasks', ['/delete', '/tn', 'SpiracleSync', '/f'], { stdio: 'ignore' });
            console.log("✓ Removed Windows Scheduled Task 'SpiracleSync'.");
        } catch (e) {
            console.log("  Note: Windows Scheduled Task was not found or already removed.");
        }
        
        // 2. Remove VBS script
        if (fs.existsSync(vbsPath)) {
            try {
                fs.unlinkSync(vbsPath);
                console.log(`✓ Removed launcher file: ${vbsPath}`);
            } catch (e) {
                console.error(`✗ Failed to remove VBS launcher file: ${vbsPath}`, e.message);
            }
        }
    } else if (process.platform === 'darwin') {
        const homeDir = process.env.HOME || process.env.USERPROFILE;
        if (homeDir) {
            const plistPath = path.join(homeDir, 'Library', 'LaunchAgents', 'gg.spiracle.sync.plist');
            if (fs.existsSync(plistPath)) {
                try {
                    execFileSync('launchctl', ['unload', plistPath], { stdio: 'ignore' });
                    fs.unlinkSync(plistPath);
                    console.log(`✓ Removed macOS LaunchAgent plist: ${plistPath}`);
                } catch (e) {
                    console.error("✗ Failed to fully remove LaunchAgent:", e.message);
                }
            }
        }
    } else {
        // Linux crontab cleanup securely
        try {
            let currentCron = '';
            try {
                currentCron = execFileSync('crontab', ['-l'], { encoding: 'utf8' });
            } catch (_) {}
            
            if (currentCron.includes(scriptPath)) {
                const lines = currentCron.split('\n').filter(line => !line.includes(scriptPath));
                const newCron = lines.join('\n').trim() + '\n';
                
                const tempCronFile = path.join(scriptDir, 'temp_cron');
                fs.writeFileSync(tempCronFile, newCron, 'utf8');
                execFileSync('crontab', [tempCronFile]);
                fs.unlinkSync(tempCronFile);
                console.log("✓ Removed crontab entry on Linux.");
            }
        } catch (e) {
            console.error("✗ Failed to remove crontab entry:", e.message);
        }
    }
    console.log("Uninstallation complete.");
}

// Export functions for testability
module.exports = {
    loadEnvOrPrompt,
    loadState,
    saveState,
    login,
    getProfile,
    uploadRunFile,
    insertRunMetadata,
    discoverRunFiles,
    parseAndUploadRun,
    syncRuns,
    installService,
    uninstallService
};

// Executable entrypoint for manual verification/run
if (require.main === module) {
    (async () => {
        const args = process.argv.slice(2);
        if (args.includes('--install') || args.includes('-i')) {
            await installService();
        } else if (args.includes('--uninstall') || args.includes('-u')) {
            await uninstallService();
        } else {
            try {
                await syncRuns();
            } catch (err) {
                console.error("Fatal error:", err.message);
                process.exit(1);
            }
        }
    })();
}
