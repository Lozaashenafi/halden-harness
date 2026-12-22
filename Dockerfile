# Sim Hours sandbox image (Final 2). Multi-stage: build with dev tools, run slim.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
# git is needed to build and push product repositories inside the sandbox.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    ORDERS_DIR=/app/workdir/orders
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
RUN mkdir -p /app/workdir
VOLUME ["/app/workdir"]
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# The front door listens on $PORT. Sim Hours sets PORT, the model addresses,
# SIMHOURS_BUDGET_USD, SIMHOURS_GIT_REMOTE and SIMHOURS_WORKDIR.
CMD ["node", "dist/index.js"]
