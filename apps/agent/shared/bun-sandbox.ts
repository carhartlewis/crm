// Use Bun's pinned Linux binary on both architectures supported by Eve's base image.
export const installBun = `set -eu
arch=$(uname -m)
case "$arch" in x86_64) arch=x64;; aarch64|arm64) arch=aarch64;; *) exit 1;; esac
dir=$(mktemp -d)
curl --fail --silent --show-error --location "https://registry.npmjs.org/@oven/bun-linux-$arch/-/bun-linux-$arch-1.4.5.tgz" -o "$dir/bun.tgz"
tar xzf "$dir/bun.tgz" -C "$dir"
sudo install -m 755 "$dir/package/bin/bun" /usr/local/bin/bun
bun --version`;
