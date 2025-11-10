#!/usr/bin/env python3

import json, logging, os, sys, time, asyncio
import pyaudio
import numpy as np
from scipy import signal
from openwakeword.model import Model
import openwakeword
import websockets
from websockets.server import serve
import threading
from queue import Queue, Empty

# Configure logger
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s',
    handlers=[logging.StreamHandler(sys.stdout)]
)
logger = logging.getLogger(__name__)

# Configuration
WAKE_WORDS = ["faucet"]
MAX_RETRIES = 5
OWW_THRESHOLD = 0.5
WEBSOCKET_PORT = 8003

# Global state
oww_model = None
audio_thread = None
detection_queue = Queue()
is_listening = False

def get_device_info():
    """Select an audio input device using env overrides, then default/fallback."""
    try:
        preferred_index_env = os.getenv("MIC_DEVICE_INDEX", "").strip()
        preferred_name_env = os.getenv("MIC_DEVICE_NAME", "").strip()

        p = pyaudio.PyAudio()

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

        def as_dict(idx, info):
            return {
                'index': idx,
                'name': info['name'],
                'rate': int(info['defaultSampleRate'])
            }

        # 1) Try explicit index selection
        if preferred_index_env:
            try:
                idx = int(preferred_index_env)
                info = p.get_device_info_by_index(idx)
                if info.get('maxInputChannels', 0) > 0:
                    logger.info(f"Using MIC_DEVICE_INDEX={idx} ({info['name']})")
                    result = as_dict(idx, info)
                    p.terminate()
                    return result
                else:
                    logger.warning(f"MIC_DEVICE_INDEX {idx} has no input channels; ignoring")
            except Exception as e:
                logger.warning(f"Invalid MIC_DEVICE_INDEX '{preferred_index_env}': {e}")

        # 2) Try name-based selection (substring, case-insensitive)
        if preferred_name_env:
            name_lc = preferred_name_env.lower()
            try:
                device_count = p.get_device_count()
                for i in range(device_count):
                    try:
                        info = p.get_device_info_by_index(i)
                        if info.get('maxInputChannels', 0) > 0 and name_lc in info.get('name', '').lower():
                            logger.info(f"Using MIC_DEVICE_NAME match at index {i}: {info['name']}")
                            result = as_dict(i, info)
                            p.terminate()
                            return result
                    except Exception:
                        continue
                logger.warning(f"No input device found matching MIC_DEVICE_NAME='{preferred_name_env}'")
            except Exception as e:
                logger.warning(f"Error during MIC_DEVICE_NAME search: {e}")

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
            logger.info("No generic USB input device found, falling back to default device")
        except Exception as e:
            logger.warning(f"Error during generic USB device search: {e}")

        # 4) Try default input device
        try:
            default_device = p.get_default_input_device_info()
            logger.info(f"Using system default input device: {default_device['name']}")
            result = as_dict(default_device['index'], default_device)
            p.terminate()
            return result
        except Exception as e:
            logger.warning(f"No default input device: {e}")

        # 5) Fallback to first available input device
        try:
            device_count = p.get_device_count()
            for i in range(device_count):
                try:
                    info = p.get_device_info_by_index(i)
                    if info.get('maxInputChannels', 0) > 0:
                        logger.info(f"Falling back to input device {i}: {info['name']}")
                        result = as_dict(i, info)
                        p.terminate()
                        return result
                except Exception:
                    continue
        finally:
            p.terminate()

        raise Exception("No input devices available")

    except Exception as e:
        logger.error(f"Could not get audio device info: {e}")
        return None

def audio_detection_worker():
    """Background thread for continuous wake word detection"""
    global oww_model, is_listening
    
    retries = 0
    while retries < MAX_RETRIES and is_listening:
        try:
            # Get microphone information
            mic_info = get_device_info()
            if mic_info is None:
                logger.error("No audio input device available - wake word detection disabled")
                return
                
            device_index = mic_info['index']
            mic_sample_rate = mic_info['rate']
            target_sample_rate = 16000
            
            logger.info(f"Wake word service using device {device_index}: {mic_info['name']} at {mic_sample_rate}Hz → {target_sample_rate}Hz")
            
            # Initialize OpenWakeWord model
            try:
                # Try to load custom faucet model first, fallback to alexa for testing
                model_path = "/app/models"
                if os.path.exists(f"{model_path}/faucet.onnx"):
                    oww_model = Model(wakeword_models=[f"{model_path}/faucet.onnx"], inference_framework="onnx")
                    logger.info("Loaded custom faucet model")
                else:
                    # Fallback to built-in model for testing
                    openwakeword.utils.download_models(model_names=["alexa_v0.1"])
                    oww_model = Model(wakeword_models=["alexa"], inference_framework="onnx")
                    logger.warning("Custom faucet model not found, using alexa model for testing")
            except Exception as e:
                logger.error(f"Could not initialize wake word model: {e}")
                return
            
            # Calculate chunk sizes
            chunk_duration = 0.08  # 80ms chunks
            mic_chunk_size = int(mic_sample_rate * chunk_duration)
            target_chunk_size = int(target_sample_rate * chunk_duration)
            
            # Create audio stream
            p = pyaudio.PyAudio()
            stream = p.open(
                format=pyaudio.paInt16,
                channels=1,
                rate=mic_sample_rate,
                input=True,
                input_device_index=device_index,
                frames_per_buffer=mic_chunk_size
            )
            
            logger.info("Wake word detection started")
            stream.start_stream()
            chunks_processed = 0
            
            try:
                while is_listening:
                    try:
                        # Read audio chunk
                        data = stream.read(mic_chunk_size, exception_on_overflow=False)
                        audio_array = np.frombuffer(data, dtype=np.int16)
                        
                        # Resample if needed
                        if mic_sample_rate != target_sample_rate:
                            resampled_audio = signal.resample(audio_array, target_chunk_size)
                            resampled_audio = resampled_audio.astype(np.int16)
                        else:
                            resampled_audio = audio_array
                        
                        # Get prediction
                        prediction = oww_model.predict(resampled_audio)
                        chunks_processed += 1
                        
                        # Check for detection
                        wake_word_detected = False
                        confidence = 0.0
                        
                        if prediction:
                            # Check for custom faucet model
                            if "faucet" in prediction:
                                confidence = prediction["faucet"]
                                if confidence >= OWW_THRESHOLD:
                                    wake_word_detected = True
                            # Fallback to alexa for testing
                            elif "alexa" in prediction:
                                confidence = prediction["alexa"]
                                if confidence >= OWW_THRESHOLD:
                                    wake_word_detected = True
                        
                        if wake_word_detected:
                            logger.info(f"Wake word detected! Confidence: {confidence:.3f}")
                            detection_queue.put({
                                "type": "wake_word_detected",
                                "word": "faucet",
                                "confidence": float(confidence),
                                "timestamp": time.time()
                            })
                        
                        # Progress logging
                        if chunks_processed % 125 == 0:  # Every ~10 seconds
                            logger.debug(f"Wake word service active ({chunks_processed} chunks processed)")
                            
                    except Exception as e:
                        logger.warning(f"Audio processing error: {e}")
                        continue
                        
            finally:
                try:
                    stream.stop_stream()
                    stream.close()
                    p.terminate()
                    logger.info("Audio stream closed")
                except Exception as e:
                    logger.warning(f"Error cleaning up audio stream: {e}")
                    
            break  # Exit retry loop on successful completion
            
        except Exception as e:
            retries += 1
            logger.error(f"Error in wake word detection (attempt {retries}/{MAX_RETRIES}): {e}")
            time.sleep(1)
            
    if retries >= MAX_RETRIES:
        logger.error("Max retries reached. Wake word detection failed.")
    
    is_listening = False

def start_detection():
    """Start wake word detection in background thread"""
    global audio_thread, is_listening
    
    if is_listening:
        logger.warning("Wake word detection already running")
        return "already_running"
    
    # Check if audio device is available before starting (with brief retries)
    mic_info = None
    for attempt in range(5):
        mic_info = get_device_info()
        if mic_info is not None:
            break
        logger.warning("No audio input device available; retrying in 1s... (attempt %d/5)", attempt + 1)
        time.sleep(1)
    if mic_info is None:
        logger.error("Cannot start detection: No audio input device available")
        return "no_audio_device"
    
    is_listening = True
    audio_thread = threading.Thread(target=audio_detection_worker, daemon=True)
    audio_thread.start()
    logger.info("Wake word detection thread started")
    return "started"

def stop_detection():
    """Stop wake word detection"""
    global is_listening, audio_thread
    
    if not is_listening:
        return
    
    logger.info("Stopping wake word detection...")
    is_listening = False
    
    if audio_thread and audio_thread.is_alive():
        audio_thread.join(timeout=2)
    
    # Clear detection queue
    while not detection_queue.empty():
        try:
            detection_queue.get_nowait()
        except Empty:
            break
    
    logger.info("Wake word detection stopped")

async def handle_websocket(websocket, path):
    """Handle WebSocket connections from React app"""
    client_address = websocket.remote_address
    logger.info(f"WebSocket client connected: {client_address}")
    
    try:
        async for message in websocket:
            try:
                data = json.loads(message)
                
                if data.get("type") == "start_detection":
                    logger.info("Received start detection command")
                    result = start_detection()
                    if result == "started":
                        await websocket.send(json.dumps({
                            "type": "detection_started",
                            "status": "success"
                        }))
                    elif result == "no_audio_device":
                        await websocket.send(json.dumps({
                            "type": "detection_error",
                            "status": "error",
                            "message": "No audio input device available"
                        }))
                    elif result == "already_running":
                        await websocket.send(json.dumps({
                            "type": "detection_started",
                            "status": "already_running"
                        }))
                    
                elif data.get("type") == "stop_detection":
                    logger.info("Received stop detection command")
                    stop_detection()
                    await websocket.send(json.dumps({
                        "type": "detection_stopped",
                        "status": "success"
                    }))
                    
                elif data.get("type") == "ping":
                    await websocket.send(json.dumps({
                        "type": "pong",
                        "timestamp": time.time()
                    }))
                    
            except json.JSONDecodeError:
                logger.warning(f"Invalid JSON received: {message}")
                
    except websockets.exceptions.ConnectionClosed:
        logger.info(f"WebSocket client disconnected: {client_address}")
    except Exception as e:
        logger.error(f"WebSocket error: {e}")
    finally:
        # Stop detection when client disconnects
        stop_detection()

async def send_detections(websocket):
    """Send wake word detections to connected clients"""
    while True:
        try:
            # Check for detections (non-blocking)
            try:
                detection = detection_queue.get_nowait()
                await websocket.send(json.dumps(detection))
                logger.info(f"Sent detection to client: {detection}")
            except Empty:
                pass
            
            await asyncio.sleep(0.1)  # Small delay to prevent busy waiting
            
        except websockets.exceptions.ConnectionClosed:
            break
        except Exception as e:
            logger.error(f"Error sending detection: {e}")
            break

async def websocket_handler(websocket, path):
    """Main WebSocket handler that manages both incoming messages and outgoing detections"""
    # Start both handlers concurrently
    await asyncio.gather(
        handle_websocket(websocket, path),
        send_detections(websocket),
        return_exceptions=True
    )

async def main():
    """Main server function"""
    logger.info(f"Starting wake word WebSocket server on port {WEBSOCKET_PORT}")
    
    try:
        # Start WebSocket server
        server = await serve(
            websocket_handler,
            "0.0.0.0",
            WEBSOCKET_PORT,
            ping_interval=20,
            ping_timeout=10
        )
        
        logger.info(f"Wake word service ready on ws://0.0.0.0:{WEBSOCKET_PORT}")
        
        # Keep server running
        await server.wait_closed()
        
    except Exception as e:
        logger.error(f"Server error: {e}")
    finally:
        stop_detection()

if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        logger.info("Server stopped by user")
    except Exception as e:
        logger.error(f"Fatal error: {e}")
    finally:
        stop_detection()
