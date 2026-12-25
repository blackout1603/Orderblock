FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
ENV PORT=4600
EXPOSE 4600
CMD ["sh", "-c", "if [ -f .env ]; then node --env-file=.env src/index.js; else node src/index.js; fi & node scripts/telegram-alerts.js"]
