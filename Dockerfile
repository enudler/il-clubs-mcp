FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
COPY package*.json ./
# Chromium signs in to clubs whose SMS login sits behind a captcha that runs only on their own site. The full browser, not the
# headless shell: it runs headed on Xvfb (installed with its deps), see src/browser.js.
RUN npm ci --omit=dev --no-audit --no-fund \
 && npx playwright install --with-deps --no-shell chromium \
 && rm -rf /var/lib/apt/lists/*
# Readable by the node user whatever the checkout's file modes are.
COPY --chmod=755 src ./src
ENV MCP_TRANSPORT=http HOST=0.0.0.0 PORT=3000 PAY_PORT=8080 DATA_DIR=/data
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 3000 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
USER node
CMD ["node", "src/index.js"]
