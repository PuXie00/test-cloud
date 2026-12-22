#!/bin/bash

LOG_DIR=/root/yz-logs
OLD_DIR=/root/YueZhong
APP_DIR=/root/YueZhong2
watcher=
if (( $# > 1 )) || [[ $# == 1 && $1 != --bind-touch ]]; then
    echo "用法：$0 [--bind-touch]" >&2
    exit 2
fi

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

# 发行标识不随显示器插拔变化。旧包缺少标识时只按接线绑定，不重排桌面。
read_layout() {
    local dir=$APP_DIR/resources/linux
    if [[ -f $dir/release-target ]]; then
        layout=$(tr -d '\r' <"$dir/release-target")
    elif [[ -f $dir/three-screen-product ]] && grep -qx 'yzapp-three-screen' "$dir/three-screen-product"; then
        layout=linux-three
    fi
    case $layout in
        linux-single|linux-three) log "显示布局 $layout" ;;
        *) layout=legacy; log "WARN 无有效发行标识，保留现有桌面，按接线识别触摸" ;;
    esac
}

# XRandR 的输出名要完整匹配，避免把 eDP-1 当成 DP-1。
read_outputs() {
    local name state mode direction next _
    outputs=$(xrandr --query) || return 1
    [[ $outputs =~ current[[:space:]]+([0-9]+)[[:space:]]+x[[:space:]]+([0-9]+) ]] || return 1
    screen_w=${BASH_REMATCH[1]}
    screen_h=${BASH_REMATCH[2]}
    connected=()
    geometry=()
    rotation=()
    while read -r name state mode direction next _; do
        [[ $state == connected ]] || continue
        connected[$name]=1
        if [[ $mode == primary ]]; then mode=$direction; direction=$next; fi
        [[ $mode =~ ^[0-9]+x[0-9]+\+[0-9]+\+[0-9]+$ ]] || continue
        geometry[$name]=$mode
        # 正常方向时几何信息后直接跟着括号内的可选方向列表。
        case $direction in
            right|left|inverted) rotation[$name]=$direction ;;
            *) rotation[$name]=normal ;;
        esac
    done <<<"$outputs"
    if [[ -n $LOG_DIR ]]; then printf '%s\n' "$outputs" >"$LOG_DIR/xrandr.log"; fi
    (( screen_w > 0 && screen_h > 0 ))
}

configure_outputs() {
    local out mode
    local -a args=()
    case $layout in
        linux-single)
            [[ -n ${geometry[eDP-1]} ]] || return 0
            mode=${geometry[eDP-1]%%+*}
            if ! grep -q '^eDP-1 connected primary ' <<<"$outputs"; then args+=(--output eDP-1 --primary); fi
            # 保留单屏版的外接 DP 镜像。只使用外屏确实支持的模式。
            for out in DP-1 DP-2; do
                [[ -n ${connected[$out]} && ${geometry[$out]} != "${geometry[eDP-1]}" ]] || continue
                if awk -v out="$out" -v mode="$mode" '
                    /^[^[:space:]]/ { selected = ($1 == out && $2 == "connected") }
                    selected && $1 == mode { found = 1 }
                    END { exit !found }' <<<"$outputs"; then
                    args+=(--output "$out" --mode "$mode" --same-as eDP-1)
                else
                    log "WARN $out 不支持 $mode，保留当前输出"
                fi
            done ;;
        linux-three)
            # 缺屏时保留已有可用输出，由 yzapp 处理窗口回退。
            [[ -n ${connected[eDP-1]} && -n ${connected[HDMI-1]} && -n ${connected[DP-1]} ]] || return 0
            args=(--output eDP-1 --primary --preferred --pos 0x0
                  --output HDMI-1 --preferred --right-of eDP-1
                  --output DP-1 --preferred --rotate right --right-of HDMI-1) ;;
    esac
    (( ${#args[@]} )) || return 0
    log "设置显示输出 xrandr ${args[*]}"
    xrandr "${args[@]}" || log "WARN 设置显示输出失败，按实际布局重新检查"
    read_outputs
}

# 两块大屏可能同名，单屏触摸板还会注册一个 Mouse。只看真实触屏的物理端口。
find_touches() {
    local devices id props node info port
    devices=$(xinput list --short) || return 1
    while read -r id; do
        props=$(xinput list-props "$id") || continue
        node=$(sed -nE 's/^[[:space:]]*Device Node \([0-9]+\):[[:space:]]*"(\/dev\/input\/event[0-9]+)".*/\1/p' <<<"$props")
        [[ -n $node ]] || continue
        info=$(udevadm info -q property -n "$node") || continue
        grep -qx 'ID_INPUT_TOUCHSCREEN=1' <<<"$info" || continue
        # 只接受直连端口，排除 USB 1 上的 Hub 子口、USB 10 等前缀相同的路径。
        port=$(sed -nE 's/^ID_PATH=pci-[[:xdigit:]:.]+-usb-0:([0-9]+):[0-9]+\.[0-9]+$/\1/p' <<<"$info")
        port=${port:-unknown}
        ports[$id]=$port
        nodes[$id]=$node
        count[$port]=$(( ${count[$port]:-0} + 1 ))
    done < <(sed -nE 's/.*id=([0-9]+)[[:space:]]+\[(slave[[:space:]]+pointer|floating slave).*/\1/p' <<<"$devices")
}

# 比对当前桌面尺寸、目标区域与 XInput 回读值。分辨率和横向偏移均可变化。
matrix_matches() {
    local out=$1
    awk -v rect="${geometry[$out]}" -v direction="${rotation[$out]}" -v w="$screen_w" -v h="$screen_h" '
        function near(a,b) { return a-b < 0.0001 && b-a < 0.0001 }
        /Coordinate Transformation Matrix \([0-9]+\):/ {
            sub(/^[^:]*:/, ""); gsub(/,/, " ")
            split(rect,g,/[x+]/)
            sx=g[1]/w; sy=g[2]/h; x=g[3]/w; y=g[4]/h
            ok = NF==9 && near($7,0) && near($8,0) && near($9,1)
            if (direction=="right") {
                # xinput 已按输出方向换轴，顺时针时触点 (u,v) 映射为 (v,1-u)。
                ok = ok && near($1,0) && near($2,sx) && near($3,x) &&
                     near($4,-sy) && near($5,0) && near($6,y+sy)
            } else {
                ok = ok && direction=="normal" && near($1,sx) && near($2,0) && near($3,x) &&
                     near($4,0) && near($5,sy) && near($6,y)
            }
        }
        END { exit !ok }'
}

# 热插拔后 XInput 编号会复用。写属性前确认编号仍指向刚才识别的节点。
touch_props() {
    props=$(xinput list-props "$1") && [[ $props == *"\"${nodes[$1]}\""* ]]
}

map_touch() {
    local id=$1 out=$2
    xinput --map-to-output "$id" "$out" && touch_props "$id" || return 1
    if [[ $props =~ Device[[:space:]]Enabled[[:space:]]\([0-9]+\):[[:space:]]+0 ]]; then
        # 目标屏接回后，先验证再解除隔离。若驱动在启用时重置矩阵还要再次核对。
        matrix_matches "$out" <<<"$props" || return 1
        xinput enable "$id" && touch_props "$id" || return 1
    fi
    [[ $props =~ Device[[:space:]]Enabled[[:space:]]\([0-9]+\):[[:space:]]+1 ]] &&
        matrix_matches "$out" <<<"$props"
}

# 镜像输出也可能通过单块屏的矩阵校验。三屏分别占用独立区域，重叠时保留主操作屏优先。
overlaps_previous() {
    local out=$1 other w h x y ow oh ox oy
    IFS=x+ read -r w h x y <<<"${geometry[$out]}"
    for other in eDP-1 HDMI-1 DP-1; do
        [[ $other == "$out" ]] && break
        [[ -n ${geometry[$other]} ]] || continue
        IFS=x+ read -r ow oh ox oy <<<"${geometry[$other]}"
        if (( x < ox+ow && ox < x+w && y < oy+oh && oy < y+h )); then return 0; fi
    done
    return 1
}

bind_touches() {
    local -A ports=() nodes=() count=() target=()
    local id port out props rc=0 profile=$layout
    find_touches || { log "WARN 无法读取 XInput 设备"; return 1; }
    if [[ $profile == legacy ]]; then
        if [[ -z ${count[1]} && ( -n ${count[6]} ||
              ( -n ${count[5]} && -n ${connected[HDMI-1]} && -n ${connected[DP-1]} ) ) ]]; then
            profile=linux-three
        elif [[ -n ${count[1]} && -z ${count[6]} ]]; then
            profile=linux-single
        else
            log "WARN 旧包无法确认主触摸端口，暂不分配触摸设备"
            rc=1
        fi
    fi

    if [[ $profile == linux-three ]]; then
        target=([6]=eDP-1 [5]=HDMI-1 [7]=DP-1)
    elif [[ $profile == linux-single ]]; then
        target=([1]=eDP-1)
    fi
    for port in "${!target[@]}"; do
        if [[ -z ${count[$port]} ]]; then
            if [[ $port == 7 ]]; then
                log "下屏 USB 7 预留，未检测到触摸设备"
            else
                log "WARN ${target[$port]} 缺少 USB $port 触摸设备"
                rc=1
            fi
        fi
    done

    for id in "${!ports[@]}"; do
        port=${ports[$id]}
        out=${target[$port]}
        if ! touch_props "$id"; then
            log "WARN 触摸设备 id=$id 已变化"
            rc=1
            continue
        fi
        if [[ -z $out ]]; then
            log "WARN 触屏 ${nodes[$id]} 不在 $profile 接线表中，USB $port"
        elif [[ ${count[$port]} != 1 || -z ${geometry[$out]} ]]; then
            log "WARN USB $port 触摸设备冲突或 $out 未启用"
            rc=1
        elif [[ $profile == linux-three ]] && overlaps_previous "$out"; then
            log "WARN $out 与其他屏幕重叠，请检查三屏显示设置"
            rc=1
        elif map_touch "$id" "$out"; then
            log "触摸绑定成功 USB $port ${nodes[$id]} id=$id -> $out ${geometry[$out]} ${rotation[$out]}"
            continue
        else
            log "WARN USB $port -> $out 绑定或矩阵校验失败"
            rc=1
        fi
        # 目标缺失时，默认的单位矩阵会把触摸投到整个桌面。
        if touch_props "$id" && xinput disable "$id"; then
            log "WARN 已隔离触屏 id=$id，防止跨屏误触"
        else
            log "ERROR 无法隔离触屏 id=$id"
            rc=1
        fi
    done
    return "$rc"
}

# --current 不主动探测显示接口。节点重建时即使编号复用，目录时间也会变化。
topology() {
    if [[ -d /dev/input ]]; then stat -c %y /dev/input; fi
    xrandr --current && xinput list --short
}

refresh_console() {
    local previous="${!connected[*]}"
    read_outputs || { log "WARN 无法获取 X11 显示状态"; return 1; }
    # 仅首次和连接的显示接口变化时设置排列，避免触摸板重插覆盖手动布局。
    if [[ $previous != "${!connected[*]}" ]]; then configure_outputs || return 1; fi
    bind_touches
}

watch_touches() {
    local last=$1 retries=$2 snapshot
    while kill -0 "$$" 2>/dev/null && sleep 4; do
        # 切到其他虚拟终端时，Xorg 可能暂时把输入设备列为 floating。
        if [[ -n $XDG_VTNR && -r /sys/class/tty/tty0/active &&
              $(</sys/class/tty/tty0/active) != "tty$XDG_VTNR" ]]; then
            last=
            continue
        fi
        snapshot=$(topology) || { last=; continue; }
        if [[ $snapshot != "$last" ]]; then
            retries=3
            last=$snapshot
        fi
        (( retries > 0 )) || continue
        # 给 udev 和 Xorg 留出就绪时间，持续缺屏时不反复刷日志。
        if refresh_console; then retries=0; else (( retries-- )); fi
    done
}

setup_console() {
    local LC_ALL=C layout= outputs screen_w screen_h snapshot retries=0
    local -A connected=() geometry=() rotation=()
    export LC_ALL
    read_layout
    if ! command -v xinput >/dev/null || ! command -v udevadm >/dev/null; then
        log "WARN 缺少 xinput 或 udevadm，无法绑定触摸"
        if [[ $1 != --bind-touch ]]; then read_outputs && configure_outputs; fi
        return 1
    fi
    if [[ $1 == --bind-touch ]]; then
        read_outputs && bind_touches
        return $?
    fi
    snapshot=$(topology)
    if ! refresh_console; then
        log "WARN 触摸绑定不完整，继续启动并重试"
        retries=2
    fi
    watch_touches "$snapshot" "$retries" &
    watcher=$!
}

export DISPLAY=${DISPLAY:-:0}
export XAUTHORITY=${XAUTHORITY:-/run/user/0/gdm/Xauthority}
if [[ $1 == --bind-touch ]]; then
    setup_console --bind-touch
    exit $?
fi

log "==== 启动控台 UID=$EUID DISPLAY=$DISPLAY XAUTHORITY=$XAUTHORITY ===="
sleep 3
xset s off
xset -dpms
xset dpms 0 0 0
setup_console startup || log "WARN 屏幕初始化未完成，继续启动程序"
if [[ -n $watcher ]]; then
    trap 'kill "$watcher" 2>/dev/null || true' EXIT
fi

if [[ ${YZ_START_LEGACY_WINDOWS:-0} == 1 ]]; then
    start_app "$OLD_DIR/configWindow"
    start_app "$OLD_DIR/OperateWindow"
fi
if [[ ${YZ_START_BACKCTRL:-0} == 1 ]]; then
    start_app "$OLD_DIR/backctrl"
fi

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
