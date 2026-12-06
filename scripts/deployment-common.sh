#!/usr/bin/env bash
# Shared input validation and fixed Compose arguments for the installation tools.

fail() { printf '错误：%s\n' "$*" >&2; exit 1; }

check_docker() {
  command -v docker >/dev/null 2>&1 || fail '请先安装 Docker Engine 和 Docker Compose 插件，见 DEPLOYMENT.md 的安装前准备。'
  local version major minor patch
  version=$(docker compose version --short 2>/dev/null) || fail '缺少 Docker Compose 插件，请安装 2.24.4 或更新版本。'
  version=${version#v}
  [[ $version =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)([-+].*)?$ ]] || fail "无法识别 Docker Compose 版本：$version"
  major=$((10#${BASH_REMATCH[1]})); minor=$((10#${BASH_REMATCH[2]})); patch=$((10#${BASH_REMATCH[3]}))
  (( major > 2 || (major == 2 && (minor > 24 || (minor == 24 && patch >= 4))) )) || fail 'Docker Compose 版本过低，需要 2.24.4 或更新版本。'
  docker info >/dev/null 2>&1 || fail '无法连接 Docker。请启动 Docker，并使用有权运行 docker 的账号重试。'
}

valid_port() { [[ $1 =~ ^[1-9][0-9]{0,4}$ ]] && (( 10#$1 >= 1024 && 10#$1 <= 65535 )); }

valid_domain() {
  local domain=$1 label
  local -a labels
  [[ ${#domain} -le 253 && $domain == *.* && $domain =~ ^[a-z0-9.-]+$ && $domain != *. ]] || return 1
  IFS=. read -r -a labels <<< "$domain"
  for label in "${labels[@]}"; do
    [[ ${#label} -ge 1 && ${#label} -le 63 && $label != -* && $label != *- ]] || return 1
  done
  [[ ${labels[${#labels[@]}-1]} =~ [a-z] ]]
}

valid_ipv4() {
  local part
  local -a parts
  [[ $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 1
  IFS=. read -r -a parts <<< "$1"
  for part in "${parts[@]}"; do
    [[ $part =~ ^(0|[1-9][0-9]{0,2})$ ]] && (( 10#$part <= 255 )) || return 1
  done
}

valid_ipv6() {
  local address=$1 side part count=0 compressed=false
  local -a parts sides
  [[ $address == *:* && $address != *[!0-9a-fA-F:]* && $address != *:::* ]] || return 1
  if [[ $address == *::* ]]; then
    compressed=true
    side=${address/::/X}
    [[ $side != *::* ]] || return 1
    sides=("${address%%::*}" "${address#*::}")
  else
    sides=("$address")
  fi
  for side in "${sides[@]}"; do
    [[ -n $side ]] || continue
    [[ $side != :* && $side != *: ]] || return 1
    IFS=: read -r -a parts <<< "$side"
    for part in "${parts[@]}"; do
      [[ ${#part} -ge 1 && ${#part} -le 4 ]] || return 1
      count=$((count + 1))
    done
  done
  if [[ $compressed == true ]]; then (( count < 8 )); else (( count == 8 )); fi
}

valid_allowlist() {
  local value=$1 entry address prefix bits
  local -a entries
  [[ -n $value && $value != *[!0-9a-fA-F:./\ ]* ]] || return 1
  read -r -a entries <<< "$value"
  (( ${#entries[@]} > 0 && ${#entries[@]} <= 64 )) || return 1
  for entry in "${entries[@]}"; do
    address=${entry%%/*}
    if valid_ipv4 "$address"; then bits=32
    elif valid_ipv6 "$address"; then bits=128
    else return 1
    fi
    if [[ $entry == */* ]]; then
      prefix=${entry#*/}
      [[ $prefix =~ ^[1-9][0-9]{0,2}$ ]] && (( 10#$prefix <= bits )) || return 1
    fi
  done
}

load_install_config() {
  local key value seen='|'
  [[ -f .env.install && ! -L .env.install ]] || fail '缺少安装配置，请先运行 bash scripts/install.sh。'
  PANEL_INSTALL_MODE= PANEL_HTTPS_PORT= PANEL_DOMAIN= PANEL_ALLOWED_CIDRS= PANEL_INSTALL_REVISION=
  while IFS='=' read -r key value || [[ -n $key ]]; do
    [[ $seen != *"|$key|"* ]] || fail '安装配置存在重复字段。'
    seen="$seen$key|"
    case "$key" in
      PANEL_INSTALL_MODE) PANEL_INSTALL_MODE=$value ;;
      PANEL_HTTPS_PORT) PANEL_HTTPS_PORT=$value ;;
      PANEL_DOMAIN) PANEL_DOMAIN=$value ;;
      PANEL_ALLOWED_CIDRS) PANEL_ALLOWED_CIDRS=$value ;;
      PANEL_INSTALL_REVISION) PANEL_INSTALL_REVISION=$value ;;
      *) fail '安装配置包含未知字段。' ;;
    esac
  done < .env.install
  [[ $PANEL_INSTALL_MODE == local || $PANEL_INSTALL_MODE == public ]] || fail '安装模式无效。'
  valid_port "$PANEL_HTTPS_PORT" || fail '本地 HTTPS 端口须为 1024–65535。'
  [[ $PANEL_INSTALL_REVISION =~ ^[0-9a-f]{40}$ ]] || fail '安装提交 ID 无效。'
  if [[ $PANEL_INSTALL_MODE == public ]]; then
    valid_domain "$PANEL_DOMAIN" || fail '管理域名无效，请填写小写域名，不带 https:// 或路径。'
    valid_allowlist "$PANEL_ALLOWED_CIDRS" || fail '白名单无效：填写实际 IPv4/IPv6 或 CIDR，以空格分隔，不接受 /0。'
  else
    [[ -z $PANEL_DOMAIN && -z $PANEL_ALLOWED_CIDRS ]] || fail '本地模式不应设置公网域名或白名单。'
  fi
  export PANEL_HTTPS_PORT PANEL_DOMAIN PANEL_ALLOWED_CIDRS
}

prepare_compose() {
  local pin
  [[ -f .env.image && ! -L .env.image ]] || fail '缺少本地镜像配置，请重新运行 bash scripts/install.sh。'
  pin=$(cat .env.image)
  [[ $pin =~ ^PANEL_IMAGE=(sha256:[0-9a-f]{64})$ ]] || fail '镜像配置须包含一个完整的 SHA-256 镜像 ID。'
  PANEL_IMAGE=${BASH_REMATCH[1]}
  export PANEL_IMAGE
  unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_ENV_FILES
  COMPOSE_ARGS=(--project-directory "$project_dir" -p cloudflare-panel-hardened
    --env-file "$project_dir/.env.image" --env-file "$project_dir/.env.install" -f "$project_dir/compose.yaml")
  if [[ $PANEL_INSTALL_MODE == public ]]; then COMPOSE_ARGS+=(-f "$project_dir/compose.https.yaml"); fi
}

compose() { docker compose "${COMPOSE_ARGS[@]}" "$@"; }

show_token() {
  compose exec -T panel sh -c 'if [ -f /data/setup-token.txt ]; then cat /data/setup-token.txt; else printf "%s\n" "初始化已完成，使用管理员账号、密码和 TOTP 登录。"; fi'
}

prepare_artifacts() {
  [[ ! -L artifacts && ! -L artifacts/panel-local-ca.crt ]] || fail '证书输出路径不能是符号链接，请检查 artifacts 目录。'
  mkdir -p artifacts
}
