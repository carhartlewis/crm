FROM ghcr.io/vercel/eve:dockerfile-a22b7f0d63c2

RUN arch=$(uname -m) \
    && case "$arch" in aarch64) ;; x86_64) arch=x64;; *) exit 1;; esac \
    && tmp=$(mktemp -d) \
    && curl --fail --silent --show-error --location "https://registry.npmjs.org/@oven/bun-linux-$arch/-/bun-linux-$arch-1.4.5.tgz" -o "$tmp/bun.tgz" \
    && tar -xzf "$tmp/bun.tgz" -C "$tmp" \
    && sudo install -m 755 "$tmp/package/bin/bun" /usr/local/bin/bun \
    && rm -rf "$tmp" \
    && sudo npm install --global agent-browser@0.45.0

COPY --chown=vercel-sandbox workspace/browser/package.json workspace/browser/bun.lock /workspace/browser/
COPY --chown=vercel-sandbox workspace/website/package.json workspace/website/bun.lock /workspace/website/

RUN cd /workspace/browser && bun install --frozen-lockfile \
    && cd /workspace/website && bun install --frozen-lockfile \
    && bun --bun node_modules/playwright-core/cli.js install --with-deps chromium \
    && bun -e "import { chromium } from 'playwright-core'; console.log(chromium.executablePath())" > /workspace/browser/executable \
    && test -s /workspace/browser/executable \
    && sudo touch /usr/local/share/comp-browser-runtime
