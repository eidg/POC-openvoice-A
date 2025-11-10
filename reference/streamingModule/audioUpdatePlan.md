# Audio Device Selection Upgrade Plan

## Executive Summary

**Problem**: The streamingModule's wake-word service hardcodes `MIC_DEVICE_NAME=USB PnP Sound Device` in `docker-compose.yml`, which fails on Raspberry Pis with different audio hardware. This prevents the streaming agent from working on devices with different microphones.

**Solution**: Adopt the prior system's flexible device selection strategy that prioritizes USB devices generically while falling back gracefully to system defaults.

---

## Current State Analysis

### Prior System (`faucet/voice/audio_io.py`)

**Library**: `sounddevice` (via `sd`)

**Device Selection Strategy** (`get_device_info()` function, lines 214-234):
1. Query all available audio devices
2. **Prefer USB microphones**: Search for any device with "usb" (case-insensitive) in its name that has input channels
3. **Fallback to system default**: Use `sd.query_devices(kind='input')` to get default input device
4. **Returns**: `{'index': int, 'rate': int, 'name': str}`

**Key Characteristic**: Generic USB device detection - works across different hardware configurations.

---

### Current System (`faucet/voice/streamingModule/wake-word-service/wake_word_server.py`)

**Library**: `pyaudio`

**Device Selection Strategy** (`get_device_info()` function, lines 34-112):
1. **Environment Variable Override - Index**: Check `MIC_DEVICE_INDEX` for explicit device index
2. **Environment Variable Override - Name**: Check `MIC_DEVICE_NAME` for substring match (case-insensitive)
3. **System Default**: Use `p.get_default_input_device_info()`
4. **Last Resort Fallback**: Iterate through all devices and use first available input device
5. **Returns**: `{'index': int, 'name': str, 'rate': int}`

**Configuration Issue** (`docker-compose.yml`, line 38):
```yaml
environment:
  - MIC_DEVICE_NAME=USB PnP Sound Device
```

**Problem**: This hardcoded value overrides the fallback chain and requires an exact substring match. Different Raspberry Pis have different USB audio device names (e.g., "USB Audio Device", "C-Media USB Audio", "USB PnP Sound Device", etc.), causing device selection to fail on non-matching hardware.

---

## Architecture Context

The streamingModule has two audio capture points:

1. **Browser-based WebRTC** (JavaScript)
   - Client-side audio capture using browser's `getUserMedia` API
   - Handles the main conversation audio stream to OpenAI Realtime API
   - **Device selection**: Handled by browser's media device picker
   - **No changes needed**

2. **Wake-word Service** (Python/Docker)
   - Server-side Python service using PyAudio
   - Listens for wake words ("faucet", "alexa")
   - **Device selection**: Hardcoded in docker-compose.yml
   - **This is the problem area**

---

## Root Cause Analysis

### Regression Vector

The wake-word service's `get_device_info()` function (lines 34-112) **already implements** a robust fallback chain that would work correctly across devices. However:

1. The `docker-compose.yml` explicitly sets `MIC_DEVICE_NAME=USB PnP Sound Device`
2. This environment variable forces step #2 of the selection strategy
3. When no device name contains "USB PnP Sound Device", the function logs a warning but continues to step #3 (default device)
4. **However**, the specific device name may not match, and if the default device isn't properly configured, the service fails

### Why It Fails on Different Pis

- Different USB audio chipsets report different device names
- The hardcoded name is specific to one manufacturer/model
- No generic fallback to "any USB device" like the prior system

---

## Upgrade Plan

### Goal
Enable the streamingModule to work on various Raspberry Pi configurations by adopting the prior system's flexible device selection approach while maintaining the current fallback structure.

---

## Implementation Steps

### Phase 1: Remove Hardcoded Device Name (CRITICAL - High Risk of Regression)

**File**: `docker-compose.yml`

**Change**: Remove or comment out the hardcoded `MIC_DEVICE_NAME` environment variable

**Current (lines 36-39)**:
```yaml
environment:
  - PULSE_RUNTIME_PATH=/var/run/pulse
  - MIC_DEVICE_NAME=USB PnP Sound Device
```

**Proposed**:
```yaml
environment:
  - PULSE_RUNTIME_PATH=/var/run/pulse
  # - MIC_DEVICE_NAME=USB PnP Sound Device  # Removed: Use automatic device detection
```

**Risk Assessment**:
- **Regression Risk**: LOW - The code already has a default device fallback
- **Benefit**: Allows the existing fallback chain to work naturally
- **Testing**: Verify wake-word detection works on default device

---

### Phase 2: Enhance Device Selection Logic (RECOMMENDED - Medium Risk)

**File**: `wake-word-service/wake_word_server.py`

**Goal**: Add a generic "USB-first" preference like the prior system, but maintain all existing fallback logic.

**Change Location**: `get_device_info()` function (lines 34-112)

**Enhancement Strategy**: Insert a new step between environment variable overrides and default device fallback.

**Proposed Insertion Point**: After line 81 (after `MIC_DEVICE_NAME` search fails)

**New Logic**:
```python
# 3) Try generic USB device preference (like prior audio_io.py system)
logger.info("Searching for generic USB audio input device...")
try:
    device_count = p.get_device_count()
    for i in range(device_count):
        try:
            info = p.get_device_info_by_index(i)
            device_name = info.get('name', '').lower()
            if info.get('maxInputChannels', 0) > 0 and 'usb' in device_name:
                logger.info(f"Selected USB input device at index {i}: {info['name']}")
                result = as_dict(i, info)
                p.terminate()
                return result
        except Exception:
            continue
    logger.info("No generic USB input device found")
except Exception as e:
    logger.warning(f"Error during generic USB device search: {e}")
```

**Updated Fallback Order**:
1. `MIC_DEVICE_INDEX` env var (explicit index) - **UNCHANGED**
2. `MIC_DEVICE_NAME` env var (specific substring match) - **UNCHANGED**
3. **NEW**: Generic USB device (any device with "usb" in name) - **ADDED**
4. System default input device - **UNCHANGED**
5. First available input device - **UNCHANGED**

**Risk Assessment**:
- **Regression Risk**: MEDIUM - Changes selection logic
- **Benefit**: Matches prior system's behavior, better USB device prioritization
- **Testing Requirements**:
  - Test on Raspberry Pi with USB mic (should select it)
  - Test on Raspberry Pi with only built-in mic (should fall back correctly)
  - Test with `MIC_DEVICE_NAME` override (should still respect env var)

---

### Phase 3: Documentation Updates (LOW RISK - Required)

**File**: `streamingModule/README.md`

**Add Section**: "Audio Device Configuration"

**Proposed Addition** (after line 27, in the environment setup section):

```markdown
### Audio Device Configuration (Optional)

By default, the wake-word service will automatically select the best available microphone using this priority:

1. `MIC_DEVICE_INDEX` - Explicit device index (if set)
2. `MIC_DEVICE_NAME` - Substring match for device name (if set)
3. Generic USB audio devices (automatic detection)
4. System default input device
5. First available input device

**To override device selection**, add to `.env`:
```bash
# Option 1: Specify by device index (get index from logs)
MIC_DEVICE_INDEX=2

# Option 2: Specify by name substring (case-insensitive)
MIC_DEVICE_NAME=USB Audio Device
```

**To debug device selection**, check wake-word service logs:
```bash
docker compose logs wake-word | grep -i "device"
```
```

**File**: `streamingModule/.env.example`

**Add Optional Variables**:
```bash
# Optional: Override microphone device selection for wake-word service
# MIC_DEVICE_INDEX=
# MIC_DEVICE_NAME=
```

**Risk Assessment**: NO REGRESSION RISK - Documentation only

---

### Phase 4: Enhanced Logging (LOW RISK - Debugging Aid)

**File**: `wake-word-service/wake_word_server.py`

**Enhancement**: Add device enumeration logging at startup to help debug device selection issues.

**Change Location**: `get_device_info()` function, near the beginning (after line 40)

**Add Diagnostic Logging**:
```python
# Log all available input devices for debugging
try:
    device_count = p.get_device_count()
    logger.info(f"Audio device discovery started. Found {device_count} total devices.")
    logger.info("Available input devices:")
    for i in range(device_count):
        try:
            info = p.get_device_info_by_index(i)
            if info.get('maxInputChannels', 0) > 0:
                logger.info(f"  [{i}] {info['name']} (rate={int(info['defaultSampleRate'])}Hz, channels={info['maxInputChannels']})")
        except Exception:
            continue
except Exception as e:
    logger.warning(f"Could not enumerate devices: {e}")
```

**Benefit**: Makes device selection transparent and aids troubleshooting on new hardware.

**Risk Assessment**: NO REGRESSION RISK - Logging only

---

## Testing Strategy

### Test Matrix

| Test Case | Environment | Expected Result | Verification |
|-----------|-------------|-----------------|--------------|
| **T1** | Raspberry Pi with specific USB mic (e.g., "USB PnP Sound Device") | Should detect and use USB device | Check wake-word detection works |
| **T2** | Raspberry Pi with different USB mic (e.g., "C-Media USB Audio") | Should detect and use USB device | Check wake-word detection works |
| **T3** | Raspberry Pi with only built-in audio (no USB) | Should fall back to default device | Check wake-word detection works |
| **T4** | Raspberry Pi with `MIC_DEVICE_NAME` env var set | Should respect env var override | Check logs show correct device |
| **T5** | Raspberry Pi with `MIC_DEVICE_INDEX` env var set | Should respect env var override | Check logs show correct device |
| **T6** | Raspberry Pi with multiple USB audio devices | Should select first USB device found | Check logs show device selection |
| **T7** | Device with no audio input devices | Should fail gracefully with clear error | Check error message in logs |

### Regression Testing

**Critical Path**: Wake-word detection end-to-end
1. Start docker-compose
2. Access web UI
3. Trigger wake-word detection
4. Speak wake word ("faucet" or "alexa")
5. Verify detection event is logged and sent to web UI

**Validation Points**:
- Wake-word service starts without errors
- Device selection logs show correct device chosen
- Wake-word detection responds to voice commands
- No audio device access errors in logs

---

## Rollback Plan

If regressions occur, rollback is simple:

### Quick Rollback (Restore Hardcoded Device)
**File**: `docker-compose.yml`
```yaml
environment:
  - PULSE_RUNTIME_PATH=/var/run/pulse
  - MIC_DEVICE_NAME=USB PnP Sound Device  # Restored
```

Then:
```bash
docker compose down
docker compose up -d wake-word
```

### Full Rollback
```bash
git checkout docker-compose.yml
git checkout wake-word-service/wake_word_server.py
docker compose down
docker compose build --no-cache wake-word
docker compose up -d
```

---

## Migration Path

### Recommended Phased Approach

**Week 1 - Validation**
- Phase 1 only: Remove hardcoded device name
- Test on 2-3 different Raspberry Pi configurations
- Monitor logs for device selection issues

**Week 2 - Enhancement** (if Phase 1 is stable)
- Phase 2: Add USB-first preference logic
- Phase 4: Add enhanced logging
- Test on same Raspberry Pi configurations

**Week 3 - Documentation**
- Phase 3: Update documentation
- Create troubleshooting guide

**Week 4 - Production**
- Deploy to all devices
- Monitor for issues

### Conservative Approach (Minimal Changes)

If maximum caution is required:
- **ONLY implement Phase 1** (remove hardcoded device name)
- This alone will make the system more portable by allowing the existing default device fallback to work
- Skip Phase 2 (USB-first logic) unless Phase 1 proves insufficient

---

## Files to Modify

### Required Changes
1. **`docker-compose.yml`** (lines 38) - Remove hardcoded MIC_DEVICE_NAME

### Optional Enhancements
2. **`wake-word-service/wake_word_server.py`** (lines 34-112) - Add USB-first logic
3. **`README.md`** - Add audio device configuration documentation
4. **`.env.example`** - Add optional audio device override variables
5. **`wake-word-service/wake_word_server.py`** (lines 34-112) - Add diagnostic logging

### No Changes Required
- **`api/index.js`** - Browser WebRTC, no changes needed
- **`wake-word-service/requirements.txt`** - Dependencies unchanged
- **`wake-word-service/Dockerfile`** - Build process unchanged
- **`.env`** - User configuration, no forced changes

---

## Success Criteria

1. ✅ Wake-word service starts successfully on fresh Raspberry Pi installations
2. ✅ System correctly identifies and uses USB microphones with various device names
3. ✅ System falls back gracefully to default device when no USB mic is present
4. ✅ Environment variable overrides still work for specific deployments
5. ✅ Logs provide clear visibility into device selection process
6. ✅ No regressions in wake-word detection functionality

---

## Additional Considerations

### Audio Permissions in Docker

The current `docker-compose.yml` already handles audio access correctly:
```yaml
devices:
  - /dev/snd:/dev/snd
privileged: true
```

**No changes needed** - This configuration allows the container to access all audio devices.

### Library Differences: sounddevice vs pyaudio

The prior system uses `sounddevice` (Python binding for PortAudio), while the wake-word service uses `pyaudio` (also PortAudio binding). Both libraries:
- Access the same underlying PortAudio C library
- Enumerate devices the same way
- Have similar device selection APIs

**No library migration needed** - The logic can be adapted within pyaudio.

### Browser Audio Device Selection

The browser-based WebRTC audio capture is independent of the wake-word service:
- Uses browser's built-in device picker UI
- Respects user's system audio preferences
- No server-side configuration needed

**No changes required** for browser audio capture.

---

## Appendix A: Code Comparison

### Prior System Device Selection (audio_io.py)

```python
def get_device_info():
    """Find the best microphone device."""
    devices = sd.query_devices()
    logger.info(f"Available audio devices: {len(devices)}")
    
    for i, dev in enumerate(devices):
        if "usb" in dev['name'].lower() and dev['max_input_channels'] > 0:
            logger.info(f"Selected USB mic: {dev['name']}")
            return {
                "index": i, 
                "rate": int(dev['default_samplerate']), 
                "name": dev['name']
            }
    
    default = sd.query_devices(kind='input')
    logger.info(f"Using default mic: {default['name']}")
    return {
        "index": default.get('index', None), 
        "rate": int(default['default_samplerate']), 
        "name": default['name']
    }
```

**Key Features**:
- Generic "usb" substring search (case-insensitive)
- Simple two-step fallback (USB → default)
- No environment variable overrides

### Current System Device Selection (wake_word_server.py)

```python
def get_device_info():
    """Select an audio input device using env overrides, then default/fallback."""
    try:
        preferred_index_env = os.getenv("MIC_DEVICE_INDEX", "").strip()
        preferred_name_env = os.getenv("MIC_DEVICE_NAME", "").strip()
        p = pyaudio.PyAudio()

        # [Lines 49-62: Try MIC_DEVICE_INDEX]
        # [Lines 64-81: Try MIC_DEVICE_NAME]
        # [Lines 83-90: Try default device]
        # [Lines 92-106: Try first available device]
        
        raise Exception("No input devices available")
    except Exception as e:
        logger.error(f"Could not get audio device info: {e}")
        return None
```

**Key Features**:
- Four-step fallback chain
- Environment variable override support
- More robust error handling
- **Missing**: Generic USB device preference

---

## Appendix B: Alternative Approaches Considered

### Alternative 1: Keep Hardcoded Device, Add Multiple Fallbacks

**Approach**: Set multiple device name patterns in docker-compose.yml
```yaml
environment:
  - MIC_DEVICE_NAME=USB PnP Sound Device,USB Audio Device,C-Media USB
```

**Rejected Because**:
- Requires knowing all possible device names in advance
- Doesn't scale to unknown hardware configurations
- Harder to maintain

### Alternative 2: Migrate to sounddevice Library

**Approach**: Replace pyaudio with sounddevice to match prior system exactly

**Rejected Because**:
- High risk of regression in wake-word detection
- OpenWakeWord examples use pyaudio
- Both libraries use same underlying PortAudio
- Logic migration is sufficient

### Alternative 3: Auto-detect on First Run

**Approach**: Service lists all devices on first startup, user selects from web UI

**Rejected Because**:
- Adds complexity to deployment
- Breaks automated installation
- Generic USB preference should work for most cases

---

## Questions for Review

1. Should we implement all phases, or start with Phase 1 only?
2. Is there a specific test Raspberry Pi configuration we should prioritize?
3. Are there any known device names from current deployments we should test against?
4. Should the USB-first preference be configurable via environment variable?
5. Do you want device selection to be more or less aggressive (e.g., prefer USB always vs. prefer default)?

---

## Conclusion

This upgrade plan provides a surgical, low-risk path to make the streamingModule's audio device selection as flexible as the prior system while maintaining all existing functionality and override capabilities. The phased approach allows for validation at each step, and the rollback plan ensures quick recovery if issues arise.

**Recommended Next Steps**:
1. Review this plan
2. Select implementation phases (minimum: Phase 1, recommended: Phases 1-4)
3. Identify test hardware configurations
4. Execute Phase 1 on test device
5. Validate wake-word detection
6. Proceed with remaining phases if desired
