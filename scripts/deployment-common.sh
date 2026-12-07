#!/usr/bin/env bash
# Shared input validation and fixed Compose arguments for the installation tools.

fail() { printf '错误：%s\n' "$*" >&2; exit 1; }

readonly INSTALL_OWNER_LABEL='io.baize.network.install-owner'
readonly INSTALL_OWNER_VOLUME='cloudflare-panel-hardened_installer-owner'
readonly COMPOSE_PROJECT='cloudflare-panel-hardened'

set_install_owner() {
  local digest
  digest=$(printf '%s' "$project_dir" | sha256sum) || fail '无法计算安装目录标识。'
  PANEL_INSTALL_OWNER=${digest%% *}
  [[ $PANEL_INSTALL_OWNER =~ ^[0-9a-f]{64}$ ]] || fail '安装目录标识格式错误。'
  export PANEL_INSTALL_OWNER
}

check_docker_engine() {
  command -v docker >/dev/null 2>&1 || fail '请先安装 Docker Engine 和 Docker Compose 插件，见 DEPLOYMENT.md 的安装前准备。'
  docker info >/dev/null 2>&1 || fail '无法连接 Docker。请启动 Docker，并使用有权运行 docker 的账号重试。'
}

check_docker() {
  check_docker_engine
  local version major minor patch
  version=$(docker compose version --short 2>/dev/null) || fail '缺少 Docker Compose 插件，请安装 2.24.4 或更新版本。'
  version=${version#v}
  [[ $version =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)([-+].*)?$ ]] || fail "无法识别 Docker Compose 版本：$version"
  major=$((10#${BASH_REMATCH[1]})); minor=$((10#${BASH_REMATCH[2]})); patch=$((10#${BASH_REMATCH[3]}))
  (( major > 2 || (major == 2 && (minor > 24 || (minor == 24 && patch >= 4))) )) || fail 'Docker Compose 版本过低，需要 2.24.4 或更新版本。'
}

check_docker_startup() {
  check_docker
  local version major
  version=$(docker version --format '{{.Server.Version}}' 2>/dev/null) \
    || fail '无法读取 Docker Engine 服务端版本；启动需要 28.0.0 或更新的稳定版。'
  [[ $version =~ ^(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$ ]] \
    || fail '无法识别 Docker Engine 服务端的稳定版本；请安装 28.0.0 或更新的稳定版。'
  major=$((10#${BASH_REMATCH[1]}))
  (( major >= 28 )) \
    || fail 'Docker Engine 服务端需为 28.0.0 或更新的稳定版；旧版本可能允许同网段访问仅发布到 localhost 的端口。请先升级 Docker。'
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
  set_install_owner
  unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_ENV_FILES
  COMPOSE_ARGS=(--project-directory "$project_dir" -p "$COMPOSE_PROJECT"
    --env-file "$project_dir/.env.image" --env-file "$project_dir/.env.install" -f "$project_dir/compose.yaml")
  if [[ $PANEL_INSTALL_MODE == public ]]; then COMPOSE_ARGS+=(-f "$project_dir/compose.https.yaml"); fi
}

compose() { docker compose "${COMPOSE_ARGS[@]}" "$@"; }

project_resource_ids() {
  local labelled named='' resource matched=''
  case $1 in
    container) docker ps -aq --filter "label=com.docker.compose.project=$COMPOSE_PROJECT"; return ;;
    volume)
      labelled=$(docker volume ls -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT") || return 1
      named=$(docker volume ls -q --filter "name=${COMPOSE_PROJECT}_") || return 1
      ;;
    network)
      labelled=$(docker network ls -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT") || return 1
      named=$(docker network ls --format '{{.Name}}' --filter "name=${COMPOSE_PROJECT}_") || return 1
      ;;
    *) fail '未知 Docker 资源类型。' ;;
  esac
  # Compose may reuse a named volume/network even when its project label is absent.
  while IFS= read -r resource; do
    case "$1:$resource" in
      volume:"${COMPOSE_PROJECT}_panel-data"|volume:"${COMPOSE_PROJECT}_panel-key"|volume:"${COMPOSE_PROJECT}_proxy-data"|volume:"${COMPOSE_PROJECT}_proxy-config"|network:"${COMPOSE_PROJECT}_default")
        matched+=$'\n'"$resource"
        ;;
    esac
  done <<< "$named"
  printf '%s\n%s\n' "$labelled" "$matched" | sed '/^$/d' | sort -u
}

load_project_resource_ids() {
  local output
  output=$(project_resource_ids "$1") || fail "无法查询面板$1归属。"
  RESOURCE_IDS=()
  if [[ -n $output ]]; then mapfile -t RESOURCE_IDS <<< "$output"; fi
}

resource_owner() {
  local kind=$1 resource=$2
  case $kind in
    container) docker inspect --format "{{ index .Config.Labels \"$INSTALL_OWNER_LABEL\" }}" "$resource" ;;
    volume|network) docker "$kind" inspect --format "{{ index .Labels \"$INSTALL_OWNER_LABEL\" }}" "$resource" ;;
  esac
}

container_working_dir() {
  docker inspect --format '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' "$1"
}

same_project_directory() {
  local candidate=$1 physical
  [[ $candidate == "$project_dir" ]] && return 0
  [[ -d $candidate ]] || return 1
  physical=$(CDPATH= cd -- "$candidate" && pwd -P) || return 1
  [[ $physical == "$project_dir" ]]
}

resource_project() {
  local kind=$1 resource=$2
  case $kind in
    container) docker inspect --format '{{ index .Config.Labels "com.docker.compose.project" }}' "$resource" ;;
    volume|network) docker "$kind" inspect --format '{{ index .Labels "com.docker.compose.project" }}' "$resource" ;;
  esac
}

resource_logical_name() {
  local kind=$1 resource=$2
  case $kind in
    container) docker inspect --format '{{ index .Config.Labels "com.docker.compose.service" }}' "$resource" ;;
    volume) docker volume inspect --format '{{ index .Labels "com.docker.compose.volume" }}' "$resource" ;;
    network) docker network inspect --format '{{ index .Labels "com.docker.compose.network" }}' "$resource" ;;
  esac
}

is_expected_resource() {
  local kind=$1 resource=$2 project logical
  project=$(resource_project "$kind" "$resource") || return 1
  [[ $project == "$COMPOSE_PROJECT" ]] || return 1
  logical=$(resource_logical_name "$kind" "$resource") || return 1
  case "$kind:$logical" in
    container:panel|container:proxy|volume:panel-data|volume:panel-key|volume:proxy-data|volume:proxy-config|network:default) return 0 ;;
    *) return 1 ;;
  esac
}

verify_project_resources() {
  local allow_legacy=${1:-false} kind resource owner working_dir references identity
  local proven_volumes='' proven_networks=''

  load_project_resource_ids container
  for resource in "${RESOURCE_IDS[@]}"; do
    owner=$(resource_owner container "$resource") || fail '无法核对现有面板容器归属。'
    if [[ $owner == "$PANEL_INSTALL_OWNER" ]]; then :
    elif [[ -z $owner && $allow_legacy == true ]]; then
      working_dir=$(container_working_dir "$resource") || fail '无法核对旧版面板容器目录。'
      same_project_directory "$working_dir" || fail '同名面板容器属于另一个项目目录，拒绝接管。'
    else
      fail '同名面板容器属于另一个安装目录，拒绝接管。'
    fi
    is_expected_resource container "$resource" || fail '发现不属于面板服务的同名容器，拒绝接管。'
    references=$(docker inspect --format '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}}{{"\n"}}{{end}}{{end}}' "$resource") \
      || fail '无法核对已有容器的数据卷。'
    proven_volumes+=$'\n'"$references"
    references=$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.NetworkID}}{{"\n"}}{{end}}' "$resource") \
      || fail '无法核对已有容器的网络。'
    proven_networks+=$'\n'"$references"
  done

  for kind in volume network; do
    load_project_resource_ids "$kind"
    for resource in "${RESOURCE_IDS[@]}"; do
      # The persistent owner marker has its own fixed name, not the Compose
      # project label, so all returned volumes are application resources.
      owner=$(resource_owner "$kind" "$resource") || fail "无法核对面板$kind归属。"
      if [[ $owner != "$PANEL_INSTALL_OWNER" ]]; then
        [[ -z $owner ]] || fail "同名面板$kind属于另一个安装目录，拒绝接管。"
        if [[ $kind == volume ]]; then
          identity=$resource
          references=$proven_volumes
        else
          identity=$(docker network inspect --format '{{.Id}}' "$resource") || fail '无法核对旧版面板网络 ID。'
          references=$proven_networks
        fi
        [[ -n $identity && $'\n'$references$'\n' == *$'\n'"$identity"$'\n'* ]] \
          || fail "无法证明同名面板$kind属于此目录；请保留资源并在原部署目录恢复关联容器后重试。"
      fi
      is_expected_resource "$kind" "$resource" || fail "发现不属于当前面板的同名$kind，拒绝接管。"
    done
  done
}

claim_install_owner() {
  local marker_owner='' existing=false kind ids lock_ids
  set_install_owner
  PANEL_INSTALL_LEGACY_ADOPTED=false
  export PANEL_INSTALL_LEGACY_ADOPTED
  lock_ids=$(docker volume ls -q --filter "name=$INSTALL_OWNER_VOLUME") || fail '无法查询 Docker 安装所有权记录。'
  if [[ $'\n'$lock_ids$'\n' == *$'\n'"$INSTALL_OWNER_VOLUME"$'\n'* ]]; then
    marker_owner=$(docker volume inspect --format "{{ index .Labels \"$INSTALL_OWNER_LABEL\" }}" "$INSTALL_OWNER_VOLUME") \
      || fail '无法读取 Docker 安装所有权记录。'
    [[ $marker_owner == "$PANEL_INSTALL_OWNER" ]] || fail '此 Docker 面板项目已由另一个安装目录占用。'
    verify_project_resources true
    return 0
  fi

  for kind in container volume network; do
    ids=$(project_resource_ids "$kind") || fail "无法查询同名面板$kind。"
    if [[ -n $ids ]]; then existing=true; fi
  done
  if [[ $existing == true ]]; then
    # Adopt a .9 installation only when its Compose containers prove the exact
    # physical checkout. All resources must still be named and labelled as
    # members of this fixed Compose project.
    verify_project_resources true
    PANEL_INSTALL_LEGACY_ADOPTED=true
    export PANEL_INSTALL_LEGACY_ADOPTED
  fi

  docker volume create --label "$INSTALL_OWNER_LABEL=$PANEL_INSTALL_OWNER" "$INSTALL_OWNER_VOLUME" >/dev/null \
    || fail '无法登记此安装目录的 Docker 所有权。'
  marker_owner=$(docker volume inspect --format "{{ index .Labels \"$INSTALL_OWNER_LABEL\" }}" "$INSTALL_OWNER_VOLUME") \
    || fail '无法读取 Docker 安装所有权记录。'
  [[ $marker_owner == "$PANEL_INSTALL_OWNER" ]] || fail '另一个安装目录已先取得此面板项目，请勿继续。'
  verify_project_resources true
}

diagnostic_manager() {
  local action=$1 id
  load_project_resource_ids container
  if (( ${#RESOURCE_IDS[@]} == 0 )); then
    [[ $action != status ]] || printf '%s\n' '此项目当前没有面板容器。'
    return 0
  fi
  for id in "${RESOURCE_IDS[@]}"; do
    local owner
    owner=$(resource_owner container "$id") || fail '无法核对面板容器归属。'
    if [[ $owner != "$PANEL_INSTALL_OWNER" ]]; then
      [[ -z $owner ]] && same_project_directory "$(container_working_dir "$id")" \
        || fail '同名面板容器属于另一个安装目录，拒绝操作。'
    fi
    is_expected_resource container "$id" || fail '发现不属于面板服务的同名容器，拒绝操作。'
  done
  case $action in
    status) docker ps -a --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" ;;
    logs) for id in "${RESOURCE_IDS[@]}"; do docker logs --tail 100 "$id"; done ;;
    stop)
      for id in "${RESOURCE_IDS[@]}"; do
        local state
        state=$(docker inspect --format '{{ .State.Running }}' "$id") || fail '无法检查面板容器状态。'
        if [[ $state == true ]]; then docker stop "$id"; fi
      done
      ;;
  esac
}

show_token() {
  compose exec -T panel sh -c 'if [ -f /data/setup-token.txt ]; then cat /data/setup-token.txt; else printf "%s\n" "初始化已完成，使用管理员账号、密码和 TOTP 登录。"; fi'
}

prepare_artifacts() {
  [[ ! -L artifacts && ! -L artifacts/panel-local-ca.crt ]] || fail '证书输出路径不能是符号链接，请检查 artifacts 目录。'
  mkdir -p artifacts
}

wait_for_https_status() {
  local address=$1 attempt deadline=$((SECONDS + 30)) remaining timeout curl_status
  shift
  HTTPS_STATUS=
  for ((attempt = 1; attempt <= 30; attempt++)); do
    remaining=$((deadline - SECONDS))
    (( remaining > 0 )) || break
    timeout=5
    if (( remaining < timeout )); then timeout=$remaining; fi
    if HTTPS_STATUS=$(curl --disable --noproxy '*' --silent --show-error --connect-timeout 3 \
      --max-time "$timeout" "$@" --output /dev/null --write-out '%{http_code}' "$address"); then
      # Return every HTTP response for the caller's exact status check.
      return 0
    else
      curl_status=$?
    fi
    case "$curl_status" in
      7|28|35|52|55|56) ;; # Connection, timeout and TLS-startup transport failures.
      *) return "$curl_status" ;;
    esac
    (( attempt < 30 && SECONDS < deadline )) || break
    sleep 1
  done
  return 1
}
