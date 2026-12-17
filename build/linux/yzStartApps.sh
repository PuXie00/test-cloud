#!/bin/bash

LOG_DIR=/root/yz-logs
OLD_DIR=/root/YueZhong
APP_DIR=/root/YueZhong2

# 日志不可写时仍启动程序，保留会话原有的输出。
if ! mkdir -p -m 700 "$LOG_DIR" || ! exec >>"$LOG_DIR/yzStartApps.log" 2>&1; then
    echo "无法写入 $LOG_DIR，改用会话输出" >&2
    LOG_DIR=
fi

log() {
    printf '[%(%F %T)T] %s\n' -1 "$*"
}

ensure_exec() {
    local file=$1
    if [[ ! -f "$file" ]]; then
        log "ERROR 文件不存在或不是普通文件：$file"
        return 1
    fi
    if [[ ! -x "$file" ]]; then
        log "补执行权限：chmod u+x $file"
        if ! chmod u+x "$file" || [[ ! -x "$file" ]]; then
            log "ERROR 仍无法执行 $file，请检查权限和挂载选项 noexec"
            return 1
        fi
    fi
}

# 正式版 yzapp 不转发两个子程序的输出，只检查它自己的直接子进程。
check_children() {
    local pid=$1 child child_pid i
    for i in {1..5}; do
        sleep 1
        kill -0 "$pid" 2>/dev/null || return
    done
    if ! command -v pgrep >/dev/null; then
        log "WARN 未安装 pgrep，无法检查 yzapp 子进程"
        return
    fi
    for child in YzRuntime YXZ; do
        if child_pid=$(pgrep -P "$pid" -x "$child"); then
            log "yzapp 启动 5 秒后：$child PID=$child_pid"
        else
            log "WARN yzapp 启动 5 秒后未检测到 $child"
        fi
    done
}

jobs_started=()
status=0
start_app() {
    local exe=$1 name=${1##*/} pid rc
    shift
    if ! ensure_exec "$exe"; then
        status=1
        return 1
    fi
    # 每个程序使用自己的工作目录，独立等待，及时记录退出码。
    (
        cd "${exe%/*}" || { log "ERROR 无法进入 ${exe%/*}"; exit 1; }
        if [[ -n $LOG_DIR ]] && log "==== 启动 $exe $* ====" >>"$LOG_DIR/$name.log"; then
            "$exe" "$@" >>"$LOG_DIR/$name.log" 2>&1 &
        else
            "$exe" "$@" &
        fi
        pid=$!
        log "启动 $exe${*:+ $*} PID=$pid"
        if [[ $name == yzapp ]]; then
            check_children "$pid"
        fi
        wait "$pid"
        rc=$?
        log "$name PID=$pid 已退出，退出码=$rc"
        exit "$rc"
    ) &
    jobs_started+=("$!")
}

# 设置图形环境，等待 X Server 启动后关闭屏保和 DPMS。
export DISPLAY=${DISPLAY:-:0}
export XAUTHORITY=${XAUTHORITY:-/run/user/0/gdm/Xauthority}
log "==== 启动控台 UID=$EUID DISPLAY=$DISPLAY XAUTHORITY=$XAUTHORITY ===="
sleep 3
xset s off
xset -dpms
xset dpms 0 0 0

# 双 DP 新版控台配置，精确匹配接口名，避免把 eDP-1 当成 DP-1。
if outputs=$(xrandr); then
    printf '%s\n' "$outputs" >"${LOG_DIR:-.}/xrandr.log"
    for output in DP-1 DP-2; do
        if grep -q "^$output connected" <<<"$outputs"; then
            xrandr --output "$output" --same-as eDP-1 --mode 1920x1080
        fi
    done
else
    log "WARN xrandr 查询失败，继续启动程序"
fi

# HDMI版本旧版控台配置
# 设置 HDMI-1 镜像 DP-2（仅当 HDMI-1 可用时）
# if xrandr | grep -q "HDMI-1 connected"; then
#     xrandr --output HDMI-1 --same-as DP-2 --mode 1920x1080
# else
#     # 可选：强制开启 HDMI-1（适用于某些电视）
#     # xrandr --output HDMI-1 --off
#     # xrandr --output HDMI-1 --mode 1920x1080 --same-as DP-2
#     echo "HDMI-1 not connected, skipping mirror."
# fi

start_app "$OLD_DIR/configWindow"
start_app "$OLD_DIR/OperateWindow"
start_app "$OLD_DIR/backctrl"

# 这两个程序由 yzapp 启动，不在这里重复运行。
ensure_exec "$APP_DIR/Runtime/YzRuntime" || status=1
ensure_exec "$APP_DIR/YXZ" || status=1
yz_args=()
if (( EUID == 0 )); then
    # 仅用于受控测试机的 root 图形会话。
    yz_args+=(--no-sandbox)
fi
start_app "$APP_DIR/yzapp" "${yz_args[@]}"

# 保持图形会话，等待所有程序退出。
for job in "${jobs_started[@]}"; do
    wait "$job" || status=1
done
exit "$status"
