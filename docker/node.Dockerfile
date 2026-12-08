# Imagen única para los procesos TypeScript que no son el portal:
# accounts, provider-a, provider-b (services/sims), provider-gateway (services/gateway) y
# malware-scanner, ingestor, dispatcher, transfers-traffic (services/workers).
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY services/sims/package.json services/sims/
COPY services/workers/package.json services/workers/
COPY services/gateway/package.json services/gateway/
COPY apps/portal/package.json apps/portal/
RUN npm ci --omit=dev --no-audit --no-fund -w @poc/shared -w @poc/sims -w @poc/gateway -w @poc/workers

COPY tsconfig.base.json ./
COPY packages/shared/src packages/shared/src
COPY services/sims/src services/sims/src
COPY services/workers/src services/workers/src
COPY services/gateway/src services/gateway/src

USER node
# tsx ejecuta TypeScript sin paso de compilación (suficiente para una PoC).
CMD ["node", "--import", "tsx", "services/workers/src/main.ts"]
