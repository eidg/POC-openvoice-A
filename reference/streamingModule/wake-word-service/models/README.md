# Custom Wake Word Models

Place your custom trained "faucet" model here.

## Instructions:

1. Copy your trained faucet model as `faucet.onnx` in this directory
2. The wake word service will automatically detect and load it
3. If not found, the service will fall back to "alexa" model for testing

## Directory Structure:
```
models/
├── README.md     # This file
└── faucet.onnx   # Your custom faucet model (place here)
```
