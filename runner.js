// runner.js

const fs = require('fs');
const http = require('http');

// ── Configuration ──────────────────────────────────────────────────────────────
const API_URL = 'http://localhost:3000/api/chat';
const HEALTH_URL = 'http://localhost:3000/health';
const PROMPTS_FILE = './prompts.txt';
const RESULTS_FILE = './results.jsonl';
const DELAY_BETWEEN_REQUESTS_MS = 8000;   // 8 seconds between each prompt
const MAX_RETRIES_PER_PROMPT = 3;         // Retry a prompt up to 3 times on transient errors
const RATE_LIMIT_WAIT_MS = 15 * 60 * 1000; // Wait 15 minutes if rate-limited (can adjust to 30 mins or 1 hour if needed)
// ──────────────────────────────────────────────────────────────────────────────

// Helper: wait for server to be ready
async function waitForServer(maxWaitMs = 120000) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
        try {
            const health = await httpGet(HEALTH_URL);
            const body = JSON.parse(health);
            if (body.status === 'ready') {
                console.log('[RUNNER] Server is ready.');
                return;
            }
            console.log('[RUNNER] Server initializing... waiting 3s');
        } catch (_) {
            console.log('[RUNNER] Server not yet reachable... waiting 3s');
        }
        await sleep(3000);
    }
    throw new Error('Server did not become ready within the timeout window.');
}

// Helper: send a prompt to the API
async function sendPrompt(prompt) {
    const body = JSON.stringify({ prompt });
    const responseText = await httpPost(API_URL, body);
    return JSON.parse(responseText);
}

// Helper: read all lines from prompts file
function readPrompts() {
    if (!fs.existsSync(PROMPTS_FILE)) {
        console.log(`[RUNNER] Warning: ${PROMPTS_FILE} not found. Creating empty prompts file.`);
        fs.writeFileSync(PROMPTS_FILE, '', 'utf-8');
        return [];
    }
    const content = fs.readFileSync(PROMPTS_FILE, 'utf-8');
    return content
        .split('\n')
        .map(l => l.trim())
        .filter(l => l.length > 0);
}

// Helper: read already completed prompts from results.jsonl to support resumability
function getProcessedPrompts() {
    if (!fs.existsSync(RESULTS_FILE)) {
        return new Set();
    }
    const lines = fs.readFileSync(RESULTS_FILE, 'utf-8').split('\n').filter(Boolean);
    const processed = new Set();
    for (const line of lines) {
        try {
            const obj = JSON.parse(line);
            // We use the prompt text to match, so order/modifications in prompts.txt won't throw it off
            if (obj.prompt && (obj.status === 'success' || obj.status === 'failed_after_retries')) {
                processed.add(obj.prompt);
            }
        } catch (_) {}
    }
    return processed;
}

// Helper: append a result to results.jsonl
function appendResult(entry) {
    fs.appendFileSync(RESULTS_FILE, JSON.stringify(entry) + '\n', 'utf-8');
}

// Helper: simple HTTP GET
function httpGet(url) {
    return new Promise((resolve, reject) => {
        const req = http.get(url, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => resolve(data));
        });
        req.on('error', reject);
    });
}

// Helper: simple HTTP POST with JSON body
function httpPost(url, body) {
    return new Promise((resolve, reject) => {
        const parsed = new URL(url);
        const options = {
            hostname: parsed.hostname,
            port: parsed.port,
            path: parsed.pathname,
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body)
            }
        };

        const req = http.request(options, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => resolve(data));
        });

        req.on('error', reject);
        req.write(body);
        req.end();
    });
}

// Helper: sleep for ms milliseconds
function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// ── Main Loop ──────────────────────────────────────────────────────────────────
async function main() {
    console.log('[RUNNER] Starting overnight generation loop.');
    console.log(`[RUNNER] Reading prompts from: ${PROMPTS_FILE}`);
    console.log(`[RUNNER] Writing results to: ${RESULTS_FILE}`);

    // Wait for api-server.js to be ready
    await waitForServer(120000);  // wait up to 2 minutes

    const prompts = readPrompts();
    console.log(`[RUNNER] Found ${prompts.length} prompt(s) in source file.`);

    const processedPrompts = getProcessedPrompts();
    console.log(`[RUNNER] Found ${processedPrompts.size} already processed prompt(s) in results file.`);

    const remainingPrompts = prompts.filter(p => !processedPrompts.has(p));
    console.log(`[RUNNER] ${remainingPrompts.length} prompt(s) remaining to process.\n`);

    if (remainingPrompts.length === 0) {
        console.log('[RUNNER] All prompts processed. Exiting.');
        return;
    }

    let successCount = 0;
    let failCount = 0;

    for (let i = 0; i < remainingPrompts.length; i++) {
        const prompt = remainingPrompts[i];
        console.log(`\n[RUNNER] [${i + 1}/${remainingPrompts.length}] Processing prompt: "${prompt.substring(0, 50).replace(/\n/g, ' ')}..."`);

        let attempt = 0;
        let succeeded = false;

        while (attempt < MAX_RETRIES_PER_PROMPT && !succeeded) {
            attempt++;
            if (attempt > 1) {
                console.log(`[RUNNER] Retry attempt ${attempt}/${MAX_RETRIES_PER_PROMPT}...`);
                await sleep(5000);  // wait 5s before retry
            }

            try {
                const result = await sendPrompt(prompt);

                if (result.status === 'success') {
                    const entry = {
                        prompt,
                        response: result.data,
                        timestamp: new Date().toISOString(),
                        status: 'success'
                    };
                    appendResult(entry);
                    console.log(`[RUNNER] ✓ Success. Response length: ${result.data.length} chars`);
                    successCount++;
                    succeeded = true;

                } else if (result.status === 'rate_limit') {
                    console.warn(`[RUNNER] ⚠ Rate limit hit! Waiting ${RATE_LIMIT_WAIT_MS / 60000} minutes before retrying...`);
                    await sleep(RATE_LIMIT_WAIT_MS);
                    // Don't count as a failed attempt, retry the prompt again
                    attempt--;

                } else if (result.status === 'busy') {
                    console.warn('[RUNNER] Server busy. Waiting 10s...');
                    await sleep(10000);
                    // Don't count as a failed attempt, retry the prompt again
                    attempt--;

                } else {
                    console.error(`[RUNNER] ✗ Error: ${result.message}`);
                    // This was an explicit error from the server, let it consume a retry attempt
                }

            } catch (networkError) {
                console.error(`[RUNNER] Connection/Network error: ${networkError.message}`);
            }
        }

        if (!succeeded) {
            const entry = {
                prompt,
                response: null,
                timestamp: new Date().toISOString(),
                status: 'failed_after_retries'
            };
            appendResult(entry);
            failCount++;
            console.error(`[RUNNER] ✗ Gave up on prompt after ${MAX_RETRIES_PER_PROMPT} attempts.`);
        }

        // Delay between requests to avoid triggering rate limits
        if (i < remainingPrompts.length - 1) {
            console.log(`[RUNNER] Waiting ${DELAY_BETWEEN_REQUESTS_MS / 1000}s before next prompt...`);
            await sleep(DELAY_BETWEEN_REQUESTS_MS);
        }
    }

    console.log('\n[RUNNER] ═══════════════════════════════');
    console.log(`[RUNNER] Run complete!`);
    console.log(`[RUNNER] ✓ Succeeded: ${successCount}`);
    console.log(`[RUNNER] ✗ Failed:    ${failCount}`);
    console.log(`[RUNNER] Results saved to: ${RESULTS_FILE}`);
}

main().catch(err => {
    console.error('[RUNNER] Fatal error:', err);
    process.exit(1);
});
