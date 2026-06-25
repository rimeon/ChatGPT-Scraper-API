import urllib.request
import urllib.error
import json

API_URL = "http://localhost:3000/api/chat"

def ask(prompt: str) -> None:
    payload = json.dumps({"prompt": prompt}).encode("utf-8")
    req = urllib.request.Request(
        API_URL,
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            result = json.loads(resp.read().decode("utf-8"))
    except urllib.error.URLError as e:
        print(f"\n[ERROR] Could not reach server: {e.reason}")
        print("Make sure the API server is running:  node api-server.js")
        return

    status = result.get("status")
    if status == "success":
        print("\n--- ChatGPT Response ---")
        print(result["data"])
        print("------------------------")
    elif status == "rate_limit":
        print("\n[RATE LIMIT] Anonymous message cap reached. Wait a few minutes and try again.")
    elif status == "busy":
        print("\n[BUSY] Server is processing another request. Retry shortly.")
    else:
        print(f"\n[{status.upper()}] {result.get('message', 'Unknown error')}")


def main():
    print("ChatGPT API Client  (type 'exit' or 'quit' to stop)\n")
    while True:
        try:
            prompt = input("You: ").strip()
        except (EOFError, KeyboardInterrupt):
            print("\nBye!")
            break

        if not prompt:
            continue
        if prompt.lower() in ("exit", "quit"):
            print("Bye!")
            break

        ask(prompt)


if __name__ == "__main__":
    main()
