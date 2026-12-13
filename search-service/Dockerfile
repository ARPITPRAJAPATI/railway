FROM node:20-alpine

WORKDIR /app/search-service

COPY shared /app/shared
COPY search-service/package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY search-service/ ./

ENV NODE_ENV=production
EXPOSE 4003

CMD ["node", "index.js"]
