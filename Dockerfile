FROM node:22-alpine AS web
WORKDIR /web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM node:22-alpine AS server-build
WORKDIR /app
COPY server/package*.json ./
RUN npm ci
COPY server/ ./
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0
COPY server/package*.json ./
RUN npm ci --omit=dev
COPY --from=server-build /app/dist ./dist
COPY server/migrations ./migrations
COPY --from=web /web/dist ./public
USER node
EXPOSE 3000
CMD ["node", "dist/index.js"]