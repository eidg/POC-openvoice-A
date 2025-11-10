import React, { useRef } from 'react'
import { Container, Box, Typography, Button, Stack, Checkbox, FormControlLabel, Card, CardContent, Divider, Chip } from '@mui/material'
import useWebRTCSession from './hooks/useWebRTCSession.js'
import SplashCursor from './SplashCursor.jsx'

export default function App() {
  const audioRef = useRef(null)
  const enableSplash = (() => { try { return String(import.meta?.env?.VITE_ENABLE_SPLASH) === 'true' } catch { return false } })()
  const {
    connected,
    usingAutoVAD,
    transcript,
    tokensUser,
    tokensAssistant,
    tokensTotal,
    cost,
    lightOn,
    mode,
    temperature,
    medicationSessionActive,
    medicationStep,
    medicationRetries,
    MEDICATION_STEPS,
    wakeWordEnabled,
    wakeWordConnected,
    API_BASE,
    start,
    end,
    updateVAD,
    setWakeWordEnabled,
  } = useWebRTCSession(audioRef)

  return (
    <>
      {enableSplash && <SplashCursor />}
      <Container maxWidth="lg" sx={{ py: 4 }}>
        <Typography variant="h4" gutterBottom>Nasoni / Origin Voice Module</Typography>

        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} alignItems="center" sx={{ mb: 3 }}>
          <Button variant="contained" onClick={() => start(usingAutoVAD)} disabled={connected}>Start Voice Session</Button>
          <FormControlLabel control={<Checkbox checked={usingAutoVAD} onChange={e=>updateVAD(e.target.checked)} />} label="Automatic turn detection (server VAD)" />
          <Button variant="outlined" color="error" onClick={end} disabled={!connected}>End Session</Button>
          <Chip label={connected ? 'Connected' : 'Idle'} color={connected ? 'success' : 'default'} variant={connected ? 'filled' : 'outlined'} />
          <FormControlLabel control={<Checkbox checked={wakeWordEnabled} onChange={e=>setWakeWordEnabled(e.target.checked)} />} label="Wake word (faucet)" />
          <Chip label={wakeWordConnected ? 'Wake Word Ready' : 'Wake Word Off'} color={wakeWordConnected ? 'info' : 'default'} variant={wakeWordConnected ? 'filled' : 'outlined'} size="small" />
        </Stack>

        {/* Faucet Mode Components Row - 3 components in 1 row */}
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ mb: 3 }}>
          <Card sx={{ flex: 1 }}>
            <CardContent>
              <Typography variant="h6">Normal Mode (voice-controlled)</Typography>
              <Divider sx={{ my: 1 }} />
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                Say "turn on Normal Mode" to enable, "Faucet Off" to disable.
              </Typography>
              <Chip label={mode === 'normal' ? 'Normal Mode is ON' : 'Normal Mode is OFF'} color={mode === 'normal' ? 'success' : 'default'} variant={mode === 'normal' ? 'filled' : 'outlined'} />
            </CardContent>
          </Card>

          <Card sx={{ flex: 1 }}>
            <CardContent>
              <Typography variant="h6">Grooming Mode (voice-controlled)</Typography>
              <Divider sx={{ my: 1 }} />
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                Say "turn on Grooming Mode" to enable, "Faucet Off" to disable.
              </Typography>
              <Chip label={mode === 'grooming' ? 'Grooming Mode is ON' : 'Grooming Mode is OFF'} color={mode === 'grooming' ? 'info' : 'default'} variant={mode === 'grooming' ? 'filled' : 'outlined'} />
            </CardContent>
          </Card>

          <Card sx={{ flex: 1 }}>
            <CardContent>
              <Typography variant="h6">Fountain Mode (voice-controlled)</Typography>
              <Divider sx={{ my: 1 }} />
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                Say "turn on Fountain Mode" to enable, "Faucet Off" to disable.
              </Typography>
              <Chip label={mode === 'fountain' ? 'Fountain Mode is ON' : 'Fountain Mode is OFF'} color={mode === 'fountain' ? 'secondary' : 'default'} variant={mode === 'fountain' ? 'filled' : 'outlined'} />
            </CardContent>
          </Card>
        </Stack>

        {/* Temperature Components Row - 3 components in 1 row */}
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ mb: 3 }}>
          <Card sx={{ flex: 1 }}>
            <CardContent>
              <Typography variant="h6">Temperature Hot (voice-controlled)</Typography>
              <Divider sx={{ my: 1 }} />
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                Say "Temperature Hot" to set.
              </Typography>
              <Chip label="Hot" color={temperature === 'hot' ? 'error' : 'default'} variant={temperature === 'hot' ? 'filled' : 'outlined'} />
            </CardContent>
          </Card>

          <Card sx={{ flex: 1 }}>
            <CardContent>
              <Typography variant="h6">Temperature Warm (voice-controlled)</Typography>
              <Divider sx={{ my: 1 }} />
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                Say "Temperature Warm" to set.
              </Typography>
              <Chip label="Warm" color={temperature === 'warm' ? 'warning' : 'default'} variant={temperature === 'warm' ? 'filled' : 'outlined'} />
            </CardContent>
          </Card>

          <Card sx={{ flex: 1 }}>
            <CardContent>
              <Typography variant="h6">Temperature Cold (voice-controlled)</Typography>
              <Divider sx={{ my: 1 }} />
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                Say "Temperature Cold" to set.
              </Typography>
              <Chip label="Cold" color={temperature === 'cold' ? 'primary' : 'default'} variant={temperature === 'cold' ? 'filled' : 'outlined'} />
            </CardContent>
          </Card>
        </Stack>

        {/* Medication Session Component - Full Width */}
        <Box sx={{ mb: 3 }}>
          <Card>
            <CardContent>
              <Typography variant="h6">Medication Session (voice-controlled)</Typography>
              <Divider sx={{ my: 1 }} />
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                Say "Start Medication" to begin session, "Cancel Medication Session" to end.
              </Typography>
              
              <Chip 
                label={medicationSessionActive ? 'Medication Session ACTIVE' : 'Medication Session INACTIVE'} 
                color={medicationSessionActive ? 'success' : 'default'} 
                variant={medicationSessionActive ? 'filled' : 'outlined'} 
              />
            </CardContent>
          </Card>
        </Box>

        <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
          <Card sx={{ flex: 1 }}>
            <CardContent>
              <Typography variant="h6">Assistant Audio</Typography>
              <audio ref={audioRef} autoPlay playsInline />
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                If audio doesn't play on Safari/iOS, click Start first (browsers require a user gesture).
              </Typography>
            </CardContent>
          </Card>

          <Card sx={{ flex: 1 }}>
            <CardContent>
              <Typography variant="h6">Live Transcript</Typography>
              <Box sx={{ mt: 1, p: 1, bgcolor: 'background.paper', borderRadius: 1, border: 1, borderColor: 'divider', height: 240, overflow: 'auto', whiteSpace: 'pre-wrap', fontFamily: 'monospace', fontSize: 12 }}>
                {transcript}
              </Box>
            </CardContent>
          </Card>
        </Stack>

        {/* Token Usage Component - Hidden for now
        <Box sx={{ mt: 2 }}>
          <Card>
            <CardContent>
              <Typography variant="h6">Token Usage (estimate)</Typography>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={3} sx={{ mt: 1 }}>
                <Box>Input (you): <strong>{tokensUser}</strong> tokens</Box>
                <Box>Output (assistant): <strong>{tokensAssistant}</strong> tokens</Box>
                <Box>Total: <strong>{tokensTotal}</strong> tokens</Box>
                <Box>Estimated cost: <strong>${cost.toFixed(4)}</strong></Box>
              </Stack>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                Pricing can be passed via URL params price_in and price_out (USD per 1K tokens), e.g. ?price_in=2.50&price_out=10.00
              </Typography>
            </CardContent>
          </Card>
        </Box>
        */}

        <Box sx={{ mt: 2 }}>
          <Card>
            <CardContent>
              <Typography variant="h6">Smart Light (voice-controlled)</Typography>
              <Divider sx={{ my: 1 }} />
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                Say "turn the light on/off".
              </Typography>
              <Chip label={lightOn ? 'Light is ON' : 'Light is OFF'} color={lightOn ? 'warning' : 'default'} variant={lightOn ? 'filled' : 'outlined'} />
            </CardContent>
          </Card>
        </Box>

        <Box sx={{ mt: 3 }}>
          <Typography variant="body2" color="text.secondary">
            API base: {API_BASE}
          </Typography>
        </Box>
      </Container>
    </>
  )
}

