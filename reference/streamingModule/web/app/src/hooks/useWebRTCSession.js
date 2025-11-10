import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

function estimateTokensFromText(s) {
  if (!s) return 0
  const chars = s.trim().length
  if (chars <= 0) return 0
  return Math.max(1, Math.ceil(chars / 4))
}

function useUrlParams() {
  return useMemo(() => new URLSearchParams(window.location.search), [])
}

export default function useWebRTCSession(audioRef) {
  const params = useUrlParams()
  const API_BASE = useMemo(() => {
    // 1) Explicit full base via query param, e.g. ?api_base=https://api-xyz.awsapprunner.com/api
    const qp = params.get('api_base')
    if (qp && typeof qp === 'string') {
      return qp.replace(/\/+$/, '')
    }

    // 2) Build-time override via Vite env, e.g. VITE_API_BASE=https://api-xyz.awsapprunner.com/api
    try {
      const viteBase = (import.meta && import.meta.env && import.meta.env.VITE_API_BASE) ? String(import.meta.env.VITE_API_BASE) : ''
      if (viteBase) return viteBase.replace(/\/+$/, '')
    } catch {}

    // 3) Local dev fallback (previous behavior): http://localhost:<port>/api
    const port = params.get('api') || '8080'
    return `http://localhost:${port}/api`
  }, [params])

  const priceInPerK = useMemo(() => parseFloat(params.get('price_in') || '0'), [params])
  const priceOutPerK = useMemo(() => parseFloat(params.get('price_out') || '0'), [params])

  const pcRef = useRef(null)
  const dcRef = useRef(null)
  const localStreamRef = useRef(null)
  const remoteStreamRef = useRef(null)
  const micTrackRef = useRef(null)
  const stabilizingRef = useRef(false)
  const lastUserSpeechStopAtRef = useRef(0)
  const lastUserSpeechStartAtRef = useRef(0)
  // Hydration pass logging guard per session
  const hydrationLoggedRef = useRef(false)
  // Inactivity timeout management
  const inactivityTimerRef = useRef(null)
  const lastActivityTimestampRef = useRef(0)

  const STABILIZATION_MS = useMemo(() => {
    try {
      const raw = import.meta?.env?.VITE_STABILIZATION_MS
      const n = Number(raw)
      return Number.isFinite(n) && n >= 0 ? n : 3000
    } catch {
      return 3000
    }
  }, [])

  const INACTIVITY_TIMEOUT_MS = useMemo(() => {
    try {
      const raw = import.meta?.env?.VITE_INACTIVITY_TIMEOUT_MS
      const n = Number(raw)
      return Number.isFinite(n) && n > 0 ? n : 30000 // Default 30 seconds
    } catch {
      return 30000
    }
  }, [])

  const FULL_INSTRUCTIONS = useMemo(() => (
    `Always respond in English only. You are a voice command assistant. Your sole purpose is to listen for and respond to specific voice commands.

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
7. Next say: "Next is your Vitamin D. It's the small white pill that keeps your bones strong. Can you find the white pill? When you have the white pill, say 'I have the white one, Rebecca.'"
8. Then ask: "Would you like more water, or should I turn on the fountain again?" If the user says yes, turn on the Fountain Mode. Continue to the next step either way.
9. Then say: "Take the white pill now, Mom. When it's swallowed, say 'The white pill is done, Rebecca.'"
10. Next say: "Last one, Mom. Find your blue pill. It is your vitamin B and it helps your memory and keeps your heart healthy. When you have it, say 'I found the blue pill, Rebecca'."
11. Then ask: "Do you need more water? I can turn on the fountain if you like." If the user says yes, turn on the Fountain Mode. Continue to the next step either way.
12. Then say: "Take the blue pill now. When you've swallowed it, say 'All finished, Rebecca'."
13. Medication Session Closing node: "You did a wonderful job, Mom. All three pills are taken: yellow for memory, white for bones, and blue for brain and heart health. You're all set until tonight."
14. Post-Medication Wellness Check node: "How do you feel now that you've taken your pills? On a scale of 1 to 5 — where 1 means feeling fine and 5 means feeling unwell — what number feels right?" This concludes the medication session.

Follow this exact sequence. Only progress to the next step when the user gives the expected response.`
  ), [])

  const canProcessAssistantIntents = useCallback(() => {
    if (stabilizingRef.current) return false
    const stopAt = lastUserSpeechStopAtRef.current
    const startAt = lastUserSpeechStartAtRef.current
    if (!stopAt || !startAt) return false
    const dur = stopAt - startAt
    if (dur < 700) return false
    const elapsedMs = Date.now() - stopAt
    // Only allow agent-driven intent parsing within a short window after sufficient user speech
    return elapsedMs >= 0 && elapsedMs <= 2000
  }, [])

  const [connected, setConnected] = useState(false)
  const connectedRef = useRef(false)
  // Default Auto VAD to OFF on load; allow override via VITE_AUTOVAD_DEFAULT=true
  const autoVadDefault = (() => { try { return String(import.meta?.env?.VITE_AUTOVAD_DEFAULT) === 'true' } catch { return false } })()
  const [usingAutoVAD, setUsingAutoVAD] = useState(autoVadDefault)
  const [transcript, setTranscript] = useState('')
  const [userTokens, setUserTokens] = useState(0)
  const [assistantTokens, setAssistantTokens] = useState(0)

  const totalTokens = userTokens + assistantTokens
  const cost = (userTokens * (priceInPerK / 1000)) + (assistantTokens * (priceOutPerK / 1000))

  const appendTranscript = useCallback((line) => {
    setTranscript(t => (t ? t + '\n' : '') + line)
  }, [])

  // Reset inactivity timer - called whenever there's audio activity
  const resetInactivityTimer = useCallback(() => {
    lastActivityTimestampRef.current = Date.now()
    
    // Clear existing timer
    if (inactivityTimerRef.current) {
      clearTimeout(inactivityTimerRef.current)
      inactivityTimerRef.current = null
    }
    
    // Only set new timer if connected
    if (connectedRef.current) {
      inactivityTimerRef.current = setTimeout(() => {
        console.log('⏱️ Inactivity timeout reached (30s). Ending session and re-enabling wake word.')
        setTranscript(t => (t ? t + '\n' : '') + '[system] Session ended due to inactivity')
        // End session by canceling response and cleaning up
        try { dcRef.current?.send(JSON.stringify({ type: 'response.cancel' })) } catch {}
        // Clear the timer reference
        if (inactivityTimerRef.current) {
          clearTimeout(inactivityTimerRef.current)
          inactivityTimerRef.current = null
        }
        // Close streaming session (DataChannel and PeerConnection)
        try { dcRef.current?.close() } catch {}
        try { pcRef.current?.close() } catch {}
        dcRef.current = null
        pcRef.current = null
        if (localStreamRef.current) {
          for (const t of localStreamRef.current.getTracks()) t.stop()
        }
        localStreamRef.current = null
        remoteStreamRef.current = null
        micTrackRef.current = null
        connectedRef.current = false
        setConnected(false)
        
        // Re-enable wake word detection on the existing WebSocket (don't close it)
        try {
          const ws = wakeWordWSRef.current
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'start_detection' }))
            console.log('🔄 Wake word detection restarted after inactivity timeout')
          }
        } catch {}
      }, INACTIVITY_TIMEOUT_MS)
    }
  }, [connected, INACTIVITY_TIMEOUT_MS])

  // Smart light intent handling
  const lightOnRef = useRef(false)
  const [lightOn, setLightOn] = useState(false)
  const setLight = useCallback((on) => {
    lightOnRef.current = !!on
    setLightOn(!!on)
  }, [])
  const maybeHandleLightIntent = useCallback((text) => {
    if (!text) return false
    const t = text.toLowerCase()
    console.log('Checking Light intent for complete text:', text)
    // Listen for agent responses: "The light is on/off"
    if (/the\s+light\s+is\s+on/.test(t) || /light\s+is\s+on/.test(t)) { 
      console.log('✅ Light ON detected')
      setLight(true); 
      return true 
    }
    if (/the\s+light\s+is\s+off/.test(t) || /light\s+is\s+off/.test(t)) { 
      console.log('✅ Light OFF detected')
      setLight(false); 
      return true 
    }
    return false
  }, [setLight])

  // Mode control - only one can be active at a time (mutually exclusive)
  const [mode, setMode] = useState(null) // 'normal', 'grooming', 'fountain', or null

  // Temperature control - only one can be active at a time
  const [temperature, setTemperature] = useState(null) // 'hot', 'warm', 'cold', or null

  // Medication Session - toggle state like Smart Light
  const [medicationSessionActive, setMedicationSessionActive] = useState(false)

  // Wake word functionality - controlled by env flag to avoid regressions
  const wakeWordAutoEnable = (() => { try { return String(import.meta?.env?.VITE_WAKEWORD_AUTO_ENABLE) === 'true' } catch { return false } })()
  const [wakeWordEnabled, setWakeWordEnabled] = useState(wakeWordAutoEnable)
  const [wakeWordConnected, setWakeWordConnected] = useState(false)
  const wakeWordWSRef = useRef(null)
  
  // Medication Flow State Management
  const [medicationStep, setMedicationStep] = useState(0) // 0 = not started, 1-9 = active steps
  const [medicationRetries, setMedicationRetries] = useState(0)
  
  // Define the medication adherence script flow (with water and fountain checks)
  const MEDICATION_STEPS = [
    { id: 1, prompt: "Mom, it's time for your morning medications. I'm going to help you take each one safely, step by step. Are you ready?",
      keywords: ["yes", "ready", "okay", "sure", "begin", "start"],
      errorPrompt: "Please say yes when you're ready to begin." },
    { id: 2, prompt: "Before we start, do you have water nearby? Say yes or no.",
      yesKeywords: ["yes", "yeah", "yep", "i do", "i have water", "got water"],
      noKeywords: ["no", "nope", "do not", "don't", "no water", "i don't", "i don't have water"],
      onYesNext: 4, onNoNext: 3,
      errorPrompt: "Please say yes or no so we can proceed." },
    { id: 3, prompt: "Let's get some water first. Would you like me to turn on the Fountain?",
      yesKeywords: ["yes", "yeah", "yep", "please", "turn it on", "turn on", "fountain"],
      noKeywords: ["no", "nope", "don't", "do not"],
      onYesNext: 4, onNoNext: 4, onYesAction: "turn_on_fountain",
      errorPrompt: "Please say yes or no." },
    { id: 4, prompt: "First, let's find your yellow pill. It's called Galantamine, and it helps your memory. Look for the small, oval yellow pill in your pill organizer.  Do you see the yellow pill, Mom?  When you have it in your hand, say 'I found the yellow one, Rebecca.'",
      keywords: ["i found the yellow one", "found the yellow one", "found yellow", "yellow one", "i have the yellow", "i have it", "got it", "i found the yellow one rebecca"],
      errorPrompt: "Say 'I found the yellow one, Rebecca' when you have it in your hand." },
    { id: 5, prompt: "Perfect! Now take the yellow pill with some water. When you've swallowed it completely, say 'I took the yellow pill, Rebecca.'",
      keywords: ["i took the yellow pill", "took the yellow", "yellow taken", "i'm done", "done", "swallowed", "i took the yellow pill rebecca"],
      errorPrompt: "When you've swallowed the yellow pill, say 'I took the yellow pill, Rebecca.'" },
    { id: 6, prompt: "Next is your Vitamin D. It's the small white pill that keeps your bones strong. Can you find the white pill? When you have the white pill, say 'I have the white one, Rebecca.'",
      keywords: ["i have the white one", "have the white one", "white one", "i have the white one rebecca", "i have it", "got it"],
      errorPrompt: "When you have the white pill, say 'I have the white one, Rebecca.'" },
    { id: 7, prompt: "Would you like more water, or should I turn on the fountain again?",
      yesKeywords: ["yes", "yeah", "yep", "please", "turn it on", "turn on", "fountain", "more water"],
      noKeywords: ["no", "nope", "don't", "do not", "i'm good", "i am good", "no water"],
      onYesAction: "turn_on_fountain",
      errorPrompt: "Please say yes or no." },
    { id: 8, prompt: "Take the white pill now, Mom. When it's swallowed, say 'The white pill is done, Rebecca.'",
      keywords: ["the white pill is done", "white pill is done", "i took the white pill", "i'm done", "done", "the white pill is done rebecca"],
      errorPrompt: "When you've swallowed the white pill, say 'The white pill is done, Rebecca.'" },
    { id: 9, prompt: "Last one, Mom.  Find your blue pill.  It is your vitamin B and it helps your memory and keeps your heart healthy.\nWhen you have it, say 'I found the blue pill, Rebecca'.",
      keywords: ["i found the blue pill", "found the blue pill", "blue pill", "i found the blue pill rebecca", "i have it", "got it"],
      errorPrompt: "When you have the blue pill, say 'I found the blue pill, Rebecca'." },
    { id: 10, prompt: "Do you need more water?  I can turn on the fountain if you like.",
      yesKeywords: ["yes", "yeah", "yep", "please", "turn it on", "turn on", "fountain", "more water"],
      noKeywords: ["no", "nope", "don't", "do not", "i'm good", "i am good", "no water"],
      onYesAction: "turn_on_fountain",
      errorPrompt: "Please say yes or no." },
    { id: 11, prompt: "Take the blue pill now. When you've swallowed it, say 'All finished, Rebecca'.",
      keywords: ["all finished", "all finished rebecca", "i'm done", "done", "finished", "i took the blue pill", "swallowed"],
      errorPrompt: "When you've swallowed the blue pill, say 'All finished, Rebecca'." },
    { id: 12, prompt: "You did a wonderful job, Mom. All three pills are taken: yellow for memory, white for bones, and blue for brain and heart health. You're all set until tonight.",
      keywords: [], isAnnouncement: true, maxRetries: 0 },
    { id: 13, prompt: "How do you feel now that you've taken your pills? On a scale of 1 to 5 — where 1 means feeling fine and 5 means feeling unwell — what number feels right?",
      keywords: ["1", "2", "3", "4", "5"],
      errorPrompt: "Please say a number from 1 to 5 so I can make a note.",
      endsSession: true }
  ]
  const maybeHandleModeIntent = useCallback((text) => {
    if (!text) return false
    const t = text.toLowerCase()
    console.log('Checking Mode intent for complete text:', text)
    // Listen for agent responses: "Normal/Grooming/Fountain Mode is on" and "The faucet is off"
    if (/normal\s+mode\s+is\s+on/.test(t)) { 
      console.log('✅ Normal Mode ON detected')
      setMode('normal'); 
      try { fetch(`${API_BASE}/hardware`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'washing' }) }) } catch {}
      return true 
    }
    if (/grooming\s+mode\s+is\s+on/.test(t)) { 
      console.log('✅ Grooming Mode ON detected')
      setMode('grooming'); 
      try { fetch(`${API_BASE}/hardware`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'grooming' }) }) } catch {}
      return true 
    }
    if (/fountain\s+mode\s+is\s+on/.test(t)) { 
      console.log('✅ Fountain Mode ON detected')
      setMode('fountain'); 
      try { fetch(`${API_BASE}/hardware`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'fountain' }) }) } catch {}
      return true 
    }
    if (/the\s+faucet\s+is\s+off/.test(t) || /faucet\s+is\s+off/.test(t)) { 
      console.log('✅ All Modes OFF detected (Faucet Off)')
      setMode(null); 
      try { fetch(`${API_BASE}/hardware`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'off' }) }) } catch {}
      return true 
    }
    return false
  }, [setMode])

  const maybeHandleTemperatureIntent = useCallback((text) => {
    if (!text) return false
    const t = text.toLowerCase()
    console.log('Checking Temperature intent for complete text:', text)
    // Listen for agent responses: "The temperature is set to Hot/Warm/Cold"
    if (/the\s+temperature\s+is\s+set\s+to\s+hot/.test(t) || /temperature\s+is\s+set\s+to\s+hot/.test(t)) { 
      console.log('✅ Temperature HOT detected')
      setTemperature('hot'); 
      try { fetch(`${API_BASE}/hardware`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'hot' }) }) } catch {}
      return true 
    }
    if (/the\s+temperature\s+is\s+set\s+to\s+warm/.test(t) || /temperature\s+is\s+set\s+to\s+warm/.test(t)) { 
      console.log('✅ Temperature WARM detected')
      setTemperature('warm'); 
      try { fetch(`${API_BASE}/hardware`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'warm' }) }) } catch {}
      return true 
    }
    if (/the\s+temperature\s+is\s+set\s+to\s+cold/.test(t) || /temperature\s+is\s+set\s+to\s+cold/.test(t)) { 
      console.log('✅ Temperature COLD detected')
      setTemperature('cold'); 
      try { fetch(`${API_BASE}/hardware`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'cold' }) }) } catch {}
      return true 
    }
    return false
  }, [setTemperature])

  const maybeHandleMedicationSessionIntent = useCallback((text) => {
    if (!text) return false
    const t = text.toLowerCase()
    console.log('Checking Medication Session intent for complete text:', text)
    
    // Listen for agent responses: "Medication Session Started" and "Medication Session Cancelled"
    if (/medication\s+session\s+started/.test(t)) { 
      console.log('✅ Medication Session STARTED detected')
      setMedicationSessionActive(true)
      setMedicationStep(1) // Start the flow at step 1
      setMedicationRetries(0)
      hydrationLoggedRef.current = false // reset hydration logging guard
      // Log event to server CSV
      try {
        fetch(`${API_BASE}/log_event`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            eventType: 'medication_session_started',
            description: 'Medication Session initiated by the patient'
          })
        })
      } catch {}
      return true 
    }
    if (/medication\s+session\s+cancelled/.test(t)) { 
      console.log('✅ Medication Session CANCELLED detected')
      setMedicationSessionActive(false)
      setMedicationStep(0) // Reset flow
      setMedicationRetries(0)
      hydrationLoggedRef.current = false
      return true 
    }
    
    // Handle medication completion - simple pattern like other components
    if (/medication\s+session\s+completed/.test(t)) { 
      console.log('✅ Medication Session COMPLETED detected')
      setMedicationSessionActive(false)
      setMedicationStep(0)
      setMedicationRetries(0)
      return true 
    }
    
    return false
  }, [medicationSessionActive, setMedicationSessionActive, setMedicationStep, setMedicationRetries])

  // Handle medication step progression based on user responses
  const maybeHandleMedicationStepIntent = useCallback((text, isUserInput = false) => {
    if (!text || !medicationSessionActive || medicationStep === 0) return false
    
    // Only process user inputs for step progression
    if (!isUserInput) return false
    
    const t = text.toLowerCase()
    
    const currentStep = MEDICATION_STEPS[medicationStep - 1] // Array is 0-indexed
    
    if (!currentStep || currentStep.isAnnouncement) return false
    
    console.log(`Checking Medication Step ${medicationStep} intent for user text:`, text)
    
    // Branching yes/no support
    if (currentStep.yesKeywords || currentStep.noKeywords) {
      const saidYes = (currentStep.yesKeywords || []).some(k => t.includes(k.toLowerCase()))
      const saidNo = !saidYes && (currentStep.noKeywords || []).some(k => t.includes(k.toLowerCase()))
      if (saidYes || saidNo) {
        let nextStep = medicationStep + 1
        if (saidYes && typeof currentStep.onYesNext === 'number') nextStep = currentStep.onYesNext
        if (saidNo && typeof currentStep.onNoNext === 'number') nextStep = currentStep.onNoNext
        try {
          if (saidYes && currentStep.onYesAction === 'turn_on_fountain') {
            // Update UI state immediately and send hardware command
            setMode('fountain')
            fetch(`${API_BASE}/hardware`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'fountain' }) })
          }
          if (saidNo && currentStep.onNoAction === 'turn_on_fountain') {
            fetch(`${API_BASE}/hardware`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'fountain' }) })
          }
          // Log hydration pass: YES on step 2 (has water) or YES on step 3 (turn on fountain)
          if (saidYes && (currentStep.id === 2 || currentStep.id === 3)) {
            try {
              fetch(`${API_BASE}/log_event`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  eventType: 'pre_med_hydration_passed',
                  description: 'Pre-Medication Hydration Check Passed'
                })
              })
            } catch {}
          }
        } catch {}
        if (nextStep <= MEDICATION_STEPS.length) {
          setMedicationStep(nextStep)
          setMedicationRetries(0)
        }
        return true
      }
    }

    // Check if user response matches any expected keywords (non-branching)
    if (currentStep.keywords && currentStep.keywords.length > 0) {
      const matchesKeyword = currentStep.keywords.some(keyword => t.includes(keyword.toLowerCase()))
      if (matchesKeyword) {
        console.log(`✅ Medication Step ${medicationStep} confirmed by user, advancing to next step`)
        // If this step is marked to end the session, deactivate and reset
        if (currentStep.endsSession) {
          setMedicationSessionActive(false)
          setMedicationStep(0)
          setMedicationRetries(0)
          return true
        }
        const nextStep = medicationStep + 1
        if (nextStep <= MEDICATION_STEPS.length) {
          setMedicationStep(nextStep)
          setMedicationRetries(0)
        }
        return true
      }
    }
    
    return false
  }, [medicationSessionActive, medicationStep, MEDICATION_STEPS, setMedicationStep, setMedicationRetries, setMedicationSessionActive])

  // Wake word WebSocket integration with auto-reconnect and detection retry
  useEffect(() => {
    // Always set disconnected when disabled
    if (!wakeWordEnabled) {
      setWakeWordConnected(false)
      return
    }

    let canceled = false
    let reconnectTimer = null
    let detectionRetryTimer = null

    const connect = () => {
      if (canceled) return
      console.log('Wake word enabled, attempting to connect...')
      try {
        const ws = new WebSocket('ws://localhost:8003')
        wakeWordWSRef.current = ws

        const sendStartDetection = () => {
          try {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'start_detection' }))
              console.log('✅ Start detection command sent')
            }
          } catch {}
        }

        ws.onopen = () => {
          console.log('✅ Wake word service connected')
          setWakeWordConnected(true)
          sendStartDetection()
        }

        ws.onmessage = (event) => {
          try {
            const data = JSON.parse(event.data)
            console.log('Wake word message received:', data)
            if (data.type === 'wake_word_detected' && !connected) {
              console.log(`🎤 Wake word "${data.word}" detected with confidence ${data.confidence}`)
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'stop_detection' }))
              }
              if (start) start(usingAutoVAD)
              return
            }

            if (data.type === 'detection_error') {
              console.warn('Wake word detection error:', data?.message || data)
              // Retry starting detection after a short delay while enabled
              if (!canceled && wakeWordEnabled) {
                if (detectionRetryTimer) clearTimeout(detectionRetryTimer)
                detectionRetryTimer = setTimeout(() => {
                  sendStartDetection()
                }, 2000)
              }
            }
          } catch (e) {
            console.error('Wake word message parse error:', e)
          }
        }

        ws.onclose = (event) => {
          console.log('❌ Wake word service disconnected:', event.code, event.reason)
          setWakeWordConnected(false)
          // Auto-reconnect while enabled
          if (!canceled && wakeWordEnabled) {
            reconnectTimer = setTimeout(connect, 1000)
          }
        }

        ws.onerror = (error) => {
          console.error('❌ Wake word service error:', error)
          setWakeWordConnected(false)
          try { ws.close() } catch {}
        }
      } catch (error) {
        console.error('❌ Wake word WebSocket creation failed:', error)
        setWakeWordConnected(false)
        reconnectTimer = setTimeout(connect, 1000)
      }
    }

    connect()

    return () => {
      canceled = true
      if (reconnectTimer) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      if (detectionRetryTimer) {
        clearTimeout(detectionRetryTimer)
        detectionRetryTimer = null
      }
      const ws = wakeWordWSRef.current
      if (ws) {
        try {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'stop_detection' }))
            console.log('🛑 Stop detection command sent')
          }
          ws.close()
        } catch (e) {
          console.error('Error during cleanup:', e)
        }
      }
    }
  }, [wakeWordEnabled])

  const createEphemeralSession = useCallback(async () => {
    const r = await fetch(`${API_BASE}/ephemeral`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ voice: 'coral' })
    })
    if (!r.ok) throw new Error(await r.text())
    return r.json()
  }, [API_BASE])

  // Helper function to restart wake word detection after voice session ends
  const restartWakeWordDetection = useCallback(() => {
    if (wakeWordEnabled && wakeWordWSRef.current && wakeWordWSRef.current.readyState === WebSocket.OPEN) {
      console.log('🔄 Restarting wake word detection after voice session')
      wakeWordWSRef.current.send(JSON.stringify({ type: 'start_detection' }))
    }
  }, [wakeWordEnabled])

  const cleanup = useCallback(() => {
    // Clear inactivity timer
    if (inactivityTimerRef.current) {
      clearTimeout(inactivityTimerRef.current)
      inactivityTimerRef.current = null
    }
    
    // Ensure wake word WS is reset so auto-reconnect re-arms detection
    try {
      const ws = wakeWordWSRef.current
      if (ws) {
        if (ws.readyState === WebSocket.OPEN) {
          try { ws.send(JSON.stringify({ type: 'stop_detection' })) } catch {}
        }
        try { ws.close() } catch {}
      }
    } catch {}
    try { dcRef.current?.close() } catch {}
    try { pcRef.current?.close() } catch {}
    dcRef.current = null
    pcRef.current = null
    if (localStreamRef.current) {
      for (const t of localStreamRef.current.getTracks()) t.stop()
    }
    localStreamRef.current = null
    remoteStreamRef.current = null
    micTrackRef.current = null
    connectedRef.current = false
    setConnected(false)
    
    // Auto-reconnect logic in the wake word effect will re-arm detection
  }, [restartWakeWordDetection])

  // Hydration pass logger based purely on flow progression (no speech dependency):
  // When we enter step 4 (yellow pill), the pre-med hydration check has passed.
  useEffect(() => {
    if (medicationSessionActive && medicationStep === 4 && !hydrationLoggedRef.current) {
      hydrationLoggedRef.current = true
      try {
        fetch(`${API_BASE}/log_event`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            eventType: 'pre_med_hydration_passed',
            description: 'Pre-Medication Hydration Check Passed'
          })
        })
      } catch {}
    }
  }, [medicationSessionActive, medicationStep, API_BASE])

  const start = useCallback(async (autoVad) => {
    try {
      setUsingAutoVAD(!!autoVad)

      // 1) Ephemeral session
      const session = await createEphemeralSession()
      const EPHEMERAL_KEY = session?.client_secret?.value
      if (!EPHEMERAL_KEY) throw new Error('No ephemeral token in response')

      // 2) WebRTC
      const pc = new RTCPeerConnection({ iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }] })
      pcRef.current = pc
      const remoteStream = new MediaStream()
      remoteStreamRef.current = remoteStream
      if (audioRef?.current) audioRef.current.srcObject = remoteStream

      pc.addEventListener('track', (e) => {
        remoteStream.addTrack(e.track)
      })

      const dc = pc.createDataChannel('oai-events')
      dcRef.current = dc
      dc.addEventListener('open', () => {
        stabilizingRef.current = true
        
        // 1) Start with minimal instructions and VAD disabled to avoid early chatter
        const initialUpdate = {
          type: 'session.update',
          session: {
            modalities: ['audio', 'text'],
            turn_detection: { type: 'semantic_vad' },
            instructions: `Say only "I'm ready". Then remain silent and wait for the user. Do not speak anything else until further instructions.`
          }
        }
        try { dc.send(JSON.stringify(initialUpdate)) } catch {}

        // 2) Say "I'm ready" once
        try { dc.send(JSON.stringify({ type: 'response.create', response: { instructions: 'Say only "I\'m ready"' } })) } catch {}

        // 3) After a stabilization window, enable server VAD and load full instructions
        setTimeout(() => {
          try {
            const update = {
              type: 'session.update',
              session: {
                turn_detection: usingAutoVAD ? { type: 'server_vad' } : { type: 'semantic_vad' },
                instructions: FULL_INSTRUCTIONS
              }
            }
            dc.send(JSON.stringify(update))
            try { dc.send(JSON.stringify({ type: 'input_audio_buffer.clear' })) } catch {}
          } catch {}
          stabilizingRef.current = false
        }, STABILIZATION_MS)
      })

      dc.addEventListener('message', (m) => {
        try {
          const evt = JSON.parse(m.data)
          switch (evt.type) {
            case 'response.audio_transcript.delta':
              if (evt.delta) {
                appendTranscript(`[assistant Δ] ${evt.delta}`)
                setAssistantTokens(v => v + estimateTokensFromText(evt.delta))
                resetInactivityTimer() // Reset timeout on assistant speech
                // Don't process individual delta fragments for voice commands
                // maybeHandleLightIntent(evt.delta)
                // maybeHandleNormalModeIntent(evt.delta)
              }
              break
            case 'response.audio_transcript.done':
              if (evt.transcript) {
                appendTranscript(`[assistant ✓] ${evt.transcript}`)
                resetInactivityTimer() // Reset timeout when assistant finishes speaking
                const t = String(evt.transcript || '')
                // Special-case: ensure Medication Session Started is always handled (to trigger logging/UI start)
                if (/medication\s+session\s+started/i.test(t)) {
                  try { maybeHandleMedicationSessionIntent(t) } catch {}
                }
                const fountainConfirm = /fountain\s+mode\s+is\s+on/i.test(t)
                // Simple hydration pass logger (assistant-side):
                // If Fountain Mode is ON, or we advanced to the yellow pill prompt line, log once per session
                if (medicationSessionActive && !hydrationLoggedRef.current) {
                  const movedToYellow = /first,\s*let's\s*find\s*your\s*yellow\s*pill/i.test(t)
                  if (fountainConfirm || movedToYellow) {
                    hydrationLoggedRef.current = true
                    try {
                      fetch(`${API_BASE}/log_event`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          eventType: 'pre_med_hydration_passed',
                          description: 'Pre-Medication Hydration Check Passed'
                        })
                      })
                    } catch {}
                  }
                }
                const allow = canProcessAssistantIntents() || (medicationSessionActive && fountainConfirm)
                if (allow) {
                  maybeHandleLightIntent(t)
                  maybeHandleModeIntent(t)
                  maybeHandleTemperatureIntent(t)
                  maybeHandleMedicationSessionIntent(t)
                  maybeHandleMedicationStepIntent(t, false) // Agent response
                }
              }
              break
            case 'input_audio_buffer.speech_started':
              appendTranscript('[you ▶] speaking...')
              lastUserSpeechStartAtRef.current = Date.now()
              resetInactivityTimer() // Reset timeout on user speech
              break
            case 'input_audio_buffer.speech_stopped':
              appendTranscript('[you ■] stopped')
              lastUserSpeechStopAtRef.current = Date.now()
              resetInactivityTimer() // Reset timeout when user stops speaking
              break
            case 'error':
              appendTranscript(`[error] ${evt.error?.message || JSON.stringify(evt)}`)
              break
            default:
              break
          }
        } catch {}
      })

      // Mic
      const localStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
      })
      localStreamRef.current = localStream
      const micTrack = localStream.getAudioTracks()[0]
      micTrackRef.current = micTrack
      pc.addTrack(micTrack, localStream)

      // Offer
      const offer = await pc.createOffer({ offerToReceiveAudio: true })
      await pc.setLocalDescription(offer)

      // Answer from OpenAI
      const MODEL = (session?.model) || 'gpt-4o-realtime-preview'
      const resp = await fetch(`https://api.openai.com/v1/realtime?model=${encodeURIComponent(MODEL)}`, {
        method: 'POST',
        body: offer.sdp,
        headers: {
          'Authorization': `Bearer ${EPHEMERAL_KEY}`,
          'Content-Type': 'application/sdp',
          'OpenAI-Beta': 'realtime=v1'
        }
      })
      if (!resp.ok) throw new Error(await resp.text())
      const answerSdp = await resp.text()
      await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp })

      // Mic behavior: always enabled
      micTrack.enabled = true

      // Try autoplay
      try { audioRef?.current?.play?.() } catch {}

      // Reset counters at session start
      setUserTokens(0)
      setAssistantTokens(0)
      appendTranscript('Session started. Speak when ready.')
      connectedRef.current = true
      setConnected(true)
      
      // Start inactivity timer
      resetInactivityTimer()

      // Local SpeechRecognition (optional via env flag) to update user token estimate
      try {
        const enableLocalSR = (() => { try { return String(import.meta?.env?.VITE_ENABLE_LOCAL_SR) === 'true' } catch { return false } })()
        if (enableLocalSR) {
          const SR = window.SpeechRecognition || window.webkitSpeechRecognition
          if (SR) {
            const rec = new SR()
            rec.lang = 'en-US'
            rec.continuous = true
            rec.interimResults = true
            rec.onresult = (e) => {
              let finalText = ''
              for (let i = e.resultIndex; i < e.results.length; i++) {
                const res = e.results[i]
                const txt = res[0]?.transcript || ''
                if (res.isFinal) finalText += txt
              }
              if (finalText) {
                const cleaned = finalText.trim()
                if (cleaned) {
                  recordUserActivity()
                  appendTranscript(`[you •] ${cleaned}`)
                  setUserTokens(v => v + estimateTokensFromText(cleaned))
                  maybeHandleLightIntent(cleaned)
                  maybeHandleModeIntent(cleaned)
                  maybeHandleTemperatureIntent(cleaned)
                  maybeHandleMedicationSessionIntent(cleaned)
                  maybeHandleMedicationStepIntent(cleaned, true) // User input
                }
              }
            }
            try { rec.start() } catch {}
            // Stop on cleanup
            const stopSR = () => { try { rec.stop() } catch {} }
            pc.addEventListener('connectionstatechange', () => {
              if (pc.connectionState === 'closed' || pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
                stopSR()
              }
            })
          }
        }
      } catch {}
    } catch (err) {
      console.error(err)
      appendTranscript(`Startup failed: ${err.message}`)
      cleanup()
    }
  }, [appendTranscript, audioRef, cleanup, createEphemeralSession, maybeHandleLightIntent])

  const end = useCallback(() => {
    try { dcRef.current?.send(JSON.stringify({ type: 'response.cancel' })) } catch {}
    cleanup()
    appendTranscript('Session ended.')
  }, [appendTranscript, cleanup])

  const updateVAD = useCallback((enabled) => {
    setUsingAutoVAD(!!enabled)
    if (connected) {
      try {
        dcRef.current?.send(JSON.stringify({
          type: 'session.update',
          session: { turn_detection: enabled ? { type: 'server_vad' } : { type: 'semantic_vad' } }
        }))
      } catch {}
    }
  }, [connected])

  // Cleanup on unmount
  useEffect(() => () => cleanup(), [cleanup])

  return {
    // state
    connected,
    usingAutoVAD,
    transcript,
    tokensUser: userTokens,
    tokensAssistant: assistantTokens,
    tokensTotal: totalTokens,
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
    // controls
    start,
    end,
    updateVAD,
    setWakeWordEnabled,
  }
}
