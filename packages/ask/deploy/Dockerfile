FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages ./packages
RUN npm ci --ignore-scripts --no-audit --no-fund && npm run build
USER node
ENTRYPOINT ["node", "packages/ask/dist/cli.js"]
