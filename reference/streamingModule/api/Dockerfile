FROM node:20-alpine
WORKDIR /app

# Add python3 and pyzmq to allow ZeroMQ bridge invocation
RUN apk add --no-cache python3 py3-pyzmq
COPY package.json ./
RUN npm install --omit=dev
COPY index.js ./
COPY emit_audio_command.py ./emit_audio_command.py
EXPOSE 8080
CMD ["node", "index.js"]
