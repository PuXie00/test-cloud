#!/bin/bash
# Linux / WSL 下运行 bash test/yz-start-apps.sh。所有显示和输入命令都使用临时替身。
set -Eeuo pipefail
cd "$(dirname "$0")/.."
box=$(mktemp -d /tmp/yz-start-test.XXXXXXXX)
trap 'rm -rf -- "$box"' EXIT
export box PATH="$box/bin:$PATH" DISPLAY=:9876 XAUTHORITY="$box/no-x-server"
unset XDG_VTNR YZ_START_LEGACY_WINDOWS YZ_START_BACKCTRL
mkdir -p "$box"/{bin,old,app/resources/linux,app/Runtime}
sed -e 's|^LOG_DIR=.*|LOG_DIR=$box/logs|' -e 's|^OLD_DIR=.*|OLD_DIR=$box/old|' \
    -e 's|^APP_DIR=.*|APP_DIR=$box/app|' build/linux/yzStartApps.sh >"$box/start.sh"
[[ $(grep -Ec '^(LOG|OLD|APP)_DIR=\$box/' "$box/start.sh") == 3 ]]

cat >"$box/bin/mock" <<'MOCK'
#!/bin/bash
set -eu
cd "$box"
if [[ -e reconnected ]]; then MOCK_DEVICES='27:21:1'; fi
case ${0##*/} in
    sleep) exec /bin/sleep 0.05 ;;
    xset) exit 0 ;;
    xrandr)
        case ${1:-} in
            --query|--current|-q|'')
                if [[ $1 == --query && -f fail-once ]]; then rm fail-once; exit 1; fi
                cat monitors ;;
            *)
                echo "$*" >>display-actions
                if [[ $MOCK_LAYOUT == three && $* == *'--output DP-1 --preferred --rotate right --right-of HDMI-1'* ]]; then
                    # 屏幕旋转后几何尺寸会变化，下面的原生模式行仍为 1920x1200。
                    sed -i -e 's/current 5760 x 1200/current 5040 x 1920/' \
                        -e '/^DP-1 connected /s/1920x1200+3840+0 (/1200x1920+3840+0 right (/' monitors
                fi ;;
        esac
        exit 0 ;;
    udevadm)
        for spec in $MOCK_DEVICES; do
            IFS=: read -r id event port type <<<"$spec"
            [[ ${!#} == "/dev/input/event$event" ]] || continue
            echo "ID_PATH=pci-0000:00:14.0-usb-0:$port:1.0"
            echo "ID_INPUT_${type:-TOUCHSCREEN}=1"
            echo ID_VENDOR_ID=222a
            echo ID_MODEL_ID=0001
            exit 0
        done
        exit 1 ;;
    xinput) ;;
    yzapp|backctrl|configWindow|OperateWindow)
        echo "${0##*/}" >>launched
        if [[ ${0##*/} == yzapp && -e test-reconnect ]]; then
            touch reconnected
            for _ in {1..80}; do
                [[ -s mapped-27 ]] && exit 0
                /bin/sleep 0.025
            done
            exit 1
        fi
        if [[ ${0##*/} == yzapp && -e wait-for-touch ]]; then
            for _ in {1..80}; do
                [[ -s bindings ]] && exit 0
                /bin/sleep 0.025
            done
            exit 1
        fi
        exit 0 ;;
    *) echo "unexpected launch: ${0##*/}" >>errors; exit 1 ;;
esac

case ${1#--} in
    list)
        echo '⎡ Virtual core pointer id=2 [master pointer  (3)]'
        for spec in $MOCK_DEVICES; do
            IFS=: read -r id event port type <<<"$spec"
            echo "⎜   ↳ ILITEK ILITEK-TP ${type:-}  id=$id  [slave  pointer  (2)]"
        done ;;
    list-props)
        for spec in $MOCK_DEVICES; do
            IFS=: read -r id event port type <<<"$spec"
            [[ $id == "$2" ]] || continue
            enabled=1
            [[ ! -e disabled-$id ]] || enabled=0
            echo "Device 'ILITEK ILITEK-TP ${type:-}':"
            printf '\tDevice Enabled (188):\t%s\n' "$enabled"
            printf '\tDevice Node (314):\t"/dev/input/event%s"\n' "$event"
            printf '\tDevice Product ID (315):\t8746, 1\n'
            matrix='1.000000, 0.000000, 0.000000, 0.000000, 1.000000, 0.000000'
            if [[ -e mapped-$id && $id != "$MOCK_BAD_ID" ]]; then
                case $(cat "mapped-$id") in
                    eDP-1) offset=0.000000 ;;
                    HDMI-1) offset=0.333333 ;;
                    DP-1) offset=0.666667 ;;
                esac
                if [[ $MOCK_LAYOUT == extended ]]; then
                    matrix="0.500000, 0, 0, 0, 1, 0"
                elif grep -q '^DP-1 connected .* right (' monitors; then
                    case $(cat "mapped-$id") in
                        eDP-1) matrix='0.380952, 0, 0, 0, 0.562500, 0' ;;
                        HDMI-1) matrix='0.380952, 0, 0.380952, 0, 0.562500, 0' ;;
                        DP-1)
                            matrix='0, 0.238095, 0.761905, -1, 0, 1'
                            if [[ -e missing-touch-rotation ]]; then
                                matrix='0.238095, 0, 0.761905, 0, 1, 0'
                            fi ;;
                    esac
                elif [[ $MOCK_LAYOUT == three ]]; then
                    scale=0.900000
                    [[ $offset != 0.666667 ]] || scale=1.000000
                    matrix="0.333333, 0.000000, $offset, 0.000000, $scale, 0.000000"
                fi
            fi
            printf '\tCoordinate Transformation Matrix (190):\t%s, 0.000000, 0.000000, 1.000000\n' "$matrix"
            exit 0
        done
        exit 1 ;;
    map-to-output) echo "$2:$3" >>bindings; echo "$3" >"mapped-$2" ;;
    disable) touch "disabled-$2" ;;
    enable) rm -f "disabled-$2" ;;
    *) echo "unexpected xinput: $*" >>errors; exit 1 ;;
esac
MOCK
chmod +x "$box/bin/mock"
for cmd in xinput xrandr udevadm sleep xset; do ln -s mock "$box/bin/$cmd"; done
for app in old/{backctrl,configWindow,OperateWindow} app/{yzapp,YXZ,Runtime/YzRuntime}; do
    ln -s "$box/bin/mock" "$box/$app"
done
cd "$box"
trap 'cat logs/yzStartApps.log errors display-actions bindings launched >&2' ERR

# 设备串格式为 XInput 编号、event 编号、USB 端口、可选的非触摸类型。
verify() {
    local target=$1 expected=$4 screen='1920 x 1080' binding rc=0
    local layout=$2 devices=$3 bad_id=${6:-}
    export MOCK_LAYOUT=$layout MOCK_DEVICES=$devices MOCK_BAD_ID=$bad_id
    rm -f -- mapped-* disabled-* app/resources/linux/release-target
    : >bindings; : >display-actions; : >errors; : >launched
    [[ $target == legacy ]] || echo "$target" >app/resources/linux/release-target
    [[ $layout != three ]] || screen='5760 x 1200'
    [[ $layout != extended ]] || screen='3840 x 1080'
    {
        echo "Screen 0: minimum 320 x 200, current $screen, maximum 16384 x 16384"
        echo 'eDP-1 connected primary 1920x1080+0+0 (normal left inverted right x axis y axis) 416mm x 234mm'
        echo '   1920x1080     60.00*+'
        if [[ $layout == three ]]; then
            echo 'HDMI-1 connected 1920x1080+1920+0 (normal left inverted right x axis y axis) 575mm x 323mm'
            echo '   1920x1080     60.00*+'
            echo 'DP-1 connected 1920x1200+3840+0 (normal left inverted right x axis y axis) 575mm x 323mm'
            echo '   1920x1200     59.95*+'
        elif [[ $layout == extended ]]; then
            echo 'HDMI-1 connected 1920x1080+1920+0 (normal left inverted right x axis y axis)'
            echo '   1920x1080     60.00*+'
        elif [[ $layout == mirror ]]; then
            echo 'DP-1 connected 1920x1080+0+0 (normal left inverted right x axis y axis) 575mm x 323mm'
            echo '   1920x1080     60.00*+'
        else
            echo 'DP-1 disconnected (normal left inverted right x axis y axis)'
        fi
    } >monitors
    echo "test $target $layout [$devices]"
    bash start.sh --bind-touch || rc=$?
    [[ $rc == "${5:-0}" && ! -s errors && ! -s launched ]]
    diff -u <(printf '%s\n' $expected | sed '/^$/d' | sort) <(sort -u bindings)
    for binding in $expected; do
        [[ ${binding%:*} == "$bad_id" || ! -e disabled-${binding%:*} ]]
    done
    [[ $target == linux-single || $(<display-actions) != *--same-as* ]]
}

verify linux-single mirror '11:4:1:MOUSE 10:3:1 32:27:5' '10:eDP-1'
[[ ! -e disabled-11 && -e disabled-32 ]]
verify linux-single extended '11:4:1:MOUSE 10:3:1 19:16:6' '10:eDP-1'
[[ ! -e disabled-11 && -e disabled-19 ]]
verify linux-single one '41:9:10' '' 1
[[ -e disabled-41 ]]
verify linux-single one '41:9:1.2' '' 1
verify legacy one '21:18:1 11:4:1:MOUSE' '21:eDP-1'
verify linux-three three '15:8:6 14:7:5' '15:eDP-1 14:HDMI-1'
verify linux-three three '15:8:6 14:7:5 9:12:5' '15:eDP-1' 1
[[ -e disabled-14 && -e disabled-9 ]]
verify legacy three '42:9:5 9:23:6' '9:eDP-1 42:HDMI-1'
bash start.sh
[[ ! -s display-actions ]]
echo yzapp-three-screen >app/resources/linux/three-screen-product
bash start.sh
grep -q -- '--right-of eDP-1' display-actions
rm app/resources/linux/three-screen-product
verify legacy three '21:18:1 9:23:6' '' 1
verify linux-three three '17:9:7 14:8:5 15:7:6' '17:DP-1 14:HDMI-1 15:eDP-1'
[[ ! -s display-actions ]]
# 实际开机路径要执行扩展布局，仅下屏顺时针旋转 90°，三块屏都按新桌面映射。
: >bindings
bash start.sh
[[ $(<launched) == yzapp ]]
grep -q -- '--output HDMI-1 .*--right-of eDP-1 .*--output DP-1 --preferred --rotate right --right-of HDMI-1' display-actions
[[ $(<display-actions) != *--same-as* ]]
grep -q 'current 5040 x 1920' monitors
grep -q '^DP-1 connected 1200x1920+3840+0 right (' monitors
diff -u <(printf '%s\n' 14:HDMI-1 15:eDP-1 17:DP-1) <(sort -u bindings)
[[ ! -e disabled-14 && ! -e disabled-15 && ! -e disabled-17 ]]
# 下屏映射范围正确但未旋转时，仅隔离 USB 7。矩阵恢复后应自动重新启用。
touch missing-touch-rotation
rc=0; bash start.sh --bind-touch || rc=$?
[[ $rc == 1 && -e disabled-17 && ! -e disabled-14 && ! -e disabled-15 ]]
rm missing-touch-rotation
bash start.sh --bind-touch
[[ ! -e disabled-17 ]]
# 如果没有真正展开，禁止右屏和主屏同时映射到同一区域。
sed -i 's/1920x1080+1920+0/1920x1080+0+0/' monitors
rc=0; bash start.sh --bind-touch || rc=$?
[[ $rc == 1 && -e disabled-14 && ! -e disabled-15 ]]
sed -i '/^HDMI-1/s/1920x1080+0+0/1920x1080+1920+0/' monitors
bash start.sh --bind-touch
[[ ! -e disabled-14 ]]
# map-to-output 返回成功，但设备 14 的矩阵仍指向整张桌面。
verify linux-three three '15:8:6 14:7:5' '15:eDP-1 14:HDMI-1' 1 14
[[ -e disabled-14 ]]
verify linux-three one '35:7:5 37:8:6' '37:eDP-1' 1
[[ -e disabled-35 ]]

verify linux-single mirror '10:3:1' '10:eDP-1'
sed -i 's/^DP-1 connected .*/DP-1 connected (normal left inverted right x axis y axis)/' monitors
bash start.sh
grep -q -- '--output DP-1 --mode 1920x1080 --same-as eDP-1' display-actions
[[ $(<display-actions) != *--rotate* ]]
: >display-actions
sed -i '/^DP-1/,$s/1920x1080/1920x1200/g' monitors
bash start.sh
[[ ! -s display-actions ]]

# 对照正常开机和兼容旧界面的启动清单，两个子程序只能由 yzapp 自己启动。
verify linux-single one '10:3:1' '10:eDP-1'
: >bindings
touch fail-once wait-for-touch
bash start.sh
[[ $(<bindings) == '10:eDP-1' && ! -e fail-once ]]
rm wait-for-touch
[[ $(<launched) == yzapp ]]
: >launched
YZ_START_LEGACY_WINDOWS=1 bash start.sh
diff -u <(printf '%s\n' yzapp configWindow OperateWindow | sort) <(sort launched)
: >launched
YZ_START_BACKCTRL=1 bash start.sh
diff -u <(printf '%s\n' backctrl yzapp | sort) <(sort launched)
: >launched
YZ_START_LEGACY_WINDOWS=1 YZ_START_BACKCTRL=1 bash start.sh
diff -u <(printf '%s\n' backctrl yzapp configWindow OperateWindow | sort) <(sort launched)
touch test-reconnect
bash start.sh
[[ $(<mapped-27) == eDP-1 ]]
[[ ! -s errors ]]
echo 'PASS yzStartApps'
