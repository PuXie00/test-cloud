"""非强制就近。单文件接口，Python 3.10+，仅使用标准库。
调用 calculate(data) 返回字典。命令行传 - 从标准输入读取 UTF-8 JSON，也可传入 JSON 路径。
无参数时读取同目录的 算法参数.json。只输出结果，不改输入。异常写入标准错误并返回退出码 1。
输入含 command、settings、models、runtime.models。模型用上位机转换后的业务类型 2、3、4、7、9。
用 model_id 唯一匹配设备，按 plc_id 和 model_id 对应实时反馈。调用前核实反馈新鲜且已停稳。
从 motionParams.h/p/y 的 minAngle、maxAngle 提供真实 min_position_HPY、max_position_HPY。
禁用轴的上下限均填实时位置，旋转周期按虚轴行程计算。多模型独立循环需保留各自的真实首末帧。
系数单位由 settings.forced_coefficient_time_unit_ms 指定。
command.trajectory_run 为 false。多级升降传入 AdjustDistance、nSections、deceleration_ratio。
只有 status 为 planned 才允许进入准备流程。infeasible 表示无可执行方案，禁止下发 Ready。
一次下发 entry_moves，等待 entry_lead_ms 毫秒，按 selected_curve_time_ms 接回原动作表。
pos 为 Move 的停车目标，join_HPY 为交接位置。按 axisIndex 配对并按上位机配置屏蔽禁用轴。
"""
import json
import sys
from bisect import bisect_left, bisect_right
from fractions import Fraction
from heapq import merge
from math import ceil, copysign, floor, fsum, inf, isclose, isfinite, lcm, remainder, sqrt, ulp
from pathlib import Path

MATCH_VELOCITY = 0.05  # 协议速度分辨率0.1，接入及后续速度的最大允许误差

def read_input(parameter_path=None):
    """读取非强制就近参数，默认使用脚本同目录的算法参数.json"""
    input_path = Path(parameter_path) if parameter_path is not None else Path(__file__).with_name("算法参数.json")
    with input_path.open("r", encoding="utf-8-sig") as file:
        data = json.load(file)
    if not isinstance(data, dict):
        raise ValueError("输入JSON顶层必须是对象")
    return data

def prepare_axes(model):
    """只在字段缺失时使用后备配置，显式空列表不能默认启用全部虚轴"""
    return model.get("prepare_axes", model.get("follow_axes", model.get("active_axes", "HPY")))

def read_current_positions(models, runtime, velocity_tolerance=1e-6):
    """检查参与接入的模型是否停稳，返回 {(PLC编号, 模型ID): [H, P, Y]}"""
    if not isfinite(velocity_tolerance) or not 0 <= velocity_tolerance <= MATCH_VELOCITY:
        raise ValueError("停稳速度容差必须在0到0.05之间")
    # 按PLC编号和模型ID建立实时反馈索引
    states = {}
    for state in runtime["models"]:
        key = (str(state["plc_id"]), state["model_id"])
        if key in states:
            raise ValueError(f"模型{key}的实时反馈重复")
        states[key] = state
    # 按动作中的模型逐个匹配当前位置
    current_positions = {}
    for model in models:
        key = (str(model["plc_id"]), model["model_id"])
        axes = prepare_axes(model)
        if not isinstance(axes, (str, list, tuple)) or not axes or any(axis not in ("H", "P", "Y") for axis in axes):
            raise ValueError(f"模型{key}必须明确指定有效的准备轴H、P或Y")
        if key in current_positions:
            raise ValueError(f"模型{key}的配置重复")
        if key not in states:
            raise ValueError(f"模型{key}缺少实时反馈")
        for name in ("min_position_HPY", "max_position_HPY"):
            values = model.get(name)
            if not isinstance(values, list) or len(values) != 3 or not all(type(v) in (int, float) and isfinite(v) for v in values):
                raise ValueError(f"模型{key}的{name}必须包含三个有效数值")
        if any(lo > hi for lo, hi in zip(model["min_position_HPY"], model["max_position_HPY"])):
            raise ValueError(f"模型{key}行程上下限颠倒")
        state = states[key]
        position = state.get("position_HPY")
        velocity = state.get("velocity_HPY")
        for name, values in (("位置", position), ("速度", velocity)):
            if not isinstance(values, list) or len(values) != 3 or not all(type(v) in (int, float) and isfinite(v) for v in values):
                raise ValueError(f"模型{key}的反馈{name}必须包含三个有效数值")
        if state.get("standstill") is not True or any(abs(v) > velocity_tolerance for v in velocity):
            raise ValueError(f"模型{key}尚未停稳，无法计算就近接入")
        current_positions[key] = position.copy()
    return current_positions

def prepare_curve(segments):
    """整理单个模型的系数阶段，建立起始时间索引，保留原始动作段不变"""
    pieces = []
    for segment in segments:
        for p in segment.get("coefficient_segments", [segment]):
            start, end = p["start_frame"], p["end_frame"]
            if not isfinite(start) or not isfinite(end) or start >= end:
                raise ValueError("系数阶段的起止时间无效")
            # 非强制轨迹使用恒加速度方程，省略的系数按零处理
            for k in "abcdef":
                values = p.get(k, (0, 0, 0))
                if not isinstance(values, (list, tuple)) or len(values) != 3 or not all(type(v) in (int, float) and isfinite(v) for v in values):
                    raise ValueError(f"系数{k}必须包含三个有效数值")
                if k in "def" and any(abs(v) > 1e-12 for v in values):
                    raise ValueError("非强制轨迹的d、e、f系数必须为0")
            if "a" not in p:
                raise ValueError("系数阶段缺少起始位置a")
            pieces.append((start, end, p["a"], p.get("b", (0, 0, 0)), p.get("c", (0, 0, 0))))
    if not pieces:
        raise ValueError("模型缺少运动阶段")
    pieces.sort(key=lambda p: p[0])
    if any(right[0] < left[1] for left, right in zip(pieces, pieces[1:])):
        raise ValueError("系数阶段时间重叠")
    return [p[0] for p in pieces], pieces

def model_clock(model, reverse, loop_count):
    """返回单轮首末帧和模型在公共时钟上的起止时间，循环次数0表示无限循环"""
    first = min(s["start_frame"] for s in model["segments"])
    last = max(s["end_frame"] for s in model["segments"])
    if not isfinite(first) or not isfinite(last) or last <= first:
        raise ValueError("模型循环周期无效")
    if loop_count == 1:
        return first, last, first, last
    duration = (last - first) * loop_count if loop_count else inf
    return (first, last, last - duration, last) if reverse else (first, last, first, first + duration)

def model_frame(clock, frame_ms, reverse=False):
    """把公共帧换成模型原始表内的帧，正向接缝取首帧，反向接缝取末帧"""
    first, last, begin, end = clock
    eps = 8 * ulp(max(abs(frame_ms), abs(first), abs(last)))
    if frame_ms <= begin + eps:
        return first
    if frame_ms >= end - eps:
        return last
    if first + eps < frame_ms < last - eps:
        return frame_ms
    period = last - first
    offset = (frame_ms - first) % period
    if min(offset, period - offset) <= eps:
        return last if reverse else first
    return first + offset

def align_frame(local, nodes, frame_ms):
    """消除多轮小数时间换算后落在分段点两侧的浮点误差"""
    if type(local) is int:
        return local
    index = bisect_left(nodes, local)
    eps = 8 * ulp(max(abs(frame_ms), abs(local), abs(nodes[-1])))
    if index < len(nodes) and abs(nodes[index] - local) <= eps:
        return nodes[index]
    if index and abs(nodes[index - 1] - local) <= eps:
        return nodes[index - 1]
    return local

def search_ranges(models, curves, clocks, reference, reverse, step, max_skip):
    """按需计算包含停止帧的公共动作段，然后沿运行方向逐段搜索"""
    begin = min(clock[2] for clock in clocks.values())
    end = max(clock[3] for clock in clocks.values())
    reference = min(end, max(begin, reference))
    # 只使用运动模型的顶层动作段分界，不把内部加减速阶段当成动作段
    active = []
    for model in models:
        key = (str(model["plc_id"]), model["model_id"])
        axes = prepare_axes(model)
        indices = [i for i, axis in enumerate("HPY") if axis in axes]
        if any(b[i] or c[i] for _, _, _, b, c in curves[key][1] for i in indices):
            nodes = sorted({s[k] for s in model["segments"] for k in ("start_frame", "end_frame")})
            active.append((clocks[key], nodes))
    if not active:
        yield reference, reference
        return
    # 无跳过上限且无限循环时，所有模型启动后只需搜索一个共同重复周期
    if max_skip is None and (not isfinite(begin) or not isfinite(end)):
        periods = [Fraction(str(clock[1] - clock[0])).numerator for clock in clocks.values()]
        repeat = lcm(step, *periods)
        ready = min(c[1] for c in clocks.values()) if reverse else max(c[0] for c in clocks.values())
        max_skip = repeat + max(0, reference - ready if reverse else ready - reference)
    lower, upper = begin, end
    if max_skip is not None:
        if reverse:
            lower = max(begin, ceil((reference - max_skip) / step) * step)
        else:
            upper = min(end, floor((reference + max_skip) / step) * step)
    cursor = reference
    while True:
        left, right = begin, end
        # 公共边界处正向选右段、反向选左段，动作最外侧取唯一相邻段
        take_left = cursor == end or (reverse and cursor != begin)
        for clock, nodes in active:
            first, last, start, stop = clock
            if cursor < start or (take_left and cursor == start):
                right = min(right, start)
            elif cursor > stop or (not take_left and cursor == stop):
                left = max(left, stop)
            else:
                local = align_frame(model_frame(clock, cursor, take_left), nodes, cursor)
                index = (bisect_left if take_left else bisect_right)(nodes, local)
                offset = cursor - local
                left = max(left, offset + nodes[index - 1])
                right = min(right, offset + nodes[index])
        if max(left, lower) <= min(right, upper):
            yield max(left, lower), min(right, upper)
        if (reverse and left <= lower) or (not reverse and right >= upper):
            return
        following = left if reverse else right
        if following == cursor:
            return
        cursor = following

def calculate_curve_state(curve, frame_ms, time_unit_ms, reverse=False, clock=None):
    """输入单模型曲线索引、原曲线帧和系数时间单位（ms）、方向，返回HPY位置和有符号速度（每秒）"""
    if not isfinite(frame_ms) or not isfinite(time_unit_ms) or time_unit_ms <= 0:
        raise ValueError("时间帧必须有效，系数时间单位必须大于0")
    starts, pieces = curve
    holding = False
    if clock is not None:
        holding = frame_ms < clock[2] or frame_ms > clock[3]
        frame_ms = align_frame(model_frame(clock, frame_ms, reverse), starts, frame_ms)
    # 公共边界处正向取右段，反向取左段
    index = max(0, bisect_right(starts, frame_ms) - 1)
    if reverse and index > 0 and frame_ms == starts[index] == pieces[index - 1][1]:
        index -= 1
    start, end, a, b, c = pieces[index]
    # 以当前系数阶段的起点为时间原点
    t = (max(start, min(frame_ms, end)) - start) / time_unit_ms
    position = [a[i] + t * (b[i] + c[i] * t) for i in range(3)]
    # 单轮开始前、结束后及段间空档保持端点位置
    if holding or frame_ms < start or frame_ms > end:
        return position, [0.0, 0.0, 0.0]
    scale = (-1000 if reverse else 1000) / time_unit_ms
    velocity = [(b[i] + 2 * c[i] * t) * scale for i in range(3)]
    return position, velocity

def calculate_axis_entry_time(delta_pos, target_vel, max_vel, max_acc, max_dec, velocity_tolerance=1e-6):
    """输入有符号位移、接入速度和速度、加减速度上限，返回能否接入、最短和最长准备时间（ms）"""
    if not all(isfinite(v) for v in (delta_pos, target_vel, max_vel, max_acc, max_dec, velocity_tolerance)):
        raise ValueError("单轴接入参数必须为有限数值")
    if min(max_vel, max_acc, max_dec, velocity_tolerance) < 0:
        raise ValueError("速度、加减速度上限和速度容差不能为负数")
    distance = abs(delta_pos)
    vel = 0.0 if abs(target_vel) <= velocity_tolerance else abs(target_vel)
    # 已到位且接入速度为零，可以原地等待
    if distance == 0 and vel == 0:
        return True, 0.0, inf
    # 从静止立即起步，接入前不允许反向
    if min(max_vel, max_acc, max_dec) == 0 or (vel > 0 and delta_pos * target_vel <= 0):
        return False, None, None
    if vel > max_vel and not isclose(vel, max_vel, rel_tol=1e-12):
        return False, None, None
    # 判断可用距离是否足够加速到接入速度
    vel = min(vel, max_vel)
    min_distance = vel * vel / (2 * max_acc)
    if distance < min_distance and not isclose(distance, min_distance, rel_tol=1e-12, abs_tol=1e-12):
        return False, None, None
    # 剩余距离可用于继续加速、匀速和减速到接入速度
    extra_distance = max(0.0, distance - min_distance)
    factor = 1 / max_acc + 1 / max_dec
    peak_vel = min(max_vel, sqrt(vel * vel + 2 * extra_distance / factor))
    acc_time = peak_vel / max_acc
    dec_time = (peak_vel - vel) / max_dec
    cruise_distance = max(0.0, distance - peak_vel * acc_time / 2 - (peak_vel + vel) * dec_time / 2)
    min_time_ms = (acc_time + cruise_distance / peak_vel + dec_time) * 1000
    # 带速接入时全程匀加速耗时最长，零速接入时允许提前停稳等待
    max_time_ms = max(min_time_ms, 2000 * distance / vel) if vel else inf
    return True, min_time_ms, max_time_ms

def axis_period(model, i):
    """无极旋转H轴和普通多点摆Y轴用虚轴行程作为周期"""
    if (model["model_type"], i) not in ((4, 0), (7, 2)):
        return None
    period = model["max_position_HPY"][i] - model["min_position_HPY"][i]
    # 上位机将禁用轴的上下限都设为反馈位置，只有该情形允许零行程
    if period == 0 and "HPY"[i] not in prepare_axes(model):
        return None
    if not isfinite(period) or period <= 0:
        raise ValueError(f"模型{model['model_id']}的{'HPY'[i]}轴周期无效")
    return period

def axis_delta(delta, period):
    """旋转轴取有符号最短位移，半周期等距时优先正向"""
    if period is None:
        return delta
    delta = remainder(delta, period)
    return period / 2 if delta == -period / 2 else delta

def check_frame_entry(models, curves, current_positions, frame_ms, time_unit_ms, reverse=False, velocity_tolerance=1e-6, distances=None, clocks=None, states=None, *, check_delayed_start=False):
    """检查指定帧，返回能否同时接入、公共最短准备时间和公共最长准备时间（ms）"""
    if not models:
        raise ValueError("模型列表不能为空")
    common_min_ms, common_max_ms = 0.0, inf
    for model in models:
        key = (str(model["plc_id"]), model["model_id"])
        current_pos = current_positions[key]
        clock = clocks[key] if clocks else None
        # 指定帧时，延迟启动的模型要先停稳等待，检查其真正起步时能否从零速启动
        waiting = check_delayed_start and clock is not None and (frame_ms > clock[3] if reverse else frame_ms < clock[2])
        local_frame = clock[1 if reverse else 0] if waiting else frame_ms
        target_pos, target_vel = calculate_curve_state(curves[key], local_frame, time_unit_ms, reverse, clock)
        if states is not None:
            states.append((target_pos, target_vel))
        # 逐个检查参与准备运动的虚轴
        axes = prepare_axes(model)
        max_vel = model["max_velocity_HPY"]
        max_acc = model["max_acceleration_HPY"]
        max_dec = model.get("max_deceleration_HPY", max_acc)
        for i, axis in enumerate("HPY"):
            if axis not in axes:
                continue
            if waiting:
                if abs(target_vel[i]) > velocity_tolerance:
                    return False, None, None
                target_vel[i] = 0.0
            delta_pos = axis_delta(target_pos[i] - current_pos[i], axis_period(model, i))
            can_enter, min_ms, max_ms = calculate_axis_entry_time(delta_pos, target_vel[i], max_vel[i], max_acc[i], max_dec[i], velocity_tolerance)
            if not can_enter:
                return False, None, None
            # 搜索时用最大速度折算位移，便于比较线性轴和旋转轴
            if distances is not None:
                distances.append(abs(delta_pos) / max_vel[i] if max_vel[i] else 0.0)
            # 每算完一个轴就缩小公共时间范围，区间没有交集时立即退出
            common_min_ms = max(common_min_ms, min_ms)
            common_max_ms = min(common_max_ms, max_ms)
            if common_min_ms > common_max_ms and not isclose(common_min_ms, common_max_ms, rel_tol=1e-12, abs_tol=1e-9):
                return False, None, None
    # 消除上下限相等时浮点计算产生的微小差值
    return True, common_min_ms, max(common_min_ms, common_max_ms)

def trim_frame_grid(models, curves, current_positions, clocks, frames, time_unit_ms, reverse, tolerance):
    """按加速距离和匀速段公共时间窗缩小范围，返回剩余帧、距离是否递增、是否全匀速或静止"""
    if len(frames) < 2:
        return frames, False, False
    span = abs(frames[-1] - frames[0]) / 1000
    earliest, waiting, time_guard = 0.0, 0.0, 1e-8
    constant = True
    rolling = []
    for model in models:
        key = (str(model["plc_id"]), model["model_id"])
        clock = clocks[key] if clocks else None
        pos, vel = calculate_curve_state(curves[key], frames[0], time_unit_ms, reverse, clock)
        _, final_vel = calculate_curve_state(curves[key], frames[-1], time_unit_ms, reverse, clock)
        axes = prepare_axes(model)
        for i, axis in enumerate("HPY"):
            if axis not in axes:
                continue
            speed, last_speed = abs(vel[i]), abs(final_vel[i])
            period = axis_period(model, i)
            delta = axis_delta(pos[i] - current_positions[key][i], period)
            cap = model["max_velocity_HPY"][i]
            acc = model["max_acceleration_HPY"][i]
            dec = model.get("max_deceleration_HPY", model["max_acceleration_HPY"])[i]
            # 原表中静止的轴可能需要先从当前位置移过去，停稳后可以等待
            if speed == last_speed == 0:
                if constant and delta:
                    ok, min_ms, _ = calculate_axis_entry_time(delta, 0.0, cap, acc, dec, tolerance)
                    if not ok:
                        return frames, False, False
                    waiting = max(waiting, min_ms / 1000)
                continue
            # 速度换向或旋转最短路切换时，保留原网格逐帧检查
            if min(speed, last_speed) <= tolerance or vel[i] * final_vel[i] < 0 or acc <= 0:
                return frames, False, False
            travel = (speed + last_speed) * span / 2
            signed_distance = copysign(1.0, vel[i]) * delta
            if period and max(abs(delta), abs(signed_distance + travel)) >= period / 2 - 1e-9:
                return frames, False, False
            # 用最低速度算必需距离，再用最高速度算最早可能到达的时间
            needed = min(speed, last_speed) ** 2 / (2 * acc)
            guard = max(1e-12, needed * 1e-12, 8 * ulp(max(abs(pos[i]), abs(current_positions[key][i]), travel)))
            earliest = max(earliest, (needed - guard - signed_distance) / max(speed, last_speed))
            constant = constant and speed == last_speed and speed <= cap and dec > 0
            if constant:
                rolling.append((2 * signed_distance / speed, speed, cap, 1 / acc + 1 / dec, dec))
                time_guard = max(time_guard, 2 * guard / speed)
    # 网格内走过t秒后，各匀速轴的最长准备时间都是 c + 2t，公共上限为 h + 2t
    if constant and rolling:
        h = min(row[0] for row in rolling)
        for c, speed, cap, factor, dec in rolling:
            # 反解最短准备时间等于公共上限的临界点，先试三角形，再处理限速梯形
            gap = c - h
            b = speed * factor
            z = (b + sqrt(b * b + 4 * b * gap)) / 2
            if z > cap * factor:
                z = (speed * gap + cap * cap * factor) / (2 * cap - speed)
            waiting = max(waiting, z - speed / dec)
        # 保留临界帧，实际可行性仍由公共时间检查及量化后的 Move 回放判断
        time_guard = max(time_guard, 1e-11 * max(abs(h), waiting, span))
        earliest = max(earliest, (waiting - h) / 2 - time_guard)
    skip = ceil(earliest * 1000 / abs(frames.step))
    return frames[skip:], True, constant

def candidate_grids(curves, clocks, start_ms, end_ms, step, reverse):
    """按当前搜索范围展开各模型的系数边界，接缝和非整步长边界单独检查"""
    boundaries = {start_ms, end_ms}
    for key, (_, pieces) in curves.items():
        first, last, begin, end = clocks[key] if clocks else (pieces[0][0], pieces[-1][1], pieces[0][0], pieces[-1][1])
        left, right = max(start_ms, begin), min(end_ms, end)
        if left > right:
            continue
        period = last - first
        # 同一接缝只用首帧生成一次，单轮末帧保留输入的原始数值
        nodes = {t for p in pieces for t in p[:2]} | {first}
        if start_ms < end < end_ms:
            boundaries.add(end)
        for node in nodes - {last}:
            for k in range(ceil((left - node) / period), floor((right - node) / period) + 1):
                point = node + k * period
                if start_ms < point < end_ms and begin <= point < end:
                    boundaries.add(point)
    points = sorted(boundaries, reverse=reverse)
    for index, first in enumerate(points):
        yield (first,)
        if index + 1 == len(points):
            break
        last = points[index + 1]
        if reverse:
            frames = range((ceil(first / step) - 1) * step, floor(last), -step)
        else:
            frames = range((floor(first / step) + 1) * step, ceil(last), step)
        if frames:
            yield frames

def search_window(models, curves, current_positions, start_ms, end_ms, time_unit_ms, reverse, settings, clocks=None, verify_move=False):
    """搜索可继续运行的公共帧，排除全部模型均已结束的终点"""
    step = settings.get("nonforced_frame_step_ms", 1)
    if type(step) is not int or step <= 0:
        raise ValueError("非强制搜索步长必须为正整数")
    tolerance = settings.get("entry_velocity_tolerance", 1e-6)
    # 按所有模型执行完最后一轮的时刻判断终点。无限循环和中间接缝仍可接入
    if clocks:
        terminal = min(c[2] for c in clocks.values()) if reverse else max(c[3] for c in clocks.values())
    else:
        terminal = min(c[0][0] for c in curves.values()) if reverse else max(c[1][-1][1] for c in curves.values())
    if isfinite(terminal):
        terminal += (8 if reverse else -8) * ulp(terminal)
    best_score, best = (inf, inf), (None, None, None, None)
    def check(frame, distances=None, states=None):
        return check_frame_entry(models, curves, current_positions, frame, time_unit_ms, reverse, tolerance, distances, clocks, states)
    for frames in candidate_grids(curves, clocks, start_ms, end_ms, step, reverse):
        frames, monotone, constant = trim_frame_grid(models, curves, current_positions, clocks, frames, time_unit_ms, reverse, tolerance)
        index = 0
        while index < len(frames):
            frame = frames[index]
            # 候选帧按运行方向排列，到达全局终点时直接返回之前找到的方案
            if (reverse and frame <= terminal) or (not reverse and frame >= terminal):
                return best
            index += 1
            distances = []
            states = [] if verify_move else None
            can_enter, low, high = check(frame, distances, states)
            if not can_enter:
                # 只在匀速段二分连续时间窗的交集，变速段及量化回放不做二分
                if constant and index == 1 and len(frames) > 2:
                    left, right = 0, len(frames) - 1
                    if not check(frames[right])[0]:
                        break
                    while right - left > 1:
                        mid = (left + right) // 2
                        if check(frames[mid])[0]:
                            right = mid
                        else:
                            left = mid
                    index = right
                continue
            score = max(distances), fsum(distances)
            if score >= best_score:
                if monotone:
                    break
                continue
            plan = None
            if verify_move:
                # 单次Move不满足时继续找下一帧，不能在计时结束后补发指令
                plan = build_entry_plan(models, curves, current_positions, frame, low, high, time_unit_ms, reverse, settings, clocks, states)
                if plan is None:
                    continue
            best_score, best = score, (frame, low, high, plan)
            if score[0] == 0:
                return best
            if monotone:
                break
    return best

def trim_acceleration_grid(models, curves, current_positions, clocks, frames, time_unit_ms, reverse, settings):
    """在不换向的恒加速度区间中，跳过加速距离不足或单次Move无法续跑的前缀"""
    if len(frames) < 3:
        return frames
    span = abs(frames[-1] - frames[0]) / 1000
    pos_tol = settings.get("entry_position_tolerance", 0.05) + 1e-9
    vel_tol = MATCH_VELOCITY + 1e-9
    margin = 2 * MATCH_VELOCITY + 1e-8
    skip = 0.0
    for model in models:
        key = (str(model["plc_id"]), model["model_id"])
        pos, vel = calculate_curve_state(curves[key], frames[0], time_unit_ms, reverse, clocks[key])
        _, end_vel = calculate_curve_state(curves[key], frames[-1], time_unit_ms, reverse, clocks[key])
        active = prepare_axes(model)
        for i, axis in enumerate("HPY"):
            if axis not in active or vel[i] == end_vel[i]:
                continue
            v0, v1 = abs(vel[i]), abs(end_vel[i])
            acc = (v1 - v0) / span
            limit = model["max_acceleration_HPY"][i]
            d0 = copysign(1, vel[i]) * axis_delta(pos[i] - current_positions[key][i], axis_period(model, i))
            travel = (v0 + v1) * span / 2
            # 沿运动方向走过x后，可用加速距离为 d0 - v0²/(2A) + (1-a/A)·x
            missing = v0 * v0 / (2 * limit) - d0
            guard = 1e-9 * max(1, abs(d0), travel, abs(missing)) + 32 * ulp(pos[i])
            if missing > guard:
                if limit <= acc or (1 - acc / limit) * travel < missing - guard:
                    return frames[:0]
                x = (missing - guard) / (1 - acc / limit)
                skip = max(skip, 2 * x / (v0 + sqrt(max(0, v0 * v0 + 2 * acc * x))))
            # 多级升降可能经过内部段点，仍逐帧交给原Move校验
            if v1 - v0 <= margin or model["model_type"] == 3:
                continue
            # 恒加速段内 2ad-v² 不变。把单次Move的速度、位置误差放宽到整段最大值
            distance = max(0.0, d0 + travel) + pos_tol + guard
            gap = abs(2 * acc * d0 - v0 * v0) - 2 * acc * (pos_tol + guard) - vel_tol * (2 * v1 + vel_tol)
            gap -= 1e-9 * max(1, v1 * v1, 2 * acc * distance)
            if gap > 0:
                # 对应 prepare_axis_move 的增速余量检查，临界帧留给原校验
                skip = max(skip, span - margin / acc - 2 * distance * margin / gap)
    return frames[max(0, floor(skip * 1000 / abs(frames.step))):]

def cruise_ranges(models, curves, current_positions, clocks, frames, time_unit_ms, reverse, settings, states, low, high):
    """匀速轴的首个候选试算失败后，按0.1加速度档位筛掉没有公共准备时间的区间"""
    if not settings.get("entry_quantize_protocol", True):
        yield frames[1:]
        return
    tolerance = settings.get("entry_velocity_tolerance", 1e-6)
    # 以首候选帧为时间原点。实际准备时间减去帧偏移后，匀速时各档的中心为 d/v + v/(2a)
    axes, preferred, last_move = [], -inf, True
    # 速度误差在加速末尾或减速开头产生的额外位移，按最低加减速度0.1放宽
    slack = settings.get("entry_position_tolerance", 0.05) + (MATCH_VELOCITY + 1e-9) ** 2 / 0.2 + 1e-8
    for model, (pos, vel) in zip(models, states):
        key = (str(model["plc_id"]), model["model_id"])
        clock = clocks[key]
        left = ((frames[0] - clock[2]) if reverse else (clock[3] - frames[0])) / 1000
        active = prepare_axes(model)
        for i, axis in enumerate("HPY"):
            if axis not in active:
                continue
            speed = abs(vel[i])
            current = current_positions[key][i]
            period = axis_period(model, i)
            distance = abs(axis_delta(pos[i] - current, period))
            if speed == 0:
                if distance or current != round(current, 1):
                    last_move = False
                continue
            path = axis_follow_path(curves[key], frames[0], time_unit_ms, reverse, i, pos[i], vel[i], period, tolerance, clock)
            if not path or speed <= tolerance:
                yield frames[1:]
                return
            # 只有匀速或减速时，扣除帧偏移后的最短时间不增，最长时间和中点不减
            dec = (speed - path[1][2]) / path[1][0]
            limit = model.get("max_deceleration_HPY", model["max_acceleration_HPY"])[i]
            if dec < 0 or dec > limit + 1e-10:
                yield frames[1:]
                return
            if model["model_type"] == 3:
                last_move = False
                continue
            if dec == 0 and speed == round(speed, 1) and max(p[2] for p in path) <= speed + 1e-9:
                cap = min(65535, floor(model["max_acceleration_HPY"][i] * 10 + 1e-10))
                if cap < 1:
                    return
                axes.append((distance / speed, 5 * speed, slack / speed, cap))
            else:
                # 减速轴可能补试量化后的停车时间，不能只按原来的四个候选时间剪枝
                last_move = False
            if period or left > path[-1][0] + 1e-10 or path[-1][2] > 1e-9:
                last_move = False
            if last_move:
                goal = pos[i] + copysign(path[-1][1], vel[i])
                brake = path[-2][2] / (path[-1][0] - path[-2][0])
                if any(abs(abs(remainder(value * 10, 1.0)) - 0.5) < 1e-6 for value in (goal, brake)):
                    last_move = False
                    continue
                move = prepare_axis_move(model, i, current, pos[i], vel[i], path, settings, left)
                if not move or move[2] <= 0:
                    last_move = False
                else:
                    preferred = max(preferred, move[2])
    if len(axes) < 2:
        yield frames[1:]
        return
    # 只保守排除。每次跳到某个轴的下一个允许时间窗，靠近边界或迭代较多时交还原算法
    guard = 1.0 / (1000 * 10 ** settings.get("entry_send_time_decimals", 3)) + 1e-8
    def possible(lo, hi):
        lo, hi = lo - guard, hi + guard
        for _ in range(128):
            for offset, factor, half, cap in axes:
                gap = lo - offset - half
                n = min(cap, floor(factor / gap + 1e-8)) if gap > 0 else cap
                if n <= 0:
                    return False
                earliest = offset + factor / n - half
                if earliest > hi:
                    return False
                if earliest > lo + 1e-10:
                    lo = earliest
                    break
            else:
                return True
        return True
    def bounds(index):
        # 以首个理论可行帧为原点，后续公共时间范围逐渐放宽
        frame = frames[index]
        ok, a, b = check_frame_entry(models, curves, current_positions, frame, time_unit_ms, reverse, tolerance, clocks=clocks)
        if not ok:
            return None
        offset = abs(frame - frames[0]) / 1000
        return a / 1000 - offset, b / 1000 - offset
    preferred_ok = last_move and possible(preferred, preferred)
    def visit(first, last, start, end):
        if start is None or end is None:
            yield frames[first:last + 1]
            return
        a, b = start
        c, d = end
        if not possible(c, d):
            return
        # 末条Move不需要给下一次起步留余量，首次成功前只会试首选、下限、上限和中点
        if last_move:
            if preferred_ok and a <= preferred <= b:
                yield frames[first:last + 1]
                return
            if not ((preferred_ok and c - guard <= preferred <= d + guard) or possible(c, a) or possible(b, d) or possible((a + b) / 2, (c + d) / 2)):
                return
        elif possible(a, b):
            yield frames[first:last + 1]
            return
        if last - first < 8:
            yield frames[first:last + 1]
            return
        mid = (first + last) // 2
        center = bounds(mid)
        yield from visit(first, mid, start, center)
        yield from visit(mid + 1, last, center, end)
    yield from visit(1, len(frames) - 1, (low / 1000, high / 1000), bounds(len(frames) - 1))

def search_whole_action(models, curves, current_positions, start_ms, end_ms, time_unit_ms, reverse, settings, clocks):
    """无停止参考时间时按距离合并各段候选，首个通过单次Move回放的公共帧即为结果"""
    step = settings.get("nonforced_frame_step_ms", 1)
    if type(step) is not int or step <= 0:
        raise ValueError("非强制搜索步长必须为正整数")
    tolerance = settings.get("entry_velocity_tolerance", 1e-6)
    terminal = min(c[2] for c in clocks.values()) if reverse else max(c[3] for c in clocks.values())
    if isfinite(terminal):
        terminal += (8 if reverse else -8) * ulp(terminal)
    def candidates(frames, constant, filter_times=True):
        # 同向接入的可行帧中，各轴距离沿运行方向只增不减
        index = 0
        while index < len(frames):
            frame = frames[index]
            distances, states = [], []
            ok, low, high = check_frame_entry(models, curves, current_positions, frame, time_unit_ms, reverse, tolerance, distances, clocks, states)
            if ok:
                yield (max(distances), fsum(distances), -frame if reverse else frame), frame, low, high, states
                if filter_times and len(frames) - index >= 32:
                    for group in cruise_ranges(models, curves, current_positions, clocks, frames[index:], time_unit_ms, reverse, settings, states, low, high):
                        yield from candidates(group, False, False)
                    return
            elif constant and index == 0 and len(frames) > 2:
                # 仅匀速段的理论时间交集可以二分，协议量化后的结果逐帧验证
                left, right = 0, len(frames) - 1
                if not check_frame_entry(models, curves, current_positions, frames[right], time_unit_ms, reverse, tolerance, clocks=clocks)[0]:
                    return
                while right - left > 1:
                    mid = (left + right) // 2
                    if check_frame_entry(models, curves, current_positions, frames[mid], time_unit_ms, reverse, tolerance, clocks=clocks)[0]:
                        right = mid
                    else:
                        left = mid
                index = right
                continue
            index += 1
    def sections(frames):
        frames, monotone, constant = trim_frame_grid(models, curves, current_positions, clocks, frames, time_unit_ms, reverse, tolerance)
        if not frames:
            return
        # 换向、旋转最短路切换时拆分，保留两侧及分界帧
        if len(frames) > 1 and not monotone:
            mid = len(frames) // 2
            yield from sections(frames[:mid])
            yield from sections(frames[mid:])
            return
        if not constant:
            frames = trim_acceleration_grid(models, curves, current_positions, clocks, frames, time_unit_ms, reverse, settings)
        if frames:
            yield candidates(frames, constant)
    # 运行起点已原地满足全部条件时无需展开其他周期
    first = end_ms if reverse else start_ms
    start = next(candidates((first,), False), None)
    if start and start[0][0] == 0:
        plan = build_entry_plan(models, curves, current_positions, first, start[2], start[3], time_unit_ms, reverse, settings, clocks, start[4])
        if plan is not None:
            return first, start[2], start[3], plan
    streams = [[start]] if start and start[0][0] else []
    grids = candidate_grids(curves, clocks, start_ms, end_ms, step, reverse)
    next(grids)  # 首帧已单独计算
    for frames in grids:
        if (reverse and frames[0] <= terminal) or (not reverse and frames[0] >= terminal):
            break
        if len(frames) > 1 and ((reverse and frames[-1] <= terminal) or (not reverse and frames[-1] >= terminal)):
            frames = frames[:-1]
        streams.extend(sections(frames))
    # 每段只保留一个待检候选，同分时优先运行方向上较早的帧
    for _, frame, low, high, states in merge(*streams, key=lambda row: row[0]):
        plan = build_entry_plan(models, curves, current_positions, frame, low, high, time_unit_ms, reverse, settings, clocks, states)
        if plan is not None:
            return frame, low, high, plan
    return None, None, None, None

def find_nearest_frame(models, curves, current_positions, start_ms, end_ms, time_unit_ms, reverse, settings, clocks=None):
    """只计算理论可达帧，实际下发须使用通过单次Move回放的entry_plan"""
    return search_window(models, curves, current_positions, start_ms, end_ms, time_unit_ms, reverse, settings, clocks)[:3]

def axis_follow_path(curve, frame_ms, time_unit_ms, reverse, i, join_pos, join_vel, period, tolerance, clock=None):
    """沿运行方向找到该轴下一次停车，返回各阶段结束时的秒数、累计距离和速度"""
    direction = -1 if reverse else 1
    sign = copysign(1, join_vel)
    path = [(0.0, 0.0, abs(join_vel))]
    starts, pieces = curve
    first = align_frame(model_frame(clock, frame_ms, reverse), starts, frame_ms) if clock else frame_ms
    index = (bisect_left if reverse else bisect_right)(starts, first) - 1
    # 从任意接入位置向前最多再走一个完整周期，防止无限循环找不到停车点
    crossed = False
    while 0 <= index < len(pieces):
        start, end, a, b, c = pieces[index]
        last = start if reverse else end
        if not start - 1e-8 <= first <= end + 1e-8:
            break
        u0 = (first - start) / time_unit_ms
        v0 = sign * direction * (b[i] + 2 * c[i] * u0) * 1000 / time_unit_ms
        if abs(v0 - path[-1][2]) > 1e-6:
            break
        u = (last - start) / time_unit_ms
        pos = a[i] + u * (b[i] + c[i] * u)
        vel = sign * direction * (b[i] + 2 * c[i] * u) * 1000 / time_unit_ms
        if vel < -tolerance:
            break
        t0, d0, v0 = path[-1]
        seconds = t0 + abs(last - first) / 1000
        distance = d0 + (v0 + vel) * (seconds - t0) / 2
        if seconds <= t0 or abs(axis_delta(pos - join_pos - sign * distance, period)) > 1e-6:
            break
        path.append((seconds, distance, max(0.0, vel)))
        if vel <= tolerance:
            return path
        index += direction
        first = last
        if not 0 <= index < len(pieces):
            # 带速跨接缝时继续查本模型下一轮，最终一轮不能再借用下一轮的减速段
            seam = frame_ms + direction * seconds * 1000
            if not clock or crossed or not clock[2] + 1e-8 < seam < clock[3] - 1e-8:
                break
            crossed = True
            first = clock[1] if reverse else clock[0]
            index = len(pieces) - 1 if reverse else 0
    return None

def move_profile(distance, vel, acc, dec, start_vel=0.0):
    """生成沿接入方向不折返的Move，返回加速结束、减速开始、停车时间和峰值速度"""
    if distance < start_vel * start_vel / (2 * dec) - 1e-9 or start_vel > vel + 1e-9:
        return None
    peak = min(vel, sqrt((2 * acc * dec * distance + dec * start_vel ** 2) / (acc + dec)))
    t1 = max(0.0, (peak - start_vel) / acc)
    cruise = max(0.0, distance - (start_vel + peak) * t1 / 2 - peak ** 2 / (2 * dec))
    t2 = t1 + (cruise / peak if peak else 0.0)
    return t1, t2, t2 + peak / dec, peak

def move_state(profile, distance, acc, dec, t, start_vel=0.0):
    """回放已编码的Move，返回经过t秒后的距离和速度"""
    t1, t2, stop, peak = profile
    if t < t1:
        return (start_vel + acc * t / 2) * t, start_vel + acc * t
    if t < t2:
        return (start_vel + peak) * t1 / 2 + peak * (t - t1), peak
    left = max(0.0, stop - t)
    return distance - dec * left * left / 2, dec * left

def stage_tail(model, current, goal, cap, acc, dec):
    """多级升降只下发一次最终目标，模拟PLC过内部段点，返回末段开始的时间、累计距离、速度"""
    geometry = model.get("geometry", {})
    def setting(name, default):
        if name in model and name in geometry and model[name] != geometry[name]:
            raise ValueError(f"多级升降{name}配置冲突")
        return model.get(name, geometry.get(name, default))
    points = setting("AdjustDistance", None)
    point_rows = setting("adjustDistanceList", None)
    if point_rows is not None:
        # 两种JSON均取工程单位mm，寄存器原始计数应由上位机先完成比例换算
        other = [p["adjustDistance"] for p in point_rows]
        if points is not None and list(points) != other:
            raise ValueError("多级升降两种段点配置不一致")
        points = other
    if points is None:
        points = []
    count = setting("nSections", len(points))
    if type(count) is not int or not 0 <= count <= min(10, len(points)):
        raise ValueError("多级升降内部段点数量无效")
    if not count:
        return 0.0, 0.0, 0.0
    points = points[:count]
    lower, upper = model["min_position_HPY"][0], model["max_position_HPY"][0]
    if any(not lower < p < upper for p in points) or any(a >= b for a, b in zip(points, points[1:])):
        raise ValueError("多级升降内部段点必须在行程内严格递增")
    ratio = setting("deceleration_ratio", setting("decelerationRatio", None))
    if ratio != setting("decelerationRatio", ratio):
        raise ValueError("多级升降两种过点速度比例不一致")
    if type(ratio) not in (int, float) or not 0 <= ratio <= 100:
        raise ValueError("多级升降过点速度比例必须为0到100")
    length = abs(goal - current)
    sign = copysign(1, goal - current)
    crossed = sorted(sign * (p - current) for p in points if min(current, goal) + 1e-6 < p < max(current, goal) - 1e-6)
    if not crossed or length < 1:
        return 0.0, 0.0, 0.0
    # 过点目标向前延伸一个制动距离，距最终目标不足1时PLC直接切回最终目标
    goals = [length]
    for x in crossed:
        speed = min(cap * ratio / 100, sqrt(2 * acc * x), sqrt(2 * dec * (length - x)))
        goals.append(min(length, x + speed * speed / (2 * dec)))
    time = done = v = 0.0
    for boundary in crossed:
        target = min(p for p in goals if p >= boundary - 1e-6)
        if target >= length - 1e-6:
            break
        x = min(boundary, length - 1)
        profile = move_profile(target - done, cap, acc, dec, v)
        if not profile or x > target + 1e-9 or x < done:
            return None
        t1, _, stop, peak = profile
        # 由过点时的距离反求时间，段点可以落在加速、匀速或减速阶段
        if x - done <= (v + peak) * t1 / 2:
            speed = sqrt(v * v + 2 * acc * (x - done))
            time += (speed - v) / acc
        elif target - x <= peak * peak / (2 * dec):
            speed = sqrt(max(0.0, 2 * dec * (target - x)))
            time += stop - speed / dec
        else:
            speed = peak
            time += t1 + (x - done - (v + peak) * t1 / 2) / peak
        done, v = x, speed
        if x >= length - 1:
            break
    return time, done, v

def follow_error(path, distance, profile, length, acc, dec, elapsed, start_vel, pos_tol):
    """比较接入到下一次停车的整段位置和速度，误差超限时立即返回无穷大"""
    if elapsed < -1e-10:
        return inf
    elapsed = max(0.0, elapsed)
    changes = [t - elapsed for t in profile[:3]]
    worst = 0.0
    for (t0, p0, w0), (t1, _, w1) in zip(path, path[1:]):
        a = (w1 - w0) / (t1 - t0)
        previous = None
        for t in (t0, *(s for s in changes if t0 < s < t1), t1):
            q, v = move_state(profile, length, acc, dec, elapsed + t, start_vel)
            dt = t - t0
            dq = q - distance - p0 - dt * (w0 + a * dt / 2)
            dv = v - w0 - a * dt
            if abs(dq) > pos_tol + 1e-9 or abs(dv) > MATCH_VELOCITY + 1e-9:
                return inf
            worst = max(worst, abs(dq), abs(dv))
            # 两条速度曲线相交时，位置差可能在两个分段点之间达到极值
            if previous and previous[2] * dv < 0:
                last, error, slope = previous
                peak_error = abs(error + (t - last) * slope ** 2 / (2 * (slope - dv)))
                if peak_error > pos_tol + 1e-9:
                    return inf
                worst = max(worst, peak_error)
            previous = t, dq, dv
    return worst

def prepare_axis_move(model, i, current, target, target_vel, path, settings, time_left=inf):
    """每帧每轴只准备一次。返回零速Move或带速求解函数、最短等待秒数、建议公共秒数"""
    quantized = settings.get("entry_quantize_protocol", True)
    pos_tol = settings.get("entry_position_tolerance", 0.05)
    period = axis_period(model, i)
    lower, upper = model["min_position_HPY"][i], model["max_position_HPY"][i]
    delta = axis_delta(target - current, period)
    sign, distance = copysign(1, delta), abs(delta)
    speed = abs(target_vel) if abs(target_vel) > settings.get("entry_velocity_tolerance", 1e-6) else 0.0
    if not period and not (lower <= current <= upper and lower <= target <= upper):
        return None
    if speed and (not path or delta * target_vel <= 0):
        return None
    def encode(x):
        return copysign(floor(abs(x) * 10 + 0.5 + 1e-10) / 10, x) if quantized else x
    def limit(x):
        return min(6553.5, floor(x * 10 + 1e-10) / 10) if quantized else x
    V = limit(model["max_velocity_HPY"][i])
    if i == 0 and model["model_type"] in (2, 3, 4) and "max_motor_velocity" in model:
        motor_limit = model["max_motor_velocity"]
        if not isfinite(motor_limit) or motor_limit <= 0:
            raise ValueError("实轴速度上限必须大于0")
        V = min(V, limit(motor_limit))
    A = limit(model["max_acceleration_HPY"][i])
    D = limit(model.get("max_deceleration_HPY", model["max_acceleration_HPY"])[i])
    # 接入帧不补发指令，准备Move必须直接指向原曲线的停车位置
    ideal_length = distance + (path[-1][1] if speed else 0.0)
    goal = encode(current + sign * ideal_length)
    if period:
        goal = encode(lower + (goal - lower) % period)
    length = sign * axis_delta(goal - current, period)
    if not lower <= goal <= upper or abs(length - ideal_length) > pos_tol + 1e-9:
        return None
    next_move = time_left > (path[-1][0] if speed else 0.0) + 1e-9
    if next_move and abs(length - ideal_length) > 1e-7:
        # 下一条原表动作从原停车位置起步，不能把量化造成的偏移带给后续动作
        return None
    if not speed and abs(length) < 1e-12:
        return (goal, V or 0.1, A or 0.1, D or 0.1), 0.0, 0.0
    if min(V, A, D) <= 0 or speed > V + 1e-9 or length < 0:
        return None
    staged = model["model_type"] == 3 and i == 0
    def motion(cap, acc, dec):
        tail = stage_tail(model, current, goal, cap, acc, dec) if staged else (0.0, 0.0, 0.0)
        if tail is None:
            return None
        shift, done, v = tail
        profile = move_profile(length - done, cap, acc, dec, v)
        if profile is None:
            return None
        return profile, shift, done, v
    if not speed:
        actual = motion(V, A, D)
        if not actual:
            return None
        profile, shift, _, _ = actual
        wait = shift + profile[2]
        return (goal, V, A, D), wait, wait
    remain = path[-1][0]
    orig_dec = path[-2][2] / (remain - path[-2][0])
    dec = encode(orig_dec)
    if not 0 < dec <= D:
        return None
    peak = max(w for _, _, w in path)
    original_acc = max((w1 - w0) / (t1 - t0) for (t0, _, w0), (t1, _, w1) in zip(path, path[1:]))
    # 加速接入保留原加速度，匀速接入先算加速再匀速，减速接入按原减速度停稳
    rising = peak > speed + 1e-9
    braking = path[1][2] < speed - 1e-9
    cap = V if braking else min(V, encode(peak))
    acc = min(A, encode(original_acc)) if rising else A
    if min(cap, acc) <= 0:
        return None
    seed = motion(cap, acc, dec)
    if not seed:
        return None
    profile, shift, done, _ = seed
    hint = shift + profile[2] - remain
    if rising and not done:
        hint = speed / original_acc
    if done > distance + pos_tol + 1e-9:
        return None
    # 后续仍将明显增速时，单次Move在接入帧必然还在加速。由 v²=2ax 排除不可能的候选
    margin = 2 * MATCH_VELOCITY + 1e-8
    gain = path[1][2] - speed
    if not done and gain > margin:
        a0 = gain / path[1][0]
        h = (gain - margin) / a0
        lo = max(0.0, speed - MATCH_VELOCITY - 1e-9)
        hi = speed + MATCH_VELOCITY + 1e-9
        if 2 * (distance + pos_tol + 1e-9) * (a0 + margin / h) < lo * lo or 2 * (distance - pos_tol - 1e-9) * (a0 - margin / h) > hi * hi:
            return None
    def options(seconds):
        # 先试可直接续跑的原参数，再按总停车时间反解可编码的峰值速度和加速度
        if rising or done or abs(hint - seconds) < 1e-6:
            yield cap, acc, dec
        cruise = seconds >= distance / speed + speed / (2 * A) - 1e-12 and speed * seconds > distance
        if cruise:
            cruise_acc = min(A, speed * speed / (2 * (speed * seconds - distance)))
            yield speed, cruise_acc, dec
            # 取整后如果会晚停，向上试相邻的一档加速度，仍按量化后的实际轨迹核验
            if quantized and next_move and encode(cruise_acc) < cruise_acc:
                yield speed, encode(cruise_acc) + 0.1, dec
        if rising and peak - speed > margin:
            return
        total = seconds + remain
        disc = total * total - 2 * length * (1 / A + 1 / dec)
        u = min(V, max(speed, 2 * length / (total + sqrt(disc)))) if disc > 0 else V
        if braking:
            yield u, A, dec
        # 先量化速度，再反推加速度，避免两个参数独立取整产生的时间偏移
        rounded = encode(u)
        for v in ((rounded, rounded + 0.1) if quantized and braking else (encode(speed),)):
            denom = 2 * (total * v - length) - v * v / dec
            if 0 < v <= V and denom > 0:
                required = min(A, v * v / denom)
                yield v, required, dec
                if quantized and next_move and encode(required) < required:
                    yield v, encode(required) + 0.1, dec
        if dec != D and not braking and cruise:
            yield speed, cruise_acc, D
    def solve(seconds, retry=None):
        best, error, adjusted = None, inf, None
        brake = None
        seen = set()
        for u, a, d in options(seconds):
            u, a = encode(u), encode(a)
            if (u, a, d) in seen or not 0 < u <= V or not 0 < a <= A:
                continue
            seen.add((u, a, d))
            actual = seed if (u, a, d) == (cap, acc, dec) else motion(u, a, d)
            if not actual:
                continue
            profile, shift, passed, v = actual
            if retry is not None and quantized and braking and brake is None:
                brake = shift + profile[2] - remain, u, a, d
            err = follow_error(path, distance - passed, profile, length - passed, a, d, seconds - shift, v, pos_tol)
            # 原表还要继续时，严禁把残速带到下一次起步，尤其要防止反向启动放大误差
            if isfinite(err) and next_move and shift + profile[2] > seconds + remain + 1e-10:
                if best is None:
                    adjusted = shift + profile[2] - remain
                continue
            if err < error:
                best, error = (goal, u, a, d), err
                adjusted = shift + profile[2] - remain
                if error < 1e-5:
                    break
        # 首选时长下减速轴未通过，用量化后的实际停车时刻反推公共准备时间
        if best is None and brake is not None:
            lead, u, a, d = brake
            if lead < seconds and a > 0.1:
                # 提前停车时再降低一档加速度，取相邻的较晚停车时刻
                slower = motion(u, encode(a - 0.1), d)
                if slower:
                    slower_profile, delay, _, _ = slower
                    lead = delay + slower_profile[2] - remain
            retry.append(lead * 1000)
        return best, error, adjusted
    return solve, 0.0, hint

def build_entry_plan(models, curves, current_positions, frame, low, high, time_unit_ms, reverse, settings, clocks=None, states=None):
    """每个模型同时下发一次准备Move。计时结束后直接执行接入帧及以后的原表指令"""
    if frame < 0 or int(frame) != frame or (clocks and frame > max(c[1] for c in clocks.values())):
        return None
    decimals = settings.get("entry_send_time_decimals", 3)
    if type(decimals) is not int or not 0 <= decimals <= 9:
        raise ValueError("发送时间的小数位数无效")
    tolerance = settings.get("entry_velocity_tolerance", 1e-6)
    devices, fixed, moving = [], [], []
    wait = preferred = 0.0
    for n, model in enumerate(models):
        key = (str(model["plc_id"]), model["model_id"])
        current = current_positions[key]
        clock = clocks[key] if clocks else None
        pos, vel = states[n] if states is not None else calculate_curve_state(curves[key], frame, time_unit_ms, reverse, clock)
        time_left = ((frame - clock[2]) if reverse else (clock[3] - frame)) / 1000 if clock else inf
        route = {"plc_id": key[0], "model_id": key[1], "device_id": model.get("device_id", key[1])}
        axes = prepare_axes(model)
        for i, axis in enumerate("HPY"):
            if axis not in axes:
                pos[i], vel[i] = current[i], 0.0
                # 禁用轴保持原位，避免按 0.1 量化反馈位置后产生虚假位移
                if model["min_position_HPY"][i] == current[i] == model["max_position_HPY"][i] and (
                    (model["model_type"], i) in ((4, 0), (7, 2)) or current[i] != round(current[i], 1)
                ):
                    row = {**route, "axis": axis, "axisIndex": i, "role": "reposition"}
                    fixed.append((row, (current[i], 0.0, 0.0, 0.0)))
                    continue
            path = None
            if abs(vel[i]) > tolerance:
                path = axis_follow_path(curves[key], frame, time_unit_ms, reverse, i, pos[i], vel[i], axis_period(model, i), tolerance, clock)
            prepared = prepare_axis_move(model, i, current[i], pos[i], vel[i], path, settings, time_left)
            if prepared is None:
                return None
            move, required, hint = prepared
            if axis not in axes and abs(axis_delta(move[0] - current[i], axis_period(model, i))) > 1e-9:
                return None
            wait = max(wait, required * 1000)
            preferred = max(preferred, hint * 1000)
            row = {**route, "axis": axis, "axisIndex": i, "role": "run_up" if path else "reposition"}
            (moving if path else fixed).append((row, move))
        devices.append({**route, "current_HPY": current, "join_HPY": pos, "join_velocity_HPY": vel})
    # 零速轴允许提前到位等待，计时必须覆盖量化后的实际停车时间
    low = max(low, wait)
    # 此版本只交给当前整数毫秒接口，按可发送的刻度收紧整个公共时间窗
    low = ceil(low - 1e-9)
    if isfinite(high):
        high = floor(high + 1e-9)
    if low > high:
        return None
    scale = 10 ** decimals
    direction = -1 if reverse else 1
    def start_clock(lead):
        stamp = round(frame - direction * lead, decimals)
        if direction * (frame - stamp) + 1e-9 < wait:
            stamp = direction * floor((direction * frame - wait) * scale) / scale
        return stamp
    # 先试自然接续所需的公共时间，再检查两端与中点。只重复试算参数，不重复下发
    best, best_error = None, inf
    times = [low]
    if moving:
        times = [min(high, max(low, preferred)), low, high, (low + high) / 2]
    tried = set()
    retry = []
    def candidate_clocks():
        for lead in times:
            yield start_clock(lead)
        # 原候选和微调均失败才补试一次。按实际发送精度向上取准备时长，不能越过公共时间窗
        if best is None and retry and low <= retry[0] <= high:
            stamp = direction * floor((direction * frame - retry[0]) * scale) / scale
            if low - 1e-9 <= direction * (frame - stamp) <= high + 1e-9:
                yield stamp
        # 指定帧不能换帧，取整后仍不可行时最多补试首选时长两侧各 8 个整毫秒
        if best is None and moving and settings.get("_host_specified") and isfinite(high):
            center = round(times[0])
            for offset in range(1, min(8, high - low) + 1):
                for tick in (center + offset, center - offset):
                    if best is not None:
                        return
                    if low <= tick <= high:
                        yield start_clock(tick)
    for clock_start in candidate_clocks():
        if clock_start in tried:
            continue
        tried.add(clock_start)
        lead_ms = round(direction * (frame - clock_start), 9)
        if not low <= lead_ms <= high or lead_ms < 0 or lead_ms + 1e-9 < wait:
            continue
        solved, error, shifted = [], 0.0, None
        # 只记录首选时长下第一个失败轴的建议，补试仍重新校验全部带速轴
        suggestion = retry if len(tried) == 1 else None
        for row, solve in moving:
            move, err, adjusted = solve(lead_ms / 1000, suggestion)
            if not move:
                if adjusted is not None and low - 1e-6 <= adjusted * 1000 <= high + 1e-6 and len(times) < 7:
                    times.append(adjusted * 1000 + 0.5 / scale)
                break
            if err >= best_error:
                break
            if err > error:
                error, shifted = err, adjusted
            solved.append((row, move))
        else:
            best, best_error = (clock_start, lead_ms, solved), error
            if error < 0.0005:
                break
            # 按误差最大轴的实际停车时间微调公共时间，重新验证所有轴
            if shifted is not None and low <= shifted * 1000 <= high and len(times) < 7:
                times.append(shifted * 1000)
                times.append(shifted * 1000 + 0.5 / scale)
    if not best:
        return None
    clock_start, lead_ms, solved = best
    entry_moves = []
    for row, (goal, cap, acc, dec) in fixed + solved:
        entry_moves.append({**row, "pos": goal, "vel": cap, "accVel": acc, "decVel": dec, "sendTime": clock_start, "beforeJoinMs": lead_ms})
    entry_moves.sort(key=lambda row: (row["model_id"], row["axisIndex"]))
    # 兼容原有字段，接入时刻没有额外指令
    return {"selected_curve_time_ms": frame, "clock_start_ms": clock_start, "entry_lead_ms": lead_ms, "entry_moves": entry_moves, "resume_moves": [], "devices": devices}

def build_start_plan(models, curves, current_positions, clocks, time_unit_ms, reverse, settings):
    """正常启动和就近兜底共用。各模型按默认参数到起点停稳，再按原表时序启动"""
    frame = max(c[1] for c in clocks.values()) if reverse else min(c[0] for c in clocks.values())
    tolerance = settings.get("entry_velocity_tolerance", 1e-6)
    start_models, states = [], []
    for model in models:
        key = (str(model["plc_id"]), model["model_id"])
        # 延迟启动的模型也要检查它真正起步时的速度，不能用等待状态代替
        local_start = clocks[key][1 if reverse else 0]
        pos, vel = calculate_curve_state(curves[key], local_start, time_unit_ms, reverse)
        axes = prepare_axes(model)
        if any(abs(vel[i]) > tolerance for i, axis in enumerate("HPY") if axis in axes):
            return None
        states.append((pos, [0.0, 0.0, 0.0]))
        # 只限制本次准备动作，不修改原模型、原始轨迹和各模型的启动时间
        limits = model.copy()
        for name in ("velocity", "acceleration", "deceleration"):
            maximum = model.get("max_deceleration_HPY", model["max_acceleration_HPY"]) if name == "deceleration" else model[f"max_{name}_HPY"]
            default = model.get(f"default_{name}_HPY", maximum)
            if not isinstance(default, (list, tuple)) or len(default) != 3 or any(type(x) not in (int, float) or not isfinite(x) or x < 0 for x in default):
                raise ValueError(f"模型{key}的默认{name}参数无效")
            limits[f"max_{name}_HPY"] = [min(default[i], maximum[i]) for i in range(3)]
        start_models.append(limits)
    # 零速轴允许提前停稳，公共等待时间由量化后的最慢轴决定。原表的错时启动另由公共时钟控制
    return build_entry_plan(start_models, curves, current_positions, frame, 0.0, inf, time_unit_ms, reverse, settings, clocks, states)

def calculate_nonforced_entry(data):
    """用传入的对象计算，不读写共享文件。主进程的准备时间和接入帧均为整数毫秒。"""
    data = {**data, "settings": {**data["settings"], "entry_send_time_decimals": 0, "entry_quantize_protocol": True,
                                  "_host_specified": data["command"].get("use_specified_time") is True}}
    command = data["command"]    # 运行指令
    settings = data["settings"]  # 算法设置
    models = data["models"]      # 模型配置及原始轨迹
    runtime = data["runtime"]    # 设备实时状态
    if command["trajectory_run"] is not False:
        raise ValueError("当前算法仅支持非强制轨迹")
    if not isinstance(models, list) or not models:
        raise ValueError("模型列表不能为空")
    # 上位机转换准备指令时按 model_id 查找，不允许不同 PLC 复用同一编号
    if len({model["model_id"] for model in models}) != len(models):
        raise ValueError("上位机按 model_id 配对，模型编号不能重复")
    # 获取各模型当前的虚轴位置
    velocity_tolerance = settings.get("entry_velocity_tolerance", 1e-6)
    position_tolerance = settings.get("entry_position_tolerance", 0.05)
    if not isfinite(position_tolerance) or position_tolerance < 0:
        raise ValueError("接入位置容差必须为非负有限数")
    current_positions = read_current_positions(models, runtime, velocity_tolerance)
    # 各模型只建立一次曲线索引，后续搜索不同时间帧时复用
    time_unit_ms = settings["forced_coefficient_time_unit_ms"]
    if type(time_unit_ms) not in (int, float) or not isfinite(time_unit_ms) or time_unit_ms <= 0:
        raise ValueError("系数时间单位必须为有限正数")
    reverse = command.get("reverse", False)
    if not isinstance(reverse, bool):
        raise ValueError("运行方向必须为布尔值")
    curves = {}
    for model in models:
        key = (str(model["plc_id"]), model["model_id"])
        curves[key] = prepare_curve(model["segments"])
    # 获取启动方式和循环次数
    nearest_start = command.get("nearest_start", True)             # 是否就近启动
    use_specified_time = command.get("use_specified_time", False)  # 是否指定时间启动
    specified_time = command.get("specified_time_ms")              # 指定接入时间（ms）
    stopped_time = command.get("stopped_time_ms")                  # 上次停止时间（ms）
    loop_count = command.get("loop_count", 1)                      # 0表示无限循环
    if not isinstance(nearest_start, bool) or not isinstance(use_specified_time, bool):
        raise ValueError("就近启动和指定时间启动标志必须为布尔值")
    if type(loop_count) is not int or loop_count < 0:
        raise ValueError("循环次数必须为非负整数")
    if command.get("loop_once") is True:
        loop_count = 1
    # 所有模型共用接入时刻，各自按原始首末帧确定周期
    clocks = {(str(m["plc_id"]), m["model_id"]): model_clock(m, reverse, loop_count) for m in models}
    # 判断启动方式，指定帧优先级最高
    if use_specified_time:
        frame_selection_mode = "specified_frame"        # 指定帧启动
    elif not nearest_start:
        frame_selection_mode = "action_boundary"        # 正向取首帧，反向取末帧
    elif stopped_time is not None:
        frame_selection_mode = "current_segment_first"  # 停止段优先搜索
    else:
        frame_selection_mode = "nearest_whole_action"   # 全动作就近搜索
    # 从已排序的曲线索引中取所有模型最早的起点和最晚的终点
    start_time = min(starts[0] for starts, _ in curves.values())
    end_time = max(pieces[-1][1] for _, pieces in curves.values())
    if end_time <= start_time:
        raise ValueError("动作时间范围无效")
    entry_plan = None
    used_start_fallback = False
    # 根据启动方式计算接入帧和公共准备时间
    match frame_selection_mode:
        case "specified_frame":
            # 严格使用指定的公共帧，不按搜索步长取整，也不受上次停止时间影响
            if type(specified_time) not in (int, float) or not isfinite(specified_time):
                raise ValueError("指定帧启动时必须提供有效的指定接入时间")
            begin = min(c[2] for c in clocks.values())
            end = max(c[3] for c in clocks.values())
            if not begin <= specified_time <= end:
                raise ValueError("指定帧超出动作时间范围")
            candidate_frame = specified_time
            terminal = begin if reverse else end
            can_enter, min_ms, max_ms = False, None, None
            # 只有整个动作的最终帧不能续跑，单个模型的末帧和中间循环接缝仍可接入
            if not isfinite(terminal) or abs(candidate_frame - terminal) > 8 * ulp(terminal):
                states = []
                can_enter, min_ms, max_ms = check_frame_entry(models, curves, current_positions, candidate_frame, time_unit_ms, reverse, velocity_tolerance, clocks=clocks, states=states, check_delayed_start=True)
                if can_enter:
                    # 复用刚算出的位置和速度，仅对指定帧生成一次准备方案
                    entry_plan = build_entry_plan(models, curves, current_positions, candidate_frame, min_ms, max_ms, time_unit_ms, reverse, settings, clocks, states)
                    can_enter = entry_plan is not None
                    if not can_enter:
                        min_ms = max_ms = None
        case "action_boundary":
            # 正常启动只计算运行方向的起点，先到的轴等待最慢轴停稳
            candidate_frame = end_time if reverse else start_time
            entry_plan = build_start_plan(models, curves, current_positions, clocks, time_unit_ms, reverse, settings)
            can_enter = entry_plan is not None
            min_ms, max_ms = (entry_plan["entry_lead_ms"], inf) if can_enter else (None, None)
        case "current_segment_first":
            # 先搜索停止点所在的原始动作段，无解时再沿运行方向逐段搜索
            if type(stopped_time) not in (int, float) or not isfinite(stopped_time):
                raise ValueError("上次停止时间必须为有效数值")
            max_skip = settings.get("entry_max_skip_ms", 3000)
            if max_skip is not None and (type(max_skip) not in (int, float) or not isfinite(max_skip) or max_skip < 0):
                raise ValueError("最大跳过时间必须为非负有限数值或空值")
            step = settings.get("nonforced_frame_step_ms", 1)
            if type(step) is not int or step <= 0:
                raise ValueError("非强制搜索步长必须为正整数")
            candidate_frame, min_ms, max_ms, entry_plan = None, None, None, None
            for left, right in search_ranges(models, curves, clocks, stopped_time, reverse, step, max_skip):
                candidate_frame, min_ms, max_ms, entry_plan = search_window(models, curves, current_positions, left, right, time_unit_ms, reverse, settings, clocks, verify_move=True)
                if entry_plan is not None:
                    break
        case "nearest_whole_action":
            # 没有停止时间时，在整个动作范围内选取最近的可行帧
            candidate_frame, min_ms, max_ms, entry_plan = search_whole_action(models, curves, current_positions, start_time, end_time, time_unit_ms, reverse, settings, clocks)
    # 只有就近启动才允许回到公共起点，指定帧失败时不得擅自换帧
    if frame_selection_mode in ("current_segment_first", "nearest_whole_action"):
        if entry_plan is None:
            entry_plan = build_start_plan(models, curves, current_positions, clocks, time_unit_ms, reverse, settings)
            if entry_plan is not None:
                used_start_fallback = True
                candidate_frame = entry_plan["selected_curve_time_ms"]
                min_ms, max_ms = entry_plan["entry_lead_ms"], inf
        can_enter = entry_plan is not None
    if entry_plan is None:
        return {"status": "infeasible", "message": "当前帧没有符合整毫秒发送要求的单次 Move 方案",
                "reverse": reverse, "frame_selection_mode": frame_selection_mode, "reasons": []}
    # 保持原 clock、Move 停车目标和 join_HPY 不变，只补充渲染进程需要的字段。
    moves = {(str(m["plc_id"]), m["model_id"], m["axisIndex"]): m for m in entry_plan["entry_moves"]}
    configs = {(str(m["plc_id"]), m["model_id"]): m for m in models}
    for device in entry_plan["devices"]:
        key = (str(device["plc_id"]), device["model_id"])
        axes = []
        for i, axis in enumerate("HPY"):
            move = moves[(*key, i)]
            delta = axis_delta(move["pos"] - device["current_HPY"][i], axis_period(configs[key], i))
            kind = move["role"]
            if kind != "run_up" and abs(delta) <= 1e-9:
                kind = "in_place"
            axes.append({"axis": axis, "kind": kind})
        device["axes"] = axes
    return {**entry_plan, "status": "planned", "message": "接入方案已生成", "reverse": reverse,
            "trajectory_run": False, "frame_selection_mode": frame_selection_mode}


# 上位机和 C++ 均可使用统一入口，保留原算法函数名
calculate = calculate_nonforced_entry

def main():
    """命令行只返回一份 UTF-8 JSON，计算失败时不输出可下发的数据"""
    try:
        if len(sys.argv) > 2:
            raise ValueError("仅接受一个 JSON 文件路径或 -")
        path = sys.argv[1] if len(sys.argv) == 2 else None
        data = json.loads(sys.stdin.buffer.read().decode("utf-8-sig")) if path == "-" else read_input(path)
        result = calculate(data)
        output = json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    except Exception as exc:
        error = json.dumps({"message": str(exc)}, ensure_ascii=False)
        sys.stderr.buffer.write((error + "\n").encode("utf-8"))
        return 1
    sys.stdout.buffer.write((output + "\n").encode("utf-8"))
    return 0

if __name__ == "__main__":
    sys.exit(main())
