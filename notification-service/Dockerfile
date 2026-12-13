FROM node:20-alpine

WORKDIR /app/notification-service

COPY shared /app/shared
COPY notification-service/package*.json ./
RUN npm install --omit=dev

COPY notification-service/ ./

ENV NODE_ENV=production

CMD ["node", "index.js"]
