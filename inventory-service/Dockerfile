FROM node:20-alpine

WORKDIR /app/inventory-service

COPY shared /app/shared
COPY inventory-service/package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY inventory-service/ ./

RUN DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy" npx prisma generate

ENV NODE_ENV=production
EXPOSE 4007

CMD ["sh", "-c", "npx prisma migrate deploy && node src/index.js"]
