FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html tsconfig.json contracts.ts clinical-contract.ts directory-contract.ts ./
COPY server ./server
COPY web ./web
COPY public ./public
COPY tests ./tests
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
COPY --from=build /app/package.json /app/contracts.ts /app/clinical-contract.ts /app/directory-contract.ts ./
ENV HOST=0.0.0.0
RUN mkdir -p private/outbox && chown node:node private/outbox && chmod 700 private/outbox
USER node
EXPOSE 3000
CMD ["node", "server/start.ts"]
