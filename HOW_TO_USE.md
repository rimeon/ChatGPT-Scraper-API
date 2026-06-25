# ChatGPT Web API — How to Use

A local REST API that wraps ChatGPT anonymously using a stealth browser.  
No OpenAI API key required.

---

## Quick Start

**1. Install dependencies (first time only)**
```bash
npm install
```

**2. Start the server**
```bash
node api-server.js
```

Wait for this line before making any requests:
```
[SESSION] ✓ Ready. Conversation open.
```

**3. Talk to it**
```bash
# Python client (interactive REPL)
python ask.py

# Or fire a one-off request
curl -s -X POST http://localhost:3000/api/chat \
  -H "Content-Type: application/json" \
  -d "{\"prompt\": \"Hello!\"}"
```

---

## API Reference

Base URL: `http://localhost:3000`

---

### `POST /api/chat`

Send a message in the **current conversation**. ChatGPT remembers everything said since the server started.

**Request**
```json
{
  "prompt": "your message here"
}
```

**Response — success**
```json
{
  "status": "success",
  "data": "ChatGPT's reply text",
  "msg_index": 3
}
```

**Response — rate limited**
```json
{
  "status": "rate_limit",
  "message": "Anonymous cap reached. Wait a few minutes."
}
```

**Response — server busy**
```json
{
  "status": "busy",
  "message": "Processing another request, retry shortly."
}
```

**cURL example**
```bash
curl -X POST http://localhost:3000/api/chat \
  -H "Content-Type: application/json" \
  -d "{\"prompt\": \"What is the capital of France?\"}"
```

**Python example**
```python
import urllib.request, json

def ask(prompt):
    payload = json.dumps({"prompt": prompt}).encode()
    req = urllib.request.Request(
        "http://localhost:3000/api/chat",
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST"
    )
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read())

result = ask("Explain black holes in one sentence.")
print(result["data"])
```

**JavaScript (fetch) example**
```js
const res = await fetch("http://localhost:3000/api/chat", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ prompt: "Explain black holes in one sentence." })
});
const data = await res.json();
console.log(data.data);
```

---

### `POST /api/reset`

Start a **fresh conversation** without restarting the server.  
The `skill.txt` rules are re-sent as the opening message automatically.

**Request** — no body needed

**Response**
```json
{
  "status": "ok",
  "message": "New conversation started."
}
```

**cURL example**
```bash
curl -X POST http://localhost:3000/api/reset
```

**Python example**
```python
import urllib.request, json

req = urllib.request.Request(
    "http://localhost:3000/api/reset",
    data=b"{}",
    headers={"Content-Type": "application/json"},
    method="POST"
)
with urllib.request.urlopen(req) as r:
    print(json.loads(r.read()))
# → {'status': 'ok', 'message': 'New conversation started.'}
```

---

### `GET /health`

Check if the server is ready, busy, and how many messages have been sent.

**Response**
```json
{
  "status": "ready",
  "busy": false,
  "msg_count": 5,
  "session_start": "2026-06-19T04:19:34.000Z"
}
```

**cURL example**
```bash
curl http://localhost:3000/health
```

**Python example**
```python
import urllib.request, json

with urllib.request.urlopen("http://localhost:3000/health") as r:
    print(json.loads(r.read()))
```

---

### `GET /screenshot`

Returns a live PNG screenshot of what the browser currently sees.  
Useful for debugging when something goes wrong.

**cURL example — save to file**
```bash
curl http://localhost:3000/screenshot --output live.png
```

**Python example**
```python
import urllib.request

with urllib.request.urlopen("http://localhost:3000/screenshot") as r:
    with open("live.png", "wb") as f:
        f.write(r.read())
```

---

## Conversation Behaviour

| Scenario | What happens |
|----------|-------------|
| Server starts | Fresh browser opens, `skill.txt` sent as first message |
| `POST /api/chat` | Message sent in the **same thread** — ChatGPT has full context |
| `POST /api/reset` | New conversation, `skill.txt` re-sent, `msg_count` resets to 0 |
| Server stopped (`Ctrl+C`) | Browser closes, session gone — next start is a clean slate |

---

## Customising the System Prompt (`skill.txt`)

Edit [`skill.txt`](./skill.txt) to change how ChatGPT behaves in every session.  
It is sent **once** at the start of each conversation before any user message.

```
You are a helpful, concise assistant.

Rules:
- Answer directly. No filler phrases.
- Keep responses short unless detail is asked for.
- If asked to write code, include only the code and a brief explanation.
```

Changes take effect the next time the server starts or `/api/reset` is called.

---

## Batch Mode

To run many prompts overnight, use the batch runner:

**1. Add prompts to `prompts.txt`** (one per line)
```
What is quantum entanglement?
Summarise the French Revolution in 3 bullet points.
Write a Python function to reverse a string.
```

**2. Run the batch**
```bash
node runner.js
```

Output is saved to `results.jsonl` — one JSON object per line.

---

## Troubleshooting

| Problem | Fix |
|---------|-----|
| `status: not_ready` | Server is still starting. Wait for "Ready" log line. |
| `status: rate_limit` | Anonymous limit hit. Wait ~20 minutes, then retry or call `/api/reset`. |
| `status: busy` | Another request is in flight. Retry after a few seconds. |
| Empty response / wrong answer | Check `debug/` folder for timestamped screenshots of what the browser saw. |
| Server crashed on startup | Check `debug/startup-error-*.png` — usually a Cloudflare block on your IP. |

---

## File Structure

```
ChatgptWebApi/
├── api-server.js   ← main server (always start this first)
├── skill.txt       ← system prompt / rules sent at session start
├── ask.py          ← interactive Python client
├── ask.js          ← interactive JavaScript client
├── runner.js       ← batch runner (prompts.txt → results.jsonl)
├── prompts.txt     ← batch input prompts
├── results.jsonl   ← batch output results
└── debug/          ← error screenshots (timestamped, auto-created)
```
