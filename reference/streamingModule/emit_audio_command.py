#!/usr/bin/env python3

import sys
import time
import os
import zmq

VALID_COMMANDS = {
    "washing",
    "grooming",
    "fountain",
    "off",
    "hot",
    "warm",
    "cold",
}

def main():
    if len(sys.argv) < 2:
        print("usage: emit_audio_command.py <command>")
        print(f"valid commands: {sorted(list(VALID_COMMANDS))}")
        sys.exit(2)

    command = sys.argv[1].strip().lower()
    if command not in VALID_COMMANDS:
        print(f"invalid command: {command}")
        print(f"valid commands: {sorted(list(VALID_COMMANDS))}")
        sys.exit(2)

    context = zmq.Context.instance()
    sock = context.socket(zmq.PUB)
    # Allow overriding host/port for containerized environments
    host = os.environ.get("ZMQ_FORWARDER_HOST", "localhost").strip() or "localhost"
    port = int(os.environ.get("ZMQ_FORWARDER_PORT", "5555"))
    sock.connect(f"tcp://{host}:{port}")

    # Give ZMQ a moment to connect
    time.sleep(0.05)

    # Send as Python object to match existing subscribers (recv_pyobj)
    payload = {"type": "audio_command", "command": command}
    sock.send_pyobj(payload)

    # Optionally pulse the UI indicator off after
    # indicator = {"type": "audio_command_detection", "on": False}
    # sock.send_pyobj(indicator)

    # small delay to ensure send completes before process exits
    time.sleep(0.02)
    sock.close(0)

if __name__ == "__main__":
    main()


