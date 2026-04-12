# ── Stage 1: install dependencies ────────────────────────
# Separate stage so npm install is cached independently of app code
FROM node:20-alpine AS deps
WORKDIR /app
COPY package*.json ./
# npm ci = clean install — faster, stricter, reproducible (no package-lock surprises)
RUN npm ci --only=production && npm cache clean --force

# ── Stage 2: production image ────────────────────────────
FROM node:20-alpine AS final

# Security: create non-root user (Topic 9 — DevSecOps)
# Running as root inside a container = attacker gets root on breakout
RUN addgroup -g 1001 -S appgroup && \
    adduser  -u 1001 -S appuser -G appgroup

WORKDIR /app

# Copy deps from stage 1 — not node_modules from your dev machine
COPY --from=deps --chown=appuser:appgroup /app/node_modules ./node_modules

# Copy application code
COPY --chown=appuser:appgroup . .

# Drop to non-root user
USER appuser

# Document the port (does not publish it — that happens at runtime)
EXPOSE 3000

# Health check — Docker and Kubernetes both use this
# If /health returns non-200 three times: container is marked unhealthy
HEALTHCHECK \
  --interval=30s \
  --timeout=5s \
  --start-period=15s \
  --retries=3 \
  CMD wget -qO- http://localhost:3000/health || exit 1

# Run the app — exec form (no shell) so SIGTERM reaches the process directly
CMD ["node", "app.js"]
