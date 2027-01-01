#!/bin/bash
# Idempotent Cloud Agent install: host packages for native, sanitizer and OpenWrt SDK builds.
set -euo pipefail
cd "$(dirname "$0")/.."
sudo apt-get update
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y \
  build-essential=12.10ubuntu1 clang=1:18.0-59~exp2 gawk=1:5.2.1-2ubuntu0.1 \
  gettext=0.21-14ubuntu2 libncurses-dev=6.4+20240113-1ubuntu2.2 \
  libssl-dev=3.0.13-0ubuntu3.18 liblzma-dev=5.6.1+really5.4.5-1ubuntu0.4 \
  rsync=3.2.8-0ubuntu0.24.04.2 unzip=6.0-28ubuntu4.1 wget=1.21.4-1ubuntu4.6 \
  zstd=1.5.5+dfsg2-2ubuntu0.1 file=1:5.45-3build1 flex=2.6.4-8.2build1 \
  bison=2:3.8.2+dfsg-1ubuntu0.24.04.1 swig=4.2.0-2ubuntu1 \
  xsltproc=1.1.39-0exp1ubuntu0.24.04.3 qemu-user=1:8.2.2+ds-0ubuntu1.20 \
  pkgconf=1.8.1-2build1 openssl=3.0.13-0ubuntu3.18 \
  xz-utils=5.6.1+really5.4.5-1ubuntu0.4 time=1.9-0.2build1 \
  ca-certificates curl git
sudo mkdir -p /opt/pipit-openwrt/archives /opt/pipit-openwrt/sdk
sudo chown -R "$(id -u):$(id -g)" /opt/pipit-openwrt
bash tools/prepare-openwrt-sdk.sh qualcommax/ipq60xx
bash tools/prepare-openwrt-sdk.sh ath79/nand
