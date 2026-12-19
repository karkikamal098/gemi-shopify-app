FROM node:22-alpine
RUN apk add --no-cache openssl

EXPOSE 3000

WORKDIR /app

ENV NODE_ENV=production

COPY package.json package-lock.json* ./

RUN npm ci --omit=dev && npm cache clean --force

COPY . .

# Generate the Prisma client at build time: the worker container starts
# without running "npm run setup".
RUN npx prisma generate

RUN npm run build

CMD ["npm", "run", "docker-start"]
