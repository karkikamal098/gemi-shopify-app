# ── Build stage: full install (dev packages included) so vite can build.
FROM node:22-alpine AS build
RUN apk add --no-cache openssl
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json* .npmrc* ./
RUN npm ci --include=dev && npm cache clean --force

COPY . .
RUN npx prisma generate
RUN npm run build
# Drop dev packages before copying node_modules into the runtime image.
RUN npm prune --omit=dev

# ── Runtime stage (same Node major as the build stage: node_modules is copied).
FROM node:22-alpine
RUN apk add --no-cache openssl
EXPOSE 3000
WORKDIR /app
ENV NODE_ENV=production

COPY --from=build /app/package.json /app/package-lock.json* ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/build ./build
COPY --from=build /app/prisma ./prisma
# The worker runs the TypeScript sources with tsx.
COPY --from=build /app/app ./app
COPY --from=build /app/worker ./worker
COPY --from=build /app/tsconfig.json ./tsconfig.json

# Runs migrations, then starts the web server.
CMD ["npm", "run", "docker-start"]
