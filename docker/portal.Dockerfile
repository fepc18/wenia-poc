FROM node:22-alpine AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY services/sims/package.json services/sims/
COPY services/workers/package.json services/workers/
COPY services/gateway/package.json services/gateway/
COPY apps/portal/package.json apps/portal/
RUN npm ci --no-audit --no-fund -w @poc/shared -w @poc/portal

COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/portal apps/portal
RUN npm run build -w @poc/portal

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /app/apps/portal/.next/standalone ./
COPY --from=build /app/apps/portal/.next/static ./apps/portal/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/portal/server.js"]
