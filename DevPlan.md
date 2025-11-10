Below is a **hands‑on, step‑by‑step build** with **full code** for the Broker and a minimal browser client. It assumes Apple Silicon. I’ve also included citations to current OSS projects and docs for each third‑party component.

---

## 0) What OpenVoice brings (and doesn’t)

- **Does:** instant voice cloning + high‑quality TTS with style controls; V2 (and V1) are **MIT‑licensed** and **free for commercial use** starting April 2024. [Hugging Face](https://huggingface.co/myshell-ai/OpenVoiceV2/blame/ea66dc9353e660b1dbbe0bebebd4c2d8b105483c/README.md?utm_source=chatgpt.com)
- **Doesn’t:** ASR, LLM, wake‑word/VAD, or transport (WS/WebRTC). We’ll pair OpenVoice with faster‑whisper/whisper.cpp for ASR, **Ollama** or **llama.cpp** for the LLM, and a small **FastAPI WebSocket** Broker for transport. [GitHub+2GitHub+2](https://github.com/ValyrianTech/OpenVoice_server?utm_source=chatgpt.com)

> For faster time‑to‑first‑audio (TTFC), we’ll chunk responses by sentence and call OpenVoice per chunk (the “perceived streaming” approach). If you want true streaming later, there’s a community WS server we can swap in. GitHub
> 

---

## 1) Target experience & measurable bar (Mac POC)

- **Conversational**: partial ASR, incremental LLM tokens, sentence‑chunked TTS, **barge‑in**.
- **Latency goals on Mac** (P95): First ASR partial ≤ **300 ms**; First LLM token ≤ **250 ms**; **TTFC** ≤ **300 ms**; end‑to‑end (speech stop → audible audio) ≤ **900 ms**.
- **Parity**: use same command JSON and guided **medication** session semantics you have today.

---

## 2) What you’ll run locally (all on your Mac)

- **Wake‑word**: your current `wake_word_server.py` (openWakeWord). Note: code is **Apache‑2.0**, but the **pre‑trained models** in the repo are **CC‑BY‑NC‑SA**—fine for POC, train/replace for commercial. [GitHub](https://github.com/dscripka/openWakeWord)
- **ASR (streaming)**:
    - **Option 1 (recommended for POC):** in‑process **faster‑whisper** (CTranslate2). It’s 2–4× faster than original Whisper and memory‑efficient. We’ll produce **partials** via a sliding window + VAD and **finals** on end‑of‑utterance. [GitHub](https://github.com/SYSTRAN/faster-whisper?utm_source=chatgpt.com)
    - **Option 2:** external **faster‑whisper‑server** (OpenAI‑compatible; supports **SSE streaming** and **WS live transcription**). You can plug this into the Broker with a single client class swap. [GitHub](https://github.com/etalab-ia/faster-whisper-server)
    - (Alternative later: **whisper.cpp** with **Core ML encoder** → Apple **ANE** acceleration; see repo notes.) [GitHub](https://github.com/ggml-org/whisper.cpp?utm_source=chatgpt.com)
- **LLM (streaming)**: **Ollama** (native on macOS uses **Metal**), streaming NDJSON; keep model **hot** with `keep_alive` or `OLLAMA_KEEP_ALIVE`. Verify GPU via `ollama ps`. [Ollama Docs+1](https://docs.ollama.com/faq?utm_source=chatgpt.com)
- **TTS (cloned)**: **OpenVoice Server** (FastAPI) → REST endpoints like `/synthesize_speech`, `/base_tts`, `/upload_audio`. Later, you can adopt the **OpenVoice WS streaming** server for earlier first audio. [GitHub+1](https://github.com/ValyrianTech/OpenVoice_server?utm_source=chatgpt.com)
- **Transport**: **FastAPI + WebSocket** Broker (code below). [FastAPI](https://fastapi.tiangolo.com/advanced/websockets/?utm_source=chatgpt.com)
- **VAD**: **webrtcvad** in Broker for barge‑in; optional **Silero VAD** if you want ultra‑light CPU usage (<1 ms/30 ms chunk). [GitHub](https://github.com/snakers4/silero-vad?utm_source=chatgpt.com)

---

## 3) Project layout (fresh build, keep your `streamingModule` only as *reference*)

```
mac-agent/
  bridge/                        # FastAPI + WS Broker (our “Agent Bridge”)
    main.py
    asr_stream.py
    llm_stream.py
    tts_openvoice.py
    vad.py
    audio_utils.py
    requirements.txt
  web/                           # minimal HTML client with AudioWorklet
    index.html
    app.js
    mic-worklet.js
    speaker-worklet.js
  scripts/                       # helpers to run external services
    run_openvoice_server.sh
  README.md

```

---

## 4) Prepare your Mac (Apple Silicon)

```bash
# 4.1 System deps
xcode-select --install
brew install ffmpeg portaudio cmake pkg-config

# 4.2 Python venv (3.11+ recommended)
python3 -m venv ~/.venvs/mac-agent && source ~/.venvs/mac-agent/bin/activate
pip install --upgrade pip

# 4.3 Broker deps
cat > mac-agent/bridge/requirements.txt << 'EOF'
fastapi==0.115.5
uvicorn[standard]==0.32.0
httpx==0.27.2
numpy==2.1.2
scipy==1.11.4
soundfile==0.12.1
webrtcvad==2.0.10
faster-whisper==1.0.1
EOF
pip install -r mac-agent/bridge/requirements.txt

```

**OpenVoice Server (REST):**

```bash
# 4.4 OpenVoice Server (FastAPI)
git clone https://github.com/ValyrianTech/OpenVoice_server
cd OpenVoice_server
pip install -r requirements.txt
# macOS: allow MPS fallback
export PYTORCH_ENABLE_MPS_FALLBACK=1
uvicorn openvoice.openvoice_server:app --host 127.0.0.1 --port 8002

```

Endpoints include `/upload_audio`, `/base_tts`, `/change_voice`, `/synthesize_speech`. [GitHub](https://github.com/ValyrianTech/OpenVoice_server?utm_source=chatgpt.com)

**Ollama (LLM) with Metal:**

```bash
brew install ollama
ollama serve  # run natively (not in Docker) to benefit from Metal
# Suggested small, responsive models for first-token speed:
ollama pull qwen2.5:3b-instruct
# keep model warm for snappier POC
export OLLAMA_KEEP_ALIVE=-1
# verify GPU usage in Processor column:
ollama ps

```

(`OLLAMA_KEEP_ALIVE` and the `keep_alive` request parameter are documented; `ollama ps` shows whether GPU is in use.) [Ollama Docs+1](https://docs.ollama.com/faq?utm_source=chatgpt.com)

*(Optional)* **faster‑whisper‑server** (if you prefer an external ASR):

```bash
git clone https://github.com/etalab-ia/faster-whisper-server
cd faster-whisper-server
pip install -e .
uvicorn faster_whisper_server.app:app --host 127.0.0.1 --port 8001
# Provides OpenAI-compatible /v1/audio/transcriptions with SSE streaming
# and WS live transcription at ws://127.0.0.1:8001/v1/audio/transcriptions

```

(Repo documents **SSE streaming** and **WebSocket live transcription**.) [GitHub](https://github.com/etalab-ia/faster-whisper-server)

---

## 5) **Broker** (FastAPI + WebSocket) – full code

> The Broker accepts a WS from the browser, receives PCM mic frames, emits ASR partials/finals, streams LLM tokens, chunks sentences, calls OpenVoice per sentence, and streams PCM audio back. It also handles barge‑in using VAD (stop TTS if user speaks).
> 

**`mac-agent/bridge/audio_utils.py`**

```python
import numpy as np
from scipy.signal import resample_poly

def float32_to_int16(x: np.ndarray) -> np.ndarray:
    x = np.clip(x, -1.0, 1.0)
    return (x * 32767.0).astype(np.int16)

def int16_to_float32(x: bytes) -> np.ndarray:
    a = np.frombuffer(x, dtype=np.int16).astype(np.float32) / 32767.0
    return a

def resample_pcm_float32(x: np.ndarray, sr_from: int, sr_to: int) -> np.ndarray:
    if sr_from == sr_to:
        return x
    # high-quality polyphase resampling
    g = np.gcd(sr_from, sr_to)
    up, down = sr_to // g, sr_from // g
    return resample_poly(x, up, down)

def monoify(x: np.ndarray) -> np.ndarray:
    if x.ndim == 2 and x.shape[1] > 1:
        return np.mean(x, axis=1)
    return x.reshape(-1)

```

**`mac-agent/bridge/vad.py`**

```python
import webrtcvad
import numpy as np

class VAD:
    def __init__(self, sample_rate=16000, frame_ms=30, aggressiveness=2):
        self.v = webrtcvad.Vad(aggressiveness)
        self.sr = sample_rate
        self.frame_bytes = int(sample_rate * frame_ms / 1000) * 2  # int16 mono

    def is_speech(self, pcm16: bytes) -> bool:
        if len(pcm16) != self.frame_bytes:
            # pad or crop
            if len(pcm16) < self.frame_bytes:
                pcm16 = pcm16 + b"\x00" * (self.frame_bytes - len(pcm16))
            else:
                pcm16 = pcm16[:self.frame_bytes]
        return self.v.is_speech(pcm16, self.sr)

```

(If you later prefer **Silero VAD** for efficiency, it’s well‑known to do <1 ms per 30 ms frame on CPU.) [GitHub](https://github.com/snakers4/silero-vad?utm_source=chatgpt.com)

**`mac-agent/bridge/asr_stream.py`**  *(in‑process faster‑whisper with sliding partials)*

```python
import asyncio, time
import numpy as np
from typing import AsyncIterator, Optional, Tuple
from faster_whisper import WhisperModel

class StreamingASR:
    """
    Simple streaming ASR:
    - Ingests 16kHz float32 mono PCM samples
    - Every tick emits a 'partial' by decoding a sliding window (~2.0 s)
    - Emits a 'final' when VAD says end-of-utterance
    """
    def __init__(self, model_size="distil-small.en", device="cpu"):
        # For Apple Silicon you can set device="cpu" (CTranslate2 is very fast on CPU)
        self.model = WhisperModel(model_size, device=device, compute_type="int8")
        self.buf = np.zeros(0, dtype=np.float32)
        self.utt = np.zeros(0, dtype=np.float32)

    async def add_audio(self, pcm_f32: np.ndarray):
        self.buf = np.concatenate([self.buf, pcm_f32])

    async def partial(self, window_sec=2.0, sr=16000) -> Optional[str]:
        # decode last 'window_sec' seconds if available
        need = int(window_sec * sr)
        if self.buf.size < sr * 0.5:  # don't spam too early
            return None
        w = self.buf[-need:] if self.buf.size > need else self.buf
        segments, _info = self.model.transcribe(w, language="en", vad_filter=False, no_speech_threshold=0.3)
        text = "".join(s.text for s in segments).strip()
        return text or None

    async def finalize(self, sr=16000) -> str:
        # decode full utterance, then clear
        segments, _info = self.model.transcribe(self.utt, language="en", vad_filter=True)
        text = "".join(s.text for s in segments).strip()
        self.buf = np.zeros(0, dtype=np.float32)
        self.utt = np.zeros(0, dtype=np.float32)
        return text

    async def start_utterance(self):
        self.utt = np.zeros(0, dtype=np.float32)

    async def append_utterance(self, pcm_f32: np.ndarray):
        self.utt = np.concatenate([self.utt, pcm_f32])

```

(faster‑whisper is a CTranslate2‑based re‑implementation that’s generally up to **4× faster** than the original Whisper; perfect for CPU on Macs.) [GitHub](https://github.com/SYSTRAN/faster-whisper?utm_source=chatgpt.com)

**`mac-agent/bridge/llm_stream.py`** *(Ollama streaming NDJSON)*

```python
import asyncio, json, httpx

class OllamaClient:
    def __init__(self, base="http://127.0.0.1:11434"):
        self.base = base

    async def stream_chat(self, system: str, user: str, model="qwen2.5:3b-instruct", keep_alive="-1"):
        """
        Streams tokens as they arrive. Yields token strings.
        """
        url = f"{self.base}/api/generate"
        prompt = f"{system}\n\nUser: {user}\nAssistant:"
        payload = {"model": model, "prompt": prompt, "stream": True, "keep_alive": keep_alive}
        async with httpx.AsyncClient(timeout=None) as cli:
            async with cli.stream("POST", url, json=payload) as r:
                async for line in r.aiter_lines():
                    if not line: continue
                    try:
                        obj = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if "response" in obj:
                        yield obj["response"]
                    if obj.get("done"):
                        break

```

(Ollama’s **`/api/generate`** supports `stream` and `keep_alive`; **`OLLAMA_KEEP_ALIVE`** env var also keeps models resident. Use `ollama ps` to confirm processor = GPU.) [Ollama Docs+1](https://docs.ollama.com/faq?utm_source=chatgpt.com)

**`mac-agent/bridge/tts_openvoice.py`** *(OpenVoice Server REST per‑sentence)*

```python
import io, wave, httpx, numpy as np

class OpenVoiceTTS:
    def __init__(self, base="http://127.0.0.1:8002"):
        self.base = base

    async def synth(self, text: str, voice: str = "default", accent="en", speed=1.0) -> np.ndarray:
        """
        Calls OpenVoice_server /synthesize_speech and returns PCM16 mono float32 @ 16kHz.
        """
        url = f"{self.base}/synthesize_speech"
        params = {"text": text, "voice": voice, "accent": accent, "speed": speed}
        async with httpx.AsyncClient(timeout=None) as cli:
            r = await cli.get(url, params=params)
            r.raise_for_status()
            wav_bytes = r.content
        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            sr = wf.getframerate()
            n = wf.getnframes()
            ch = wf.getnchannels()
            pcm16 = wf.readframes(n)
        x = np.frombuffer(pcm16, dtype=np.int16).astype(np.float32) / 32767.0
        if ch > 1:
            x = x.reshape(-1, ch).mean(axis=1)
        # OpenVoice_server typically returns 16k WAV; resample if not
        if sr != 16000:
            from scipy.signal import resample_poly
            g = np.gcd(sr, 16000)
            up, down = 16000 // g, sr // g
            x = resample_poly(x, up, down)
        return x

```

(OpenVoice Server’s endpoints are provided by the community FastAPI server.) [GitHub](https://github.com/ValyrianTech/OpenVoice_server?utm_source=chatgpt.com)

**`mac-agent/bridge/main.py`** *(FastAPI WS; full session flow with barge‑in)*

```python
import json, asyncio, time, uuid
from typing import Dict, Any
import numpy as np
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse
import uvicorn

from audio_utils import int16_to_float32, resample_pcm_float32
from vad import VAD
from asr_stream import StreamingASR
from llm_stream import OllamaClient
from tts_openvoice import OpenVoiceTTS

app = FastAPI()

@app.get("/health")
async def health():
    return {"ok": True}

class Session:
    def __init__(self, ws: WebSocket):
        self.id = str(uuid.uuid4())
        self.ws = ws
        self.sample_rate_client = 48000
        self.voice_id = "default"
        self.asr = StreamingASR(model_size="distil-small.en", device="cpu")
        self.llm = OllamaClient()
        self.tts = OpenVoiceTTS()
        self.vad = VAD(sample_rate=16000, frame_ms=30, aggressiveness=2)
        self.speaking = False
        self.cancel_tts = False
        self.running = True
        self.buffer_16k = np.zeros(0, dtype=np.float32)
        self.in_utterance = False
        self.last_speech_time = 0

    async def send_json(self, obj: Dict[str, Any]):
        await self.ws.send_text(json.dumps(obj))

    async def send_audio_pcm16(self, pcm16_bytes: bytes):
        # send binary frames to client for playback
        await self.ws.send_bytes(pcm16_bytes)

@app.websocket("/stream")
async def stream(ws: WebSocket):
    await ws.accept()
    sess = Session(ws)
    await sess.send_json({"type":"ready","session_id":sess.id})

    async def producer():
        """
        Pull mic audio frames from client, resample to 16k, update VAD/ASR,
        and handle barge-in while TTS is speaking.
        """
        try:
            while True:
                msg = await ws.receive()
                if "bytes" in msg:
                    # Expect Int16 PCM from client AudioWorklet (48k mono)
                    pcm16 = msg["bytes"]
                    # VAD operates on int16@16k 30ms frames
                    # First, convert to float32@48k, then downsample to 16k:
                    f32_48k = int16_to_float32(pcm16)
                    f32_16k = resample_pcm_float32(f32_48k, sess.sample_rate_client, 16000)
                    sess.buffer_16k = np.concatenate([sess.buffer_16k, f32_16k])

                    # 30 ms chunks for VAD
                    bytes16 = (f32_16k * 32767.0).astype(np.int16).tobytes()
                    step = sess.vad.frame_bytes
                    for off in range(0, len(bytes16), step):
                        frame = bytes16[off:off+step]
                        if len(frame) < step: break
                        speech = sess.vad.is_speech(frame)
                        now = time.time()
                        if speech:
                            if not sess.in_utterance:
                                await sess.asr.start_utterance()
                                sess.in_utterance = True
                            # append to utterance
                            f = np.frombuffer(frame, dtype=np.int16).astype(np.float32)/32767.0
                            await sess.asr.append_utterance(f)
                            sess.last_speech_time = now
                            # barge-in: if user speaks while we are speaking, stop TTS immediately
                            if sess.speaking:
                                sess.cancel_tts = True
                                await sess.send_json({"type":"barge_in"})
                        # Emit periodic partials
                        if sess.in_utterance and now - sess.last_speech_time > 0.18:
                            part = await sess.asr.partial()
                            if part:
                                await sess.send_json({"type":"asr.partial","text":part})
                        # End-of-utterance if silence > 0.45s
                        if sess.in_utterance and (now - sess.last_speech_time) > 0.45:
                            final = await sess.asr.finalize()
                            sess.in_utterance = False
                            await sess.send_json({"type":"asr.final","text":final})
                            if final:
                                asyncio.create_task(handle_llm_tts(sess, final))
                elif "text" in msg:
                    # control messages from client (e.g., config)
                    try:
                        obj = json.loads(msg["text"])
                        if obj.get("type") == "config":
                            sess.sample_rate_client = int(obj.get("sample_rate", 48000))
                            sess.voice_id = obj.get("voice_id","default")
                    except Exception:
                        pass
        except WebSocketDisconnect:
            sess.running = False

    async def handle_llm_tts(sess: Session, user_text: str):
        # System prompt should reflect your command & guided medication logic.
        system = (
            "You are a voice command assistant. "
            "When the user asks for faucet commands, emit short, concrete responses. "
            "Guide medication sessions concisely. Keep sentences short."
        )
        # Sentence-wise accumulation for perceived streaming
        async def yield_sentences():
            buf = ""
            async for tok in sess.llm.stream_chat(system, user_text):
                await sess.send_json({"type":"llm.delta","text":tok})
                buf += tok
                # basic sentence segmentation
                while any(p in buf for p in [". ","? ","! "]):
                    for p in [". ","? ","! "]:
                        idx = buf.find(p)
                        if idx != -1:
                            sent = buf[:idx+2].strip()
                            buf = buf[idx+2:]
                            yield sent
                            break
            if buf.strip():
                yield buf.strip()

        try:
            async for sent in yield_sentences():
                if sess.cancel_tts:
                    sess.cancel_tts = False
                    break
                # Synthesize this sentence via OpenVoice
                wav_f32 = await sess.tts.synth(sent, voice=sess.voice_id, accent="en", speed=1.0)
                pcm16 = (np.clip(wav_f32, -1, 1) * 32767.0).astype(np.int16).tobytes()
                sess.speaking = True
                await sess.send_json({"type":"tts.start"})
                # Chunk PCM to ~20ms frames for smoother playback
                frame = int(16000 * 0.02) * 2  # bytes for int16 mono
                for off in range(0, len(pcm16), frame):
                    if sess.cancel_tts:  # barge-in
                        sess.cancel_tts = False
                        break
                    await sess.send_audio_pcm16(pcm16[off:off+frame])
                    await asyncio.sleep(0.002)  # pacing
                await sess.send_json({"type":"tts.end"})
                sess.speaking = False
            await sess.send_json({"type":"llm.done"})
        except Exception as e:
            await sess.send_json({"type":"error","where":"llm_tts","detail":str(e)})

    await asyncio.gather(producer())

if __name__ == "__main__":
    uvicorn.run("main:app", host="127.0.0.1", port=8082, reload=False)

```

---

## 6) Minimal browser client (HTML + AudioWorklet)

> Sends PCM Int16 mic frames via WS; receives PCM Int16 back and plays them with an AudioWorklet ring‑buffer. (This approach is well‑established for low‑latency PCM over WS.) MDN Web Docs+2Medium+2
> 

**`mac-agent/web/index.html`**

```html
<!doctype html>
<html>
<head>
  <meta charset="utf-8"/>
  <title>Mac Agent POC (WS)</title>
  <style> body { font: 14px/1.4 system-ui, sans-serif; padding: 20px; } #log { white-space: pre-wrap; } </style>
</head>
<body>
  <h2>Mac Agent POC (WebSocket)</h2>
  <button id="connect">Connect</button>
  <button id="disconnect" disabled>Disconnect</button>
  <label>Voice ID: <input id="voice" value="default"></label>
  <div id="log"></div>
  <script src="app.js"></script>
</body>
</html>

```

**`mac-agent/web/mic-worklet.js`**

```jsx
class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.port.onmessage = (e) => {};
  }
  process(inputs, outputs, parameters) {
    const input = inputs[0];
    if (input && input[0]) {
      // Float32 PCM from AudioContext sampleRate (likely 48k) mono channel 0
      const f32 = input[0];
      // Send to main thread for WS shipping (we keep float to avoid extra copies here)
      this.port.postMessage(f32);
    }
    return true;
  }
}
registerProcessor('mic-processor', MicProcessor);

```

**`mac-agent/web/speaker-worklet.js`**

```jsx
class SpeakerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.port.onmessage = (e) => {
      if (e.data?.type === 'push') {
        this.queue.push(e.data.pcm16);
      }
    };
    this.frameBytes = 128 * 2; // 128 samples * 2 bytes (int16) mono
  }
  process(inputs, outputs, parameters) {
    const out = outputs[0][0];
    // fill from queued Int16 chunks
    let i = 0;
    while (i < out.length) {
      if (this.current && this.offset < this.current.length) {
        const sample = (this.current[this.offset] | (this.current[this.offset+1] << 8));
        let s = sample > 32767 ? sample - 65536 : sample;
        out[i++] = s / 32767.0;
        this.offset += 2;
      } else if (this.queue.length) {
        this.current = this.queue.shift();
        this.offset = 0;
      } else {
        // underrun
        out[i++] = 0;
      }
    }
    return true;
  }
}
registerProcessor('speaker-processor', SpeakerProcessor);

```

**`mac-agent/web/app.js`**

```jsx
const logEl = document.getElementById('log');
const btnConnect = document.getElementById('connect');
const btnDisconnect = document.getElementById('disconnect');
const voiceInput = document.getElementById('voice');

let ws, ac, micNode, speakerNode, micStream, micPort, speakerPort, wsOpen=false;

function log(s){ logEl.textContent += s + '\n'; }
function int16FromFloat32(f32) {
  const out = new Int16Array(f32.length);
  for (let i=0;i<f32.length;i++){
    const s = Math.max(-1, Math.min(1, f32[i]));
    out[i] = s < 0 ? s * 32768 : s * 32767;
  }
  return out;
}

async function initAudio() {
  ac = new AudioContext({sampleRate: 48000});
  await ac.audioWorklet.addModule('mic-worklet.js');
  await ac.audioWorklet.addModule('speaker-worklet.js');
  micStream = await navigator.mediaDevices.getUserMedia({audio: { channelCount: 1, sampleRate: 48000 }, video:false});
  const src = ac.createMediaStreamSource(micStream);

  micNode = new AudioWorkletNode(ac, 'mic-processor', {numberOfInputs:1, numberOfOutputs:0});
  src.connect(micNode);
  micPort = micNode.port;

  const speaker = ac.createGain();
  speaker.gain.value = 1.0;
  speakerNode = new AudioWorkletNode(ac, 'speaker-processor', {numberOfInputs:0, numberOfOutputs:1, outputChannelCount:[1]});
  speakerNode.connect(speaker).connect(ac.destination);
  speakerPort = speakerNode.port;
}

btnConnect.onclick = async () => {
  if (!ac) await initAudio();
  ws = new WebSocket('ws://127.0.0.1:8082/stream');
  ws.binaryType = "arraybuffer";
  ws.onopen = () => {
    wsOpen = true;
    btnConnect.disabled = true; btnDisconnect.disabled = false;
    ws.send(JSON.stringify({type:"config", sample_rate: ac.sampleRate, voice_id: voiceInput.value || "default"}));
    log('WS connected');
  };
  ws.onmessage = (ev) => {
    if (typeof ev.data === 'string') {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'ready') log('Session ' + msg.session_id);
      if (msg.type === 'asr.partial') log('partial: ' + msg.text);
      if (msg.type === 'asr.final') log('final: ' + msg.text);
      if (msg.type === 'llm.delta') {/* optional UI */}
      if (msg.type === 'barge_in') log('barge-in');
      if (msg.type === 'error') log('error: ' + msg.detail);
    } else {
      // audio PCM16 chunk
      const pcm16 = new Uint8Array(ev.data); // bytes
      speakerPort.postMessage({type:'push', pcm16});
    }
  };
  ws.onclose = () => { wsOpen=false; btnConnect.disabled=false; btnDisconnect.disabled=true; log('WS closed'); };
  // Ship mic frames to WS
  micPort.onmessage = (e) => {
    if (!wsOpen) return;
    const f32 = e.data;
    const i16 = int16FromFloat32(f32);
    ws.send(i16.buffer);
  };
};
btnDisconnect.onclick = () => { if (ws) ws.close(); if (ac) ac.close(); };

```

> If you later decide to keep your existing React WebRTC UI, we’ll re‑point your hook to this broker or move to a WebRTC server (Variant B). For now, WS is the fastest path. FastAPI’s WS support is straightforward and robust. FastAPI
> 

---

## 7) Run it end‑to‑end

1. **Start OpenVoice Server** (port **8002**)
2. **Start Ollama** (`ollama serve`) and pull **`qwen2.5:3b-instruct`** (or another small instruct model). Keep it hot (`OLLAMA_KEEP_ALIVE=-1`). [Ollama Docs](https://docs.ollama.com/faq?utm_source=chatgpt.com)
3. **Start Broker**
    
    ```bash
    cd mac-agent/bridge && python main.py
    
    ```
    
4. **Open the client**
    
    ```bash
    cd ../web && python -m http.server 8009
    open http://127.0.0.1:8009/
    
    ```
    
5. Click **Connect**, speak a command (or start the guided **medication** flow), observe **partials/finals**, and hear cloned‑voice playback.
6. Speak over the agent (barge‑in) → playback stops ≤ ~150 ms and ASR picks you up.

---

## 8) Instrumentation & acceptance

Add timestamps throughout the Broker:

- **On mic frame arrival** → **first ASR partial**
- **On ASR final** → **first LLM token**
- **On TTS call** → **first PCM chunk to client (TTFC)**
- **End‑to‑end**: last voice frame time → first audible sample time (use Worklet to log when first non‑zero is written).

For **Ollama**, verify **GPU/keep‑alive** with docs: `OLLAMA_KEEP_ALIVE` env var and `keep_alive` request param; `ollama ps` shows GPU in “Processor.” [Ollama Docs+1](https://docs.ollama.com/faq?utm_source=chatgpt.com)

---

## 9) Notes, swaps, and upgrades

- **OpenVoice true streaming**: Swap your TTS client to connect to **openvoice.streaming.server** (FastAPI + WS). This server pushes **audio chunks** progressively over WS, reducing TTFC further. [GitHub](https://github.com/Arunprakaash/openvoice.streaming.server?utm_source=chatgpt.com)
- **faster‑whisper server** instead of in‑proc: Point `StreamingASR` to `ws://127.0.0.1:8001/v1/audio/transcriptions` and forward partials/finals (the repo shows **SSE** and **WS live transcription**). [GitHub](https://github.com/etalab-ia/faster-whisper-server)
- **whisper.cpp** (Core ML encoder on Apple Silicon/ANE) for alternative ASR: great speed with the **Core ML** path. [GitHub](https://github.com/ggml-org/whisper.cpp?utm_source=chatgpt.com)
- **AudioWorklet buffering**: You can shift to **SharedArrayBuffer + ring buffer** if you hit underruns, but most POCs don’t need it. [GitHub](https://github.com/GoogleChromeLabs/web-audio-samples/issues/322?utm_source=chatgpt.com)
- **Grammar/structured outputs**: If you need “function‑call‑like” JSON for device commands, you can constrain LLM output via **JSON/grammar** (available in llama.cpp server variants) and keep your `/hardware` path untouched. [GitHub](https://github.com/ggml-org/llama.cpp/issues/11847?utm_source=chatgpt.com)

---

## 10) Optional: Streamlit UI (quickest way if you don’t want to touch any front‑end)

If you’d rather prototype the UX in Python only, use **streamlit‑webrtc** to grab mic audio and play the output. (It streams **audio** via WebRTC to your Python process, which can call the same ASR/LLM/TTS code.) Docs & examples: [Whitphx+1](https://whitphx.github.io/streamlit-webrtc/?utm_source=chatgpt.com)

```bash
pip install streamlit streamlit-webrtc av

```

**`streamlit_app.py`** (skeleton, *sendonly* to start; expand as needed):

```python
import av, numpy as np, streamlit as st
from streamlit_webrtc import webrtc_streamer, WebRtcMode
# Here, you can reuse the ASR/LLM/TTS classes directly in-process for a one-file demo.
st.set_page_config(layout="wide")
st.title("Mac Agent POC (Streamlit)")
st.info("Prototype using streamlit-webrtc. For WS browser client, use the HTML demo.")
def audio_frame_callback(frame: av.AudioFrame):
    # Convert to float32 mono 48k, downsample to 16k, push through ASR pipeline, etc.
    # For a minimal POC, just show levels or forward to your in-proc ASR.
    return frame
webrtc_streamer(
    key="sendonly-audio",
    mode=WebRtcMode.SENDONLY,
    audio_frame_callback=audio_frame_callback,
    media_stream_constraints={"audio": True, "video": False},
)

```

This is great for dev speed, but your WS HTML worklet client is closer to your existing UI and will be easier to port back to your React app. [Whitphx](https://whitphx.github.io/streamlit-webrtc/?utm_source=chatgpt.com)

---

## 11) Why this plan is current & safe

- **OpenVoice** is specifically focused on **voice cloning + TTS**; V2/V1 under **MIT** since **April 2024** (free for commercial use). [Hugging Face](https://huggingface.co/myshell-ai/OpenVoiceV2/blame/ea66dc9353e660b1dbbe0bebebd4c2d8b105483c/README.md?utm_source=chatgpt.com)
- **OpenVoice Server** (FastAPI) provides exactly the endpoints you need; a community **WS streaming** server exists when you want true chunked TTS. [GitHub+1](https://github.com/ValyrianTech/OpenVoice_server?utm_source=chatgpt.com)
- **faster‑whisper** is the go‑to ASR backend (2–4× faster than Whisper) and there’s an **OpenAI‑compatible server** with **SSE** and **WS live transcription**. [GitHub+1](https://github.com/SYSTRAN/faster-whisper?utm_source=chatgpt.com)
- **Ollama** is built for Apple Silicon and **Metal**; you can **keep models warm** and verify GPU use with `ollama ps`. [Ollama Docs+1](https://docs.ollama.com/faq?utm_source=chatgpt.com)
- **FastAPI + WebSockets** are straightforward, and **AudioWorklet** is the correct low‑latency primitive for streaming PCM in browsers. [FastAPI+1](https://fastapi.tiangolo.com/advanced/websockets/?utm_source=chatgpt.com)

---

## 12) Day‑1 checklist (fastest path)

1. **Run OpenVoice Server** on :8002; test:
    
    ```
    curl 'http://127.0.0.1:8002/synthesize_speech?text=Hello&voice=default&accent=en&speed=1' > /tmp/out.wav
    
    ```
    
    [GitHub](https://github.com/ValyrianTech/OpenVoice_server?utm_source=chatgpt.com)
    
2. **Start Ollama**; pull `qwen2.5:3b-instruct`; set `OLLAMA_KEEP_ALIVE=-1`; confirm GPU with `ollama ps`. [Ollama Docs+1](https://docs.ollama.com/faq?utm_source=chatgpt.com)
3. **Run the Broker** on :8082; then open **web/index.html** via `python -m http.server 8009`.
4. Speak a command; observe **partial/final**, **LLM tokens**, **cloned TTS**; try **barge‑in**.
5. If TTFC > 300 ms, consider the **OpenVoice WS streaming** server next. [GitHub](https://github.com/Arunprakaash/openvoice.streaming.server?utm_source=chatgpt.com)

---

### Appendix: If you need external references again

- **OpenVoice (MIT; V2 commercial OK):** Hugging Face README (MIT/Free Commercial), GitHub, paper. [Hugging Face+2GitHub+2](https://huggingface.co/myshell-ai/OpenVoiceV2/blame/ea66dc9353e660b1dbbe0bebebd4c2d8b105483c/README.md?utm_source=chatgpt.com)
- **OpenVoice Server** (FastAPI, REST) & **WS streaming server**. [GitHub+1](https://github.com/ValyrianTech/OpenVoice_server?utm_source=chatgpt.com)
- **openWakeWord** (Apache‑2.0 code, **pre‑trained models CC‑BY‑NC‑SA**). [GitHub](https://github.com/dscripka/openWakeWord)
- **Silero VAD** speed claims. [GitHub](https://github.com/snakers4/silero-vad?utm_source=chatgpt.com)
- **faster‑whisper‑server** (SSE & WS live transcription). [GitHub](https://github.com/etalab-ia/faster-whisper-server)
- **whisper.cpp** Core ML encoder on **ANE**. [GitHub](https://github.com/ggml-org/whisper.cpp?utm_source=chatgpt.com)
- **Ollama** keep‑alive, GPU detection (“Processor” in `ollama ps`). [Ollama Docs+1](https://docs.ollama.com/faq?utm_source=chatgpt.com)
- **FastAPI WebSockets** & **AudioWorklet** references. [FastAPI+1](https://fastapi.tiangolo.com/advanced/websockets/?utm_source=chatgpt.com)