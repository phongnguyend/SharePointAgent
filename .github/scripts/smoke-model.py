import json
import math
import os
import struct
import urllib.request

endpoint = os.environ["MODEL_ENDPOINT"].rstrip("/")
model = os.environ["MODEL_ID"]
llm = model in ("gemma", "qwen4")
if llm:
    path = "/v1/chat/completions"
    data = json.dumps({"model": model, "messages": [{"role": "user", "content": "Reply with Hello."}],
                       "max_tokens": 128, "temperature": 0}).encode()
else:
    path = "/v1/animate"
    data = b"".join(struct.pack("<h", int(9000 * math.sin(i * 0.08))) for i in range(16000))
request = urllib.request.Request(endpoint + path, data=data, headers={
    "Content-Type": "application/json" if llm else "application/octet-stream",
    "Authorization": "Bearer " + os.environ["MODEL_API_KEY"],
})
with urllib.request.urlopen(request, timeout=180) as response:
    result = json.load(response)
if llm:
    if not result["choices"][0]["message"]["content"].strip():
        raise RuntimeError(f"Missing {model} response")
elif (result["fps"] != 30 or len(result["frames"]) != 30 or "jawOpen" not in result["names"]
      or any(len(frame) != 52 or not all(0 <= x <= 1 for x in frame) for frame in result["frames"])):
    raise RuntimeError("Invalid facial animation")
print("Inference smoke check passed")
