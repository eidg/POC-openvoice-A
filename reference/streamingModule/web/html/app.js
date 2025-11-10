const API_BASE = `http://localhost:${new URLSearchParams(location.search).get('api') || '8080'}/api`;

const $start = document.getElementById('start');
const $end   = document.getElementById('end');
// Push-to-Talk removed
const $autoVad = document.getElementById('autoVad');
const $assistantAudio = document.getElementById('assistant');
const $transcript = document.getElementById('transcript');
const $tokensUser = document.getElementById('tokensUser');
const $tokensAssistant = document.getElementById('tokensAssistant');
const $tokensTotal = document.getElementById('tokensTotal');
const $costEstimate = document.getElementById('costEstimate');
const $bulb = document.getElementById('bulb');
const $bulbStatus = document.getElementById('bulbStatus');
const $normalMode = document.getElementById('normalMode');
const $normalModeStatus = document.getElementById('normalModeStatus');

// Debug: Check if elements are found
console.log('DOM elements found:', {
  bulb: !!$bulb,
  bulbStatus: !!$bulbStatus,
  normalMode: !!$normalMode,
  normalModeStatus: !!$normalModeStatus
});

let pc = null;                 // RTCPeerConnection
let dc = null;                 // DataChannel "oai-events"
let localStream = null;        // MediaStream (mic)
let remoteStream = null;       // MediaStream (assistant audio)
let micTrack = null;           // MediaStreamTrack (audio)
let connected = false;
let usingAutoVAD = true;

// Token and cost estimation
const urlParams = new URLSearchParams(location.search);
const priceInPerK = parseFloat(urlParams.get('price_in') || '0');    // $ per 1K input tokens
const priceOutPerK = parseFloat(urlParams.get('price_out') || '0');  // $ per 1K output tokens
let userTokens = 0;
let assistantTokens = 0;

function estimateTokensFromText(s) {
  // Very rough heuristic: ~4 chars per token for English
  if (!s) return 0;
  const chars = s.trim().length;
  if (chars <= 0) return 0;
  return Math.max(1, Math.ceil(chars / 4));
}

// Smart Light helpers
let lightOn = false;
function setLight(on) {
  lightOn = !!on;
  if ($bulb) {
    $bulb.classList.toggle('on', lightOn);
    $bulb.setAttribute('aria-label', lightOn ? 'Light is on' : 'Light is off');
  }
  if ($bulbStatus) {
    $bulbStatus.textContent = lightOn ? 'Light is ON' : 'Light is OFF';
    $bulbStatus.classList.toggle('muted', !lightOn);
  }
}

function maybeHandleLightIntent(text) {
  if (!text) return false;
  const t = text.toLowerCase();
  // common phrasings
  if (/(turn|switch)\s+(the\s+)?light\s+on/.test(t) || /turn\s+on\s+(the\s+)?light/.test(t) || /lights?\s+on/.test(t)) { 
    console.log('Light ON command detected:', text);
    setLight(true); 
    return true; 
  }
  if (/(turn|switch)\s+(the\s+)?light\s+off/.test(t) || /turn\s+off\s+(the\s+)?light/.test(t) || /lights?\s+off/.test(t)) { 
    console.log('Light OFF command detected:', text);
    setLight(false); 
    return true; 
  }
  return false;
}

// Normal Mode helpers
let normalModeOn = false;
function setNormalMode(on) {
  normalModeOn = !!on;
  if ($normalMode) {
    $normalMode.classList.toggle('on', normalModeOn);
    $normalMode.setAttribute('aria-label', normalModeOn ? 'Normal Mode is on' : 'Normal Mode is off');
  }
  if ($normalModeStatus) {
    $normalModeStatus.textContent = normalModeOn ? 'Normal Mode is ON' : 'Normal Mode is OFF';
    $normalModeStatus.classList.toggle('muted', !normalModeOn);
  }
}

function maybeHandleNormalModeIntent(text) {
  if (!text) return false;
  const t = text.toLowerCase();
  // Turn on patterns
  if (/(turn|switch)\s+on\s+normal\s+mode/.test(t) || /turn\s+on\s+normal/.test(t) || /normal\s+mode\s+on/.test(t) || /enable\s+normal\s+mode/.test(t)) { 
    console.log('Normal Mode ON command detected:', text);
    setNormalMode(true); 
    return true; 
  }
  // Turn off patterns (faucet off)
  if (/faucet\s+off/.test(t) || /turn\s+off\s+faucet/.test(t) || /disable\s+normal\s+mode/.test(t) || /normal\s+mode\s+off/.test(t)) { 
    console.log('Normal Mode OFF command detected:', text);
    setNormalMode(false); 
    return true; 
  }
  return false;
}

function updateCostUI() {
  const total = userTokens + assistantTokens;
  $tokensUser && ($tokensUser.textContent = String(userTokens));
  $tokensAssistant && ($tokensAssistant.textContent = String(assistantTokens));
  $tokensTotal && ($tokensTotal.textContent = String(total));
  const cost = (userTokens * (priceInPerK / 1000)) + (assistantTokens * (priceOutPerK / 1000));
  $costEstimate && ($costEstimate.textContent = cost.toFixed(4));
}

function logTranscript(line) {
  const div = document.createElement('div');
  div.textContent = line;
  $transcript.appendChild(div);
  $transcript.scrollTop = $transcript.scrollHeight;
}

async function createEphemeralSession() {
  const r = await fetch(`${API_BASE}/ephemeral`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      voice: "coral" // or "verse"; both are shown across OpenAI samples
    })
  });
  if (!r.ok) throw new Error(await r.text());
  return r.json(); // includes client_secret.value and session params
}

async function startVoiceSession() {
  try {
    if ($start) $start.disabled = true;
    usingAutoVAD = $autoVad ? $autoVad.checked : true;

    // 1) Ask backend for ephemeral token/session
    const session = await createEphemeralSession();
    const EPHEMERAL_KEY = session?.client_secret?.value;
    if (!EPHEMERAL_KEY) throw new Error('No ephemeral token in response');

    // 2) Prepare WebRTC
    pc = new RTCPeerConnection({
      iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }]
    });
    remoteStream = new MediaStream();
    $assistantAudio.srcObject = remoteStream;

    // A: remote audio
    pc.addEventListener('track', (e) => {
      remoteStream.addTrack(e.track);
    });

    // B: Data channel for Realtime control/events (JSON)
    dc = pc.createDataChannel('oai-events');
    dc.addEventListener('open', () => {
      // Configure session after data channel opens (optional)
      const evt = {
        type: "session.update",
        session: {
          // ensure voice playback and transcripts are enabled
          modalities: ["audio", "text"],
          turn_detection: usingAutoVAD ? { type: "server_vad" } : { type: "none" },
          // shorter replies keep voice interactions snappy
          instructions: "You are a concise, friendly voice assistant. Keep answers brief. Always respond in English only. If the user speaks another language, politely respond in English. IMPORTANT: You have smart light control capabilities. When users ask you to turn the light on or off, respond with exactly 'The light is on' or 'The light is off' as appropriate. Do not say you cannot control lights. You also have Normal Mode control capabilities. When users ask you to turn on Normal Mode, respond with exactly 'Normal Mode is on'. When users say 'Faucet Off', respond with exactly 'The faucet is off'. Do not say you cannot control Normal Mode.",
          // voice: "coral"
        }
      };
      dc.send(JSON.stringify(evt));
    });

    // C: Listen to server events on data channel (for transcripts, errors)
    dc.addEventListener('message', (m) => {
      try {
        const evt = JSON.parse(m.data);
        switch (evt.type) {
          case 'response.audio_transcript.delta':
            if (evt.delta) {
              logTranscript(`[assistant Δ] ${evt.delta}`);
              assistantTokens += estimateTokensFromText(evt.delta);
              updateCostUI();
              // allow assistant utterances to control the light too
              maybeHandleLightIntent(evt.delta);
              maybeHandleNormalModeIntent(evt.delta);
            }
            break;
          case 'response.audio_transcript.done':
            if (evt.transcript) {
              logTranscript(`[assistant ✓] ${evt.transcript}`);
              maybeHandleLightIntent(evt.transcript);
              maybeHandleNormalModeIntent(evt.transcript);
            }
            break;
          case 'input_audio_buffer.speech_started':
            logTranscript(`[you ▶] speaking...`);
            break;
          case 'input_audio_buffer.speech_stopped':
            logTranscript(`[you ■] stopped`);
            break;
          case 'error':
            logTranscript(`[error] ${evt.error?.message || JSON.stringify(evt)}`);
            break;
          default:
            break;
        }
      } catch {}
    });

    // D: Get mic; enable echo cancellation to reduce feedback
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1
      }
    });
    micTrack = localStream.getAudioTracks()[0];
    pc.addTrack(micTrack, localStream);

    // E: Create SDP offer
    const offer = await pc.createOffer({
      offerToReceiveAudio: true
    });
    await pc.setLocalDescription(offer);

    // F: Send SDP offer to OpenAI; receive SDP answer
    const MODEL = (session?.model) || 'gpt-4o-realtime-preview';
    const resp = await fetch(`https://api.openai.com/v1/realtime?model=${encodeURIComponent(MODEL)}`, {
      method: 'POST',
      body: offer.sdp,
      headers: {
        'Authorization': `Bearer ${EPHEMERAL_KEY}`,
        'Content-Type': 'application/sdp',
        'OpenAI-Beta': 'realtime=v1'
      }
    });

    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(text);
    }
    const answerSdp = await resp.text();
    await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });

    // G: Mic behavior (PTT removed): keep mic enabled
    if (!usingAutoVAD) {
      // Without server VAD, keep mic enabled so you can speak freely
      micTrack.enabled = true;
    } else {
      // With server VAD, the server detects turns and replies automatically.
      micTrack.enabled = true;
    }

    // Ensure End is clickable immediately even if audio playback is blocked by autoplay policies
    if ($end) $end.disabled = false;
    $assistantAudio && $assistantAudio.play && $assistantAudio.play().catch(()=>{});

    connected = true;
    if ($start) $start.disabled = true;
    if ($end)   $end.disabled   = false;
    logTranscript('Session started. Speak when ready.');
    // Reset counters at start of session
    userTokens = 0;
    assistantTokens = 0;
    updateCostUI();
  } catch (err) {
    console.error(err);
    logTranscript(`Startup failed: ${err.message}`);
    cleanup();
  }
}

function cleanup() {
  if (dc) { try { dc.close(); } catch {} dc = null; }
  if (pc) { try { pc.close(); } catch {} pc = null; }
  if (localStream) {
    for (const t of localStream.getTracks()) t.stop();
  }
  localStream = null;
  remoteStream = null;
  micTrack = null;
  connected = false;

  if ($start) $start.disabled = false;
  if ($end)   $end.disabled = true;
  // Keep counters as-is at end so user can still see totals
}

// Optional: local speech recognition to handle user voice intents directly
try {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR) {
    const rec = new SR();
    rec.lang = 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let finalText = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        const txt = res[0]?.transcript || '';
        if (res.isFinal) finalText += txt;
      }
      if (finalText) {
        logTranscript(`[you •] ${finalText.trim()}`);
        // Update user token estimate heuristically
        userTokens += estimateTokensFromText(finalText);
        updateCostUI();
        maybeHandleLightIntent(finalText);
        maybeHandleNormalModeIntent(finalText);
      }
    };
    rec.onerror = () => {};

    // start/stop recognition with the session lifecycle
    const _start = startVoiceSession;
    startVoiceSession = async function() {
      await _start.apply(this, arguments);
      try { rec.start(); } catch {}
    };
    const _end = endSession;
    endSession = function() {
      try { rec.stop(); } catch {}
      _end.apply(this, arguments);
    };
  }
} catch {}

async function endSession() {
  try { dc?.send(JSON.stringify({ type: 'response.cancel' })); } catch {}
  cleanup();
  logTranscript('Session ended.');
}

if ($start) $start.addEventListener('click', startVoiceSession);
if ($end) $end.addEventListener('click', endSession);
if ($autoVad) $autoVad.addEventListener('change', () => {
  if (connected) {
    usingAutoVAD = $autoVad ? $autoVad.checked : usingAutoVAD;
    // Update server VAD mode live (optional)
    dc?.send(JSON.stringify({
      type: 'session.update',
      session: { turn_detection: usingAutoVAD ? { type: 'server_vad' } : { type: 'none' } }
    }));
  }
});
