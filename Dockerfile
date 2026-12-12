# Container für die Online-Demo (Fly.io). Lokal braucht man ihn nicht: dort reicht "node server.js".
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server.js ./
COPY lib ./lib
COPY public ./public
COPY views ./views
COPY docs ./docs
COPY scripts ./scripts
# Läuft als root, weil das Fly-Volume (/data) root gehört; der Container enthält nur diesen einen Prozess.
EXPOSE 8080
CMD ["node", "server.js"]
