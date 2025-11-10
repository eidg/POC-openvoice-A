# Build stage for React app
FROM node:20-alpine AS webbuild
WORKDIR /build
COPY app/package.json ./app/package.json
COPY app/vite.config.js ./app/vite.config.js
COPY app/index.html ./app/index.html
COPY app/src ./app/src
WORKDIR /build/app
ARG VITE_API_BASE
ENV VITE_API_BASE=${VITE_API_BASE}
ARG VITE_WAKEWORD_AUTO_ENABLE
ENV VITE_WAKEWORD_AUTO_ENABLE=${VITE_WAKEWORD_AUTO_ENABLE}
RUN npm install --omit=dev=false && npm run build

# Serve stage
FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
# Legacy static site at root (no regressions)
COPY html/ /usr/share/nginx/html/
# React app under /app
COPY --from=webbuild /build/app/dist/ /usr/share/nginx/html/app/
