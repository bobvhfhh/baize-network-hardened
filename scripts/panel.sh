#!/usr/bin/env bash
set -euo pipefail

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$project_dir"
# shellcheck source=scripts/deployment-common.sh
source "$project_dir/scripts/deployment-common.sh"

usage() {
  printf '%s\n' '用法：bash scripts/panel.sh {start|stop|restart|status|logs|token|ca}' \
    '  start/restart  启动并等待就绪；stop 停止；status 状态；logs 最近日志' \
    '  token          读取首次初始化口令' \
    '  ca             导出本地 HTTPS 公共 CA 证书到 artifacts/panel-local-ca.crt'
}

command=${1:-help}
[[ $# -le 1 ]] || { usage >&2; exit 1; }
case "$command" in help|--help|-h) usage; exit 0 ;; start|stop|restart|status|logs|token|ca) ;; *) usage >&2; exit 1 ;; esac
check_docker
load_install_config
prepare_compose
case "$command" in
  start) compose up -d --wait --wait-timeout 180 ;;
  stop) compose stop ;;
  restart) compose restart; compose up -d --wait --wait-timeout 180 ;;
  status) compose ps ;;
  logs) compose logs --tail 100 panel proxy ;;
  token) show_token ;;
  ca)
    [[ $PANEL_INSTALL_MODE == local ]] || fail '公网模式使用公开信任的域名证书，无需导入本地 CA。'
    prepare_artifacts
    compose cp proxy:/data/caddy/pki/authorities/local/root.crt artifacts/panel-local-ca.crt
    printf '公共 CA 证书：%s/artifacts/panel-local-ca.crt\n' "$project_dir"
    ;;
esac
