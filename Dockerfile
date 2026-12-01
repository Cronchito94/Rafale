# Node 22 : SQLite intégré (node:sqlite) pour les comptes et les stats, sans module natif à compiler
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY . .
EXPOSE 8091
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
