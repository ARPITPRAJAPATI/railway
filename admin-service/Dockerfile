FROM node:20-alpine

WORKDIR /app/admin-service

COPY shared /app/shared
COPY admin-service/package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY admin-service/ ./

RUN DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy" npx prisma generate

ENV NODE_ENV=production
EXPOSE 4002

CMD ["sh", "-c", "npx prisma migrate deploy && node index.js"]
