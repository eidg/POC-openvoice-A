FROM python:3.9-slim

# Install system dependencies for audio and build tools
RUN apt-get update && apt-get install -y \
    build-essential \
    gcc \
    libc6-dev \
    portaudio19-dev \
    alsa-utils \
    python3-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy requirements and install Python dependencies
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy application code
COPY wake_word_server.py .

# Create models directory for custom models
RUN mkdir -p /app/models

# Expose WebSocket port
EXPOSE 8003

# Run the wake word server
CMD ["python", "wake_word_server.py"]
