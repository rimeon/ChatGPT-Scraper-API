// api-server.js — Single persistent conversation per session, reset on close

const express    = require('express');
const { chromium } = require('playwright-extra');
const stealth    = require('puppeteer-extra-plugin-stealth')();
const bodyParser = require('body-parser');
const path       = require('path');
const fs         = require('fs');

chromium.use(stealth);

// ─── Skill file (system prompt — sent ONCE at the start of every new session) ─
const SKILL_FILE = path.join(__dirname, 'skill.txt');
let skillPrompt = '';
try {
    skillPrompt = fs.readFileSync(SKILL_FILE, 'utf-8').trim();
    console.log(`[SKILL] Loaded skill.txt (${skillPrompt.length} chars).`);
} catch {
    console.log('[SKILL] No skill.txt found — running without system prompt.');
}

const app = express();
app.use(bodyParser.json({ limit: '10mb' }));

// ─── Debug folder ─────────────────────────────────────────────────────────────
const DEBUG_DIR = path.join(__dirname, 'debug');
if (!fs.existsSync(DEBUG_DIR)) fs.mkdirSync(DEBUG_DIR);

function debugShot(label) {
    if (!chatPage) return Promise.resolve();
    const ts   = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(DEBUG_DIR, `${label}-${ts}.png`);
    return chatPage.screenshot({ path: file, fullPage: true }).catch(() => {});
}

// ─── State ────────────────────────────────────────────────────────────────────
let browser      = null;
let chatPage     = null;
let isReady      = false;
let isBusy       = false;
let msgCount     = 0;         // number of user messages sent in this session
let sessionStart = null;      // timestamp of session start

// ─── Selectors ────────────────────────────────────────────────────────────────
const SEL = {
    textarea: '#prompt-textarea',
    stopBtn:  'button[data-testid="stop-button"]',
};

// Popup selectors (anonymous users get sign-up prompts)
const POPUP_SELECTORS = [
    'button[aria-label="Close"]',
    'button:has-text("Stay logged out")',
    'button:has-text("Dismiss")',
    'button:has-text("No thanks")',
    '[data-testid="close-button"]',
    'button:has-text("OK")',
];

// ─── Helpers ──────────────────────────────────────────────────────────────────
async function dismissPopups() {
    for (const sel of POPUP_SELECTORS) {
        try {
            const btn = chatPage.locator(sel).first();
            if (await btn.isVisible({ timeout: 800 })) {
                await btn.click();
                console.log(`[POPUP] Dismissed: ${sel}`);
            }
        } catch (_) {}
    }
}

async function checkForErrorPage() {
    const title     = await chatPage.title().catch(() => '');
    const url       = chatPage.url();
    const lowerTitle = title.toLowerCase();

    if (
        lowerTitle.includes('gateway time-out') ||
        lowerTitle.includes('504')              ||
        lowerTitle.includes('503')              ||
        url.includes('cf-error')               ||
        url.includes('cloudflare')
    ) {
        throw new Error('CLOUDFLARE_ERROR');
    }

    const bodyText  = await chatPage.innerText('body').catch(() => '');
    const lowerBody = bodyText.toLowerCase();
    const limitPhrases = [
        'message limit', "you've reached", 'reached your limit',
        'usage cap', 'too many requests', 'try again later', 'gateway time-out',
    ];
    if (limitPhrases.some(p => lowerBody.includes(p))) {
        throw new Error('RATE_LIMIT');
    }
}

// ─── Ensure textarea is ready (scroll into view, dismiss popups) ──────────────
// Called before every message. Does NOT navigate — stays in the same conversation.
async function ensureTextareaReady() {
    await dismissPopups();
    try {
        await chatPage.waitForSelector(SEL.textarea, { timeout: 10000 });
        // Scroll textarea into view in case we're deep in a long thread
        await chatPage.locator(SEL.textarea).scrollIntoViewIfNeeded();
    } catch {
        await debugShot('textarea-missing');
        throw new Error('Textarea not found in current conversation. Try POST /api/reset.');
    }
}

// ─── Start a fresh session (navigate to chatgpt.com + send skill prompt) ──────
async function startFreshSession() {
    console.log('[SESSION] Starting fresh session...');

    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            await chatPage.goto('https://chatgpt.com/', {
                waitUntil: 'domcontentloaded',
                timeout: 60000,
            });
            break;
        } catch (e) {
            if (attempt === 3) throw e;
            console.log(`[SESSION] Nav attempt ${attempt} failed, retrying...`);
            await new Promise(r => setTimeout(r, 3000));
        }
    }

    await chatPage.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    await checkForErrorPage();
    await dismissPopups();

    try {
        await chatPage.waitForSelector(SEL.textarea, { timeout: 20000 });
    } catch {
        await debugShot('session-start-no-textarea');
        throw new Error('Textarea not found after navigation.');
    }

    // Send skill.txt as the very first message in the conversation
    if (skillPrompt) {
        console.log('[SESSION] Sending skill.txt as opening message...');
        await chatPage.fill(SEL.textarea, skillPrompt);
        await chatPage.keyboard.press('Enter');
        await waitForDone(60000);
        console.log('[SESSION] Skill prompt acknowledged by ChatGPT.');
    }

    msgCount     = 0;
    sessionStart = new Date().toISOString();
    console.log('[SESSION] ✓ Ready. Conversation open.');
}

// ─── Init browser ─────────────────────────────────────────────────────────────
async function initBrowser() {
    console.log('[INIT] Launching stealth Chromium...');
    browser = await chromium.launch({
        headless: true,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-blink-features=AutomationControlled',
        ],
    });

    chatPage = await browser.newPage();
    await chatPage.setViewportSize({ width: 1280, height: 800 });
    await chatPage.setExtraHTTPHeaders({ 'Accept-Language': 'en-US,en;q=0.9' });

    await startFreshSession();
    isReady = true;
}

// ─── Wait for generation to finish ───────────────────────────────────────────
async function waitForDone(timeoutMs = 90000) {
    const deadline = Date.now() + timeoutMs;

    let genStarted = false;
    try {
        await chatPage.waitForSelector(SEL.stopBtn, { state: 'visible', timeout: 8000 });
        genStarted = true;
        console.log('[GEN] Generating...');
    } catch {
        console.log('[GEN] Stop-button did not appear — assuming fast response.');
    }

    if (genStarted) {
        const remaining = deadline - Date.now();
        try {
            await chatPage.waitForSelector(SEL.stopBtn, { state: 'hidden', timeout: remaining });
            console.log('[GEN] Done.');
            await new Promise(r => setTimeout(r, 500)); // brief DOM settle
            return;
        } catch {
            throw new Error('Generation timed out.');
        }
    }

    // Fallback: poll content until stable for 2.4s
    console.log('[GEN] Fallback polling...');
    let lastLen = 0, stableFor = 0;
    while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 600));
        const text = await extractResponseText().catch(() => '');
        if (text.length > 0 && text.length === lastLen) {
            stableFor += 600;
            if (stableFor >= 2400) {
                console.log('[GEN] Content stable — complete.');
                return;
            }
        } else {
            stableFor = 0;
        }
        lastLen = text.length;
    }
    throw new Error('Timed out waiting for response.');
}

// ─── Extract the LAST assistant response (works across all messages) ──────────
async function extractResponseText() {
    const text = await chatPage.evaluate(() => {
        const strategies = [
            () => {
                const nodes = document.querySelectorAll('[data-message-author-role="assistant"] .markdown');
                if (nodes.length) return nodes[nodes.length - 1].innerText.trim();
            },
            () => {
                const parent = [...document.querySelectorAll('[data-message-author-role="assistant"]')].pop();
                if (!parent) return null;
                const md = parent.querySelector('[class*="markdown"]');
                if (md) return md.innerText.trim();
            },
            () => {
                const nodes = document.querySelectorAll('[data-message-author-role="assistant"]');
                if (nodes.length) return nodes[nodes.length - 1].innerText.trim();
            },
            () => {
                const nodes = document.querySelectorAll('.agent-turn');
                if (nodes.length) return nodes[nodes.length - 1].innerText.trim();
            },
            () => {
                const articles = [...document.querySelectorAll('article')].filter(
                    a => a.dataset.testid && a.dataset.testid.includes('conversation-turn')
                );
                const assistantOnes = articles.filter((_, i) => i % 2 === 1);
                if (assistantOnes.length) return assistantOnes[assistantOnes.length - 1].innerText.trim();
            },
        ];
        for (const fn of strategies) {
            try {
                const r = fn();
                if (r && r.length > 0) return r;
            } catch (_) {}
        }
        return '';
    }).catch(() => '');
    return text;
}

// ─── Watchdog ─────────────────────────────────────────────────────────────────
(async function watchdog() {
    while (true) {
        await new Promise(r => setTimeout(r, 30000));
        try {
            if (isReady && chatPage && chatPage.isClosed()) {
                console.log('[WATCHDOG] Page closed — reinitializing...');
                isReady = false;
                await initBrowser();
            }
        } catch (e) {
            console.error('[WATCHDOG]', e.message);
        }
    }
})();

// ─── POST /api/chat — send a message in the CURRENT conversation ──────────────
app.post('/api/chat', async (req, res) => {
    if (!isReady) return res.status(503).json({ status: 'not_ready', message: 'Server is still initializing.' });
    if (isBusy)   return res.status(429).json({ status: 'busy',      message: 'Processing another request, retry shortly.' });

    const { prompt } = req.body;
    if (!prompt?.trim()) return res.status(400).json({ status: 'error', message: 'prompt is required.' });

    isBusy = true;
    msgCount++;
    console.log(`\n[REQ #${msgCount}] "${prompt.substring(0, 60).replace(/\n/g, ' ')}..."`);

    try {
        // Stay in the same conversation — just ensure the textarea is ready
        await ensureTextareaReady();
        await checkForErrorPage();

        await chatPage.fill(SEL.textarea, prompt);
        await chatPage.keyboard.press('Enter');
        console.log(`[REQ #${msgCount}] Submitted.`);

        await waitForDone(90000);

        const response = await extractResponseText();
        if (!response) {
            await debugShot('empty-response');
            throw new Error('Response was empty — selector may have changed. Debug screenshot saved.');
        }

        console.log(`[REQ #${msgCount}] ✓ Got ${response.length} chars.`);
        isBusy = false;
        return res.json({ status: 'success', data: response, msg_index: msgCount });

    } catch (err) {
        console.error(`[REQ #${msgCount}] Error:`, err.message);
        isBusy = false;

        if (err.message === 'RATE_LIMIT') {
            await debugShot('rate-limit');
            return res.json({ status: 'rate_limit', message: 'Anonymous cap reached. Wait a few minutes.' });
        }
        if (err.message === 'CLOUDFLARE_ERROR') {
            await debugShot('cloudflare-error');
            return res.json({ status: 'rate_limit', message: 'Cloudflare block — wait and retry.' });
        }

        let bodyText = '';
        try { bodyText = await chatPage.innerText('body'); } catch (_) {}
        const lowerBody = bodyText.toLowerCase();
        const rateLimited = [
            'usage cap', 'limit reached', 'reached your message limit',
            'message limit', 'try again later', 'too many requests', 'gateway time-out',
        ].some(s => lowerBody.includes(s));

        if (rateLimited) {
            await debugShot('rate-limit-soft');
            return res.json({ status: 'rate_limit', message: 'Anonymous cap reached. Wait a few minutes.' });
        }

        await debugShot('unknown-error');
        return res.json({ status: 'error', message: err.message });
    }
});

// ─── POST /api/reset — start a brand-new conversation ────────────────────────
app.post('/api/reset', async (req, res) => {
    if (isBusy) return res.status(429).json({ status: 'busy', message: 'Cannot reset while processing.' });
    console.log('\n[RESET] Manual session reset requested.');
    try {
        isReady = false;
        await startFreshSession();
        isReady = true;
        return res.json({ status: 'ok', message: 'New conversation started.' });
    } catch (err) {
        return res.status(500).json({ status: 'error', message: err.message });
    }
});

// ─── GET /health ──────────────────────────────────────────────────────────────
app.get('/health', (_, res) => res.json({
    status:       isReady ? 'ready' : 'initializing',
    busy:         isBusy,
    msg_count:    msgCount,
    session_start: sessionStart,
}));

// ─── GET /screenshot — live browser view ─────────────────────────────────────
app.get('/screenshot', async (_, res) => {
    if (!chatPage) return res.status(400).send('No page active.');
    const buf = await chatPage.screenshot({ fullPage: true }).catch(() => null);
    if (!buf) return res.status(500).send('Screenshot failed.');
    res.setHeader('Content-Type', 'image/png');
    res.send(buf);
});

// ─── Start ────────────────────────────────────────────────────────────────────
const PORT = 3000;
app.listen(PORT, async () => {
    console.log(`[SERVER] http://localhost:${PORT}`);
    console.log(`[SERVER] Debug screenshots → ${DEBUG_DIR}`);
    console.log(`[SERVER] Endpoints:`);
    console.log(`         POST /api/chat   — send message in current conversation`);
    console.log(`         POST /api/reset  — start a new conversation`);
    console.log(`         GET  /health     — status + message count`);
    console.log(`         GET  /screenshot — live browser snapshot`);
    await initBrowser();
});

// On server close → browser closes → session gone (natural reset)
process.on('SIGINT', async () => {
    console.log('\n[SERVER] Shutting down — session ended.');
    if (browser) await browser.close();
    process.exit(0);
});
