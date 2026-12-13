FROM node:20-alpine

WORKDIR /app/payment-service

COPY shared /app/shared
COPY payment-service/package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY payment-service/ ./

RUN DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy" npx prisma generate

ENV NODE_ENV=production
EXPOSE 4006

CMD ["sh", "-c", "npx prisma migrate deploy && node src/index.js"]
