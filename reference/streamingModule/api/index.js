import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import fetch from 'node-fetch';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 8080;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const REALTIME_MODEL = process.env.REALTIME_MODEL || 'gpt-4o-realtime-preview';

if (!OPENAI_API_KEY) {
  console.error('Missing OPENAI_API_KEY');
  process.exit(1);
}

/**
 * POST /api/ephemeral
 * Create a short-lived Realtime session (ephemeral token) for client-side WebRTC.
 * Returns: { client_secret: { value: string }, ... }
 */
app.post('/api/ephemeral', async (req, res) => {
  try {
    const body = {
      model: REALTIME_MODEL,
      modalities: ["audio", "text"],
      voice: req.body?.voice || "verse",
      turn_detection: { type: "server_vad" },
      input_audio_transcription: { model: "whisper-1", language: "en" },
      instructions: `Always respond in English only. You are a voice command assistant. Your sole purpose is to listen for and respond to specific voice commands.

IMPORTANT: You have smart light control capabilities. When users ask you to turn the light on or off, respond with exactly "The light is on" or "The light is off" as appropriate. Do not say you cannot control lights.

You also have Normal Mode, Grooming Mode, and Fountain Mode control capabilities. When users ask you to turn on Normal Mode, respond with exactly "Normal Mode is on". When users ask you to turn on Grooming Mode, respond with exactly "Grooming Mode is on". When users ask you to turn on Fountain Mode, respond with exactly "Fountain Mode is on". When users say "Faucet Off", respond with exactly "The faucet is off" (this turns off Normal Mode, Grooming Mode, and Fountain Mode). Do not say you cannot control these modes.

You also have temperature control capabilities. When users say "Temperature Hot", respond with exactly "The temperature is set to Hot". When users say "Temperature Warm", respond with exactly "The temperature is set to Warm". When users say "Temperature Cold", respond with exactly "The temperature is set to Cold". Do not say you cannot control temperature.

You also have medication session control capabilities. When users say "Start Medication", respond with exactly "Medication Session Started". When users say "Cancel Medication Session", respond with exactly "Medication Session Cancelled". Do not say you cannot control medication sessions.

IMPORTANT MEDICATION FLOW: When you respond "Medication Session Started", immediately follow with the medication flow:
1. After saying "Medication Session Started", immediately say: "Mom, it's time for your morning medications. I'm going to help you take each one safely, step by step. Are you ready?"
2. When the user confirms readiness, ask: "Before we start, do you have water nearby? Say yes or no."
3. If the user says no, say: "Let's get some water first. Would you like me to turn on the Fountain?" If the user says yes, turn on the Fountain Mode. In either case, continue with the next steps.
4. Then say: "First, let's find your yellow pill. It's called Galantamine, and it helps your memory.  Look for the small, oval yellow pill in your pill organizer.  Do you see the yellow pill, Mom?  When you have it in your hand, say 'I found the yellow one, Rebecca.'"
5. After confirmation from the user, say: "Perfect! Now take the yellow pill with some water. When you've swallowed it completely, say 'I took the yellow pill, Rebecca.'"
6. After confirmation from the user, say: "Excellent work, Mom. The yellow pill is done."
7. Next say: "Next is your Vitamin D. It's the small white pill that keeps your bones strong. Can you find the white pill?  When you have the white pill, say 'I have the white one, Rebecca.'"
8. After the user confirms they have the white pill, ask: "Would you like more water, or should I turn on the fountain again?" If the user says yes, turn on Fountain Mode, then continue.
9. Next say: "Take the white pill now, Mom. When it's swallowed, say 'The white pill is done, Rebecca.'"
10. When user confirms white taken, say: "Now it's time for your blue pill. Once you have it, please say, I have the blue one."
11. When user confirms blue pill, say: "After you've swallowed the blue pill, say, I'm done."
12. When user confirms blue taken, say: "Great Job taking all of your medication. I will remind you again in 12 hours. Medication Session Completed."

Follow this exact sequence. Only progress to the next step when the user gives the expected response.`
    };

    const r = await fetch('https://api.openai.com/v1/realtime/sessions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${OPENAI_API_KEY}`,
        'Content-Type': 'application/json',
        'OpenAI-Beta': 'realtime=v1'
      },
      body: JSON.stringify(body)
    });

    if (!r.ok) {
      const text = await r.text();
      return res.status(r.status).json({ error: text });
    }

    const json = await r.json();
    res.json(json);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: String(err?.message || err) });
  }
});

/**
 * POST /api/log_event
 * Body: { eventType: string, description: string }
 * Appends a line to logs/medSessionEvents.csv with ISO timestamp, event type, and description.
 */
app.post('/api/log_event', async (req, res) => {
  try {
    const eventType = String(req.body?.eventType || '').trim();
    const description = String(req.body?.description || '').trim();
    if (!eventType || !description) {
      return res.status(400).json({ error: 'eventType and description are required' });
    }

    const logDir = process.env.LOG_DIR || './logs';
    const absDir = path.resolve(process.cwd(), logDir);
    const csvPath = path.join(absDir, 'medSessionEvents.csv');

    // Ensure directory exists
    await fs.mkdir(absDir, { recursive: true });

    // Ensure header exists
    let needHeader = false;
    try {
      await fs.access(csvPath);
    } catch {
      needHeader = true;
    }

    const now = new Date().toISOString();
    const esc = (s) => '"' + String(s).replaceAll('"', '""') + '"';
    const line = `${esc(now)},${esc(eventType)},${esc(description)}\n`;

    if (needHeader) {
      const header = 'timestamp,event_type,description\n';
      await fs.writeFile(csvPath, header + line, 'utf8');
    } else {
      await fs.appendFile(csvPath, line, 'utf8');
    }

    return res.json({ ok: true });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: e?.message || String(e) });
  }
});

/**
 * POST /api/hardware
 * { command: "washing"|"grooming"|"fountain"|"off"|"hot"|"warm"|"cold" }
 * Bridges to ZeroMQ by invoking emit_audio_command.py.
 */
app.post('/api/hardware', async (req, res) => {
  try {
    const cmd = String(req.body?.command || '').trim().toLowerCase();
    const allowed = new Set(['washing','grooming','fountain','off','hot','warm','cold']);
    if (!allowed.has(cmd)) {
      return res.status(400).json({ error: 'invalid command' });
    }

    const scriptPath = new URL('./emit_audio_command.py', import.meta.url).pathname;
    const child = spawn('python3', [scriptPath, cmd], {
      stdio: ['ignore','pipe','pipe'],
      env: {
        ...process.env,
        // In Docker on Linux, this alias reaches the host network
        ZMQ_FORWARDER_HOST: process.env.ZMQ_FORWARDER_HOST || 'host.docker.internal',
        ZMQ_FORWARDER_PORT: process.env.ZMQ_FORWARDER_PORT || '5555',
      }
    });

    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('close', (code) => {
      if (code === 0) {
        res.json({ ok: true, command: cmd, out });
      } else {
        res.status(500).json({ error: `bridge exited ${code}`, out, err });
      }
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e?.message || String(e) });
  }
});

app.get('/api/health', (_req, res) => res.json({ ok: true }));

app.listen(PORT, () => console.log(`api listening on :${PORT}`));
