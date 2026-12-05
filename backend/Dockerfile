# Build context: repository root (the API shares ../shared with the app).
FROM node:22-alpine AS build
WORKDIR /app
COPY backend/package.json backend/package-lock.json ./backend/
RUN cd backend && npm ci --ignore-scripts
COPY shared ./shared
COPY backend ./backend
RUN cd backend && npm run build

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/backend/dist ./dist
COPY backend/migrations ./migrations
USER node
EXPOSE 3000
CMD ["node", "dist/backend/src/index.js"]
