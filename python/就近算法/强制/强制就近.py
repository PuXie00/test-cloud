"""强制就近。单文件接口，Python 3.10+，仅使用标准库。
调用 calculate(data) 返回字典。命令行传 - 从标准输入读取 UTF-8 JSON，也可传入 JSON 路径。
无参数时读取同目录的 算法参数.json。只输出结果，不改输入。异常写入标准错误并返回退出码 1。
输入含 command、settings、models、runtime.models。模型用上位机转换后的业务类型 2、3、4、7、9。
用 model_id 唯一匹配设备，按 plc_id 和 model_id 对应实时反馈。调用前核实反馈新鲜且已停稳。
从 motionParams.h/p/y 的 minAngle、maxAngle 提供真实 min_position_HPY、max_position_HPY。
禁用轴的上下限均填实时位置，旋转周期按虚轴行程计算。多模型独立循环需保留各自的真实首末帧。
系数单位由 settings.forced_coefficient_time_unit_ms 指定。
command.trajectory_run 为 true。返回 selected_curve_time_ms、prepare_time_ms_ceil 和 devices 等字段。
准备时间向上取整到毫秒，设备按 PLC 分组。上位机沿用强制就近的结果转换与准备流程。
"""
import json
import sys
from pathlib import Path
from bisect import bisect_right
from math import isfinite, sqrt, ceil, inf, fsum
import re

def read_input(parameter_path=None):
    """读取强制就近算法的输入，默认使用脚本同目录的算法参数.json。"""
    if parameter_path is None:
        input_path = Path(__file__).with_name("算法参数.json")
        if not input_path.exists():
            input_path = input_path.with_name("就近接入参数.json")  # 兼容旧文件名
    else:
        input_path = Path(parameter_path)
    with input_path.open("r", encoding="utf-8-sig") as file:
        data = json.load(file)
    if not isinstance(data, dict):
        raise ValueError("就近接入参数JSON顶层必须是对象")
    return data

def calculate_curve_position(segments, frame_ms, time_unit_ms):
    """计算指定时间帧对应的虚轴位置。"""
    # 判断输入合法性
    if not segments:
        raise ValueError("运动段列表不能为空")
    if not isfinite(frame_ms) or not isfinite(time_unit_ms) or time_unit_ms <= 0:
        raise ValueError("时间帧必须有效，时间单位必须大于0")
    # 二分查找当前时间所在的运动段
    index = bisect_right(segments, frame_ms, key=lambda s: s["start_frame"]) - 1
    segment = segments[max(0, index)]
    # 获取当前段的起始时间
    start = segment["start_frame"]
    # 限制时间在当前运动段范围内
    frame_ms = max(start, min(frame_ms, segment["end_frame"]))
    # 如果当前运动段包含多个系数阶段，继续查找对应阶段
    if "coefficient_segments" in segment:
        return calculate_curve_position(segment["coefficient_segments"], frame_ms, time_unit_ms)
    # 计算当前段内的相对时间
    t = (frame_ms - start) / time_unit_ms
    # 获取运动方程系数
    a, b, c, d, e, f = (segment[k] for k in "abcdef")
    # 计算并返回三个虚轴的位置
    return [a[i] + t * (b[i] + t * (c[i] + t * (d[i] + t * (e[i] + t * f[i])))) for i in range(3)]

class InvalidFrame(ValueError):
    """当前帧无法准备，就近模式可以继续搜索。"""

def get_axis_period(model):
    """周期取模型虚轴行程的上限减下限，零行程不取模"""
    if model["model_type"] == 4:
        return model["max_position_HPY"][0] - model["min_position_HPY"][0]
    if model["model_type"] == 7:
        low, high = model["min_position_HPY"][2], model["max_position_HPY"][2]
        span = high - low
        if not isfinite(span) or span < 0:
            raise ValueError("多点摆Y轴行程无效")
        # PLC的REAL值有舍入误差，仅接近360°正整数倍的跨度作为周期
        period = round(span / 360) * 360
        tol = min(0.01, max(1e-6, 8 * 2**-23 * max(1, abs(low), abs(high), period)))
        if period >= 360 and abs(span - period) <= tol:
            return period
    return 0.0

def read_current_positions(models, runtime):
    """校验参与准备的模型已停稳，建立当前位置索引"""
    states = {}
    for state in runtime["models"]:
        key = (str(state["plc_id"]), state["model_id"])
        if key in states:
            raise ValueError(f"模型{key}的实时状态重复")
        states[key] = state
    positions = {}
    for model in models:
        key = (str(model["plc_id"]), model["model_id"])
        if key in positions or key not in states:
            raise ValueError(f"模型{key}重复或缺少实时状态")
        state = states[key]
        if state.get("standstill") is not True:
            raise ValueError(f"模型{key}尚未确认停稳")
        for source, name in ((state, "velocity_HPY"), (state, "position_HPY"), (model, "min_position_HPY"), (model, "max_position_HPY")):
            values = source.get(name)
            if not isinstance(values, (list, tuple)) or len(values) != 3 or not all(type(v) in (int, float) and isfinite(v) for v in values):
                raise ValueError(f"模型{key}的{name}必须包含三个有效数值")
        if any(abs(v) > 1e-7 for v in state["velocity_HPY"]):
            raise ValueError(f"模型{key}反馈速度非零，无法按静止状态准备")
        current = list(state["position_HPY"])
        lower, upper = model["min_position_HPY"], model["max_position_HPY"]
        if any(lo > hi for lo, hi in zip(lower, upper)):
            raise ValueError(f"模型{key}行程上下限颠倒")
        period = get_axis_period(model)
        if model["model_type"] == 4:
            # 无极旋转上下限为360°的整数倍，0到0表示零行程
            if not lower[0] <= 0 <= upper[0] or any(abs(v - round(v / 360) * 360) > 1e-6 for v in (lower[0], upper[0])):
                raise ValueError(f"模型{key}的H轴上下限须包含0且均为360°的整数倍")
            if period > 0:
                current[0] = lower[0] + (current[0] - lower[0]) % period
        for i in range(3 if model["model_type"] in (7, 9) else 1):
            # 周期Y的反馈按标准化后的半开区间检查
            if i == 2 and period:
                valid = lower[i] <= current[i] < lower[i] + period
            else:
                valid = lower[i] - 1e-9 <= current[i] <= upper[i] + 1e-9
            if not valid:
                raise ValueError(f"模型{key}的{'HPY'[i]}轴当前位置超出软行程")
        positions[key] = current
    return positions

def axis_distance(current, target, lower, upper, period, native_y):
    """位置超限或超出PLC原生周期域时，当前帧不可执行"""
    if not lower - 1e-9 <= target <= upper + 1e-9:
        return inf
    if native_y and not 0 <= target < period:
        return inf
    distance = abs(target - current)
    if period:
        distance %= period
        distance = min(distance, period - distance)
    return distance if distance > 1e-12 else 0.0

def get_axis_range(model, current, i):
    """搜索与最终输出统一使用模型工作行程，旋转轴计算最短距离"""
    kind = model["model_type"]
    period = get_axis_period(model) if (kind, i) in ((4, 0), (7, 2)) else 0
    return current[i], model["min_position_HPY"][i], model["max_position_HPY"][i], period, kind == 7 and period > 0

def axis_count(model):
    match model["model_type"]:
        case 2 | 3 | 4:
            return 1
        case 7 | 9:
            return 3
        case _:
            raise ValueError(f"不支持的模型类型：{model['model_type']}")

def calculate_model_distance(model, current_pos, target_pos):
    """计算各虚轴最短准备距离"""
    axes = model.get("prepare_axes", model.get("follow_axes", model.get("active_axes", "HPY")))
    distances = [0.0, 0.0, 0.0]
    for i in range(axis_count(model)):
        current, low, high, period, native_y = get_axis_range(model, current_pos, i)
        distance = axis_distance(current, target_pos[i], low, high, period, native_y)
        if not isfinite(distance):
            raise InvalidFrame(f"模型{model['model_id']}的{'HPY'[i]}目标超出软行程或PLC原生周期范围")
        if "HPY"[i] not in axes:
            if distance > 1e-5:
                raise InvalidFrame(f"模型{model['model_id']}的{'HPY'[i]}轴需要移动但未参与准备")
        else:
            distances[i] = distance
    return distances

def get_move_params(model, i):
    """选帧和生成结果都使用同一套默认速度、加减速度检查"""
    vel = model["default_velocity_HPY"][i]
    acc = model["default_acceleration_HPY"][i]
    if not isfinite(vel) or not 0 < vel <= model["max_velocity_HPY"][i]:
        raise InvalidFrame(f"模型{model['model_id']}的{'HPY'[i]}轴默认速度无效或超限")
    if not isfinite(acc) or not (0 < acc <= model["max_acceleration_HPY"][i] and acc <= model["max_deceleration_HPY"][i]):
        raise InvalidFrame(f"模型{model['model_id']}的{'HPY'[i]}轴默认加减速度无效或超限")
    return vel, acc

# 主、次评分均以秒计，容差只处理浮点尾差
MAX_COST_TOL = 1e-12
SUM_COST_TOL = 1e-11

def get_effective_loop_count(models, loop_count, time_unit_ms):
    """先确定整组有效循环次数，任何跟随轴首尾不闭合时全组按单次运行"""
    if type(loop_count) is not int or not 0 <= loop_count <= 65535:
        raise ValueError("循环次数无效")
    if loop_count == 1:
        return 1
    for model in models:
        segments = model["segments"]
        first, last = segments[0], segments[-1]
        axes = model.get("follow_axes", model.get("active_axes", "HPY"))
        start = first.get("start_HPY") or first.get("coefficient_segments", [first])[0].get("start_HPY")
        end = last.get("target_HPY") or last.get("coefficient_segments", [last])[-1].get("target_HPY")
        start = start or calculate_curve_position(segments, first["start_frame"], time_unit_ms)
        end = end or calculate_curve_position(segments, last["end_frame"], time_unit_ms)
        if any(abs(start[i] - end[i]) > 0.001 for i in range(3) if "HPY"[i] in axes):
            return 1
    return loop_count

def model_clock(model, reverse, loop_count):
    """返回原始首末帧、实际循环开始和结束时间，0次按PLC约定表示连续循环"""
    segments = model["segments"]
    first, last = int(segments[0]["start_frame"]), int(segments[-1]["end_frame"])
    if last <= first:
        raise ValueError("模型时间范围无效")
    duration = (last - first) * (loop_count or 10000000)
    return (first, last, last - duration, last) if reverse else (first, last, first, first + duration)

def model_frame(clock, frame):
    """将公共帧映射到当前模型的单轮时间，准备前和全部轮次结束后保持端点"""
    first, last, begin, end = clock
    if first <= frame < last:
        return frame
    if frame <= begin:
        return first
    if frame >= end:
        return last
    return first + (frame - first) % (last - first)

def find_search_ranges(models, stopped_time, reverse, loop_count=1):
    """先搜索停止点所在公共段，再沿运行方向逐段回退，按需计算重复边界"""
    if not models or any(not m["segments"] for m in models):
        raise ValueError("模型列表和运动段不能为空")
    start = int(min(m["segments"][0]["start_frame"] for m in models))
    end = int(max(m["segments"][-1]["end_frame"] for m in models))
    if end <= start:
        raise ValueError("动作时间范围无效")
    if stopped_time is None:
        yield start, end
        return
    if type(stopped_time) is not int or not start <= stopped_time <= end:
        raise ValueError("停止时间必须是动作范围内的整数毫秒")
    boundaries = []
    for model in models:
        segments = model["segments"]
        initial = segments[0].get("coefficient_segments", [segments[0]])[0]["a"]
        pieces = (p for s in segments for p in s.get("coefficient_segments", [s]))
        if all(p["a"] == initial and not any(any(p[k]) for k in "bcdef") for p in pieces):
            continue
        # 只有原始动作段参与公共分段，内部系数阶段不拆分窗口
        first, last, begin, finish = model_clock(model, reverse, loop_count)
        offsets = sorted({int(s[k]) - first for s in segments for k in ("start_frame", "end_frame")})
        boundaries.append((begin, finish, last - first, offsets))
    def window(t):
        # 取包含 [t, t+1] 的公共段，整数帧无需人为添加浮点偏移
        left, right = start, end
        for begin, finish, period, offsets in boundaries:
            if t < begin:
                right = min(right, begin)
            elif t >= finish:
                left = max(left, finish)
            else:
                offset = (t - begin) % period
                index = bisect_right(offsets, offset)
                left = max(left, t - offset + offsets[index - 1])
                right = min(right, t - offset + offsets[index])
        return left, right
    # 若刚好停在节点，正向取右段，反向取左段
    t = min(end - 1, max(start, stopped_time - int(reverse)))
    while start <= t < end:
        left, right = window(t)
        yield left, right
        t = left - 1 if reverse else right

def find_search_range(models, stopped_time, reverse, loop_count=1):
    """返回首个搜索区间"""
    return next(find_search_ranges(models, stopped_time, reverse, loop_count))

def prepare_search(models, current_positions, time_unit_ms, reverse, loop_count):
    """预先提取虚轴系数和准备参数，搜索时复用，不改动输入JSON"""
    plans, fixed = [], []
    for model in models:
        now = current_positions[(str(model["plc_id"]), model["model_id"])]
        clock = model_clock(model, reverse, loop_count)
        axes = model.get("prepare_axes", model.get("follow_axes", model.get("active_axes", "HPY")))
        pieces = [p for s in model["segments"] for p in s.get("coefficient_segments", [s])]
        starts = [p["start_frame"] for p in pieces]
        for i in range(axis_count(model)):
            # 不参与准备的轴只能在已到位的帧接入
            enabled = "HPY"[i] in axes
            try:
                velocity = get_move_params(model, i)[0] if enabled else 0.0
            except InvalidFrame:
                velocity = 0.0
            limits = get_axis_range(model, now, i)
            coeffs = [(p["end_frame"], p["a"][i], p["b"][i], p["c"][i], p["d"][i], p["e"][i], p["f"][i]) for p in pieces]
            plan = (clock, starts, coeffs, limits, enabled, velocity, time_unit_ms)
            # 恒定轴只评价一次，其距离仍参与最大值与总和比较
            if all(row[1] == coeffs[0][1] and not any(row[2:]) for row in coeffs):
                fixed.append(axis_cost(plan, clock[0]))
            else:
                plans.append(plan)
    return plans, max(fixed, default=0.0), fsum(fixed)

def axis_cost(plan, frame):
    """按局部时间计算单轴归一化距离，原始段之间的空档保持上一段末值"""
    clock, starts, coeffs, limits, enabled, velocity, unit = plan
    local = model_frame(clock, frame)
    index = bisect_right(starts, local) - 1
    end, a, b, c, d, e, f = coeffs[index]
    t = ((end if local > end else local) - starts[index]) / unit
    target = a + t * (b + t * (c + t * (d + t * (e + t * f))))
    current, lower, upper, period, native_y = limits
    distance = axis_distance(current, target, lower, upper, period, native_y)
    if not distance:
        return 0.0
    if not enabled:
        return 0.0 if distance <= 1e-5 else inf
    return distance / velocity if velocity else inf

def calculate_frame_cost(models, current_positions, frame_ms, time_unit_ms, reverse=False, loop_count=1):
    """单独核对指定帧的主评分和总评分，循环次数使用已确认的有效值"""
    plans, peak, total = prepare_search(models, current_positions, time_unit_ms, reverse, loop_count)
    costs = [axis_cost(plan, frame_ms) for plan in plans]
    return max(peak, max(costs, default=0.0)), total + fsum(costs)

def grid_indices(last):
    """先试两端和分布较均匀的候选，再逐层补齐原有网格，每个索引只访问一次"""
    yield 0
    if last:
        yield last
    stride = 1 << last.bit_length()
    while stride > 1:
        stride //= 2
        yield from range(stride, last, 2 * stride)

def skip_equal_frames(plans, fixed_peak, fixed_total, candidates, origin, step, last):
    """大量帧同分时，压缩恒定区间，并用总评分下界排除肯定无法获胜的区间"""
    skip = bytearray(last + 1)
    # 分割到同一系数阶段内。跨越循环接缝或存在时间空档时仍用逐帧判断
    cuts = {1, last}
    low, high = sorted((origin + step, origin + (last - 1) * step))
    for clock, starts, rows, *_ in plans:
        if low < clock[0] or high >= clock[1]:
            return skip
        for j in range(1, len(starts)):
            start = starts[j]
            if rows[j - 1][0] != start:
                return skip
            if low < start <= high:
                index = ceil((start - origin) / step) if step > 0 else int((origin - start) // (-step)) + 1
                cuts.add(index)
    # 恒定轴给出全局主评分下限。只有已经达到该下限的候选才可用于总分剪枝
    limit = min((s for p, s, _, _ in candidates if p <= fixed_peak + MAX_COST_TOL), default=inf)
    cuts = sorted(cuts)
    for left, stop in zip(cuts, cuts[1:]):
        if stop - left < 8:
            continue
        frame = origin + step * left
        curves, constant = [], True
        curvature, margin = 0.0, SUM_COST_TOL + 1e-12 * abs(limit)
        for clock, starts, rows, limits, enabled, speed, unit in plans:
            j = bisect_right(starts, frame) - 1
            end, a, b, c, d, e, f = rows[j]
            if b or c or d or e or f:
                constant = False
            # 忽略未启用轴的非负贡献，下界只会更保守
            if not isfinite(limit) or not enabled or not speed:
                continue
            h = (end - starts[j]) / unit
            current, _, _, period, _ = limits
            motion = h * (abs(b) + h * (abs(c) + h * (abs(d) + h * (abs(e) + h * abs(f)))))
            # 只有整段都使用同一条最短旋转路径时，才把周期轴计入总分下界
            if period:
                delta = (a - current + period / 2) % period - period / 2
                if abs(delta) + motion >= period / 2 - 1e-9:
                    continue
                current = a - delta
            # 二阶导数的三次 Bernstein 控制点包住整段加速度
            u, v, w, z = 2*c, 6*d*h, 12*e*h*h, 20*f*h*h*h
            bound = max(abs(u), abs(u + v/3), abs(u + (2*v + w)/3), abs(u + v + w + z))
            curvature += bound * (step / unit)**2 / speed
            scale = abs(a) + abs(limits[0]) + period + motion
            margin += 1e-12 * (1 + scale) / speed
            curves.append((starts[j], unit, a, b, c, d, e, f, current, speed))
        if constant:
            # 目标完全相同，只保留运行方向上第一个候选
            skip[left + 1:stop] = b'\x01' * (stop - left - 1)
        elif curves and isfinite(curvature + margin):
            exclude_by_sum(skip, curves, origin, step, left, stop - 1, limit - fixed_total + margin, curvature)
    return skip

def exclude_by_sum(skip, curves, origin, step, left, right, limit, curvature):
    """距离绝对值之和不小于任意带符号和，线性插值误差不超过二阶导数上界乘区间长度平方除以8"""
    def signed_costs(index):
        frame = origin + step * index
        values = []
        for start, unit, a, b, c, d, e, f, current, speed in curves:
            t = (frame - start) / unit
            pos = a + t * (b + t * (c + t * (d + t * (e + t * f))))
            values.append((pos - current) / speed)
        return values
    def visit(lo, hi, x, y):
        s0 = s1 = 0.0
        for a, b in zip(x, y):
            if a + b >= 0:
                s0 += a
                s1 += b
            else:
                s0 -= a
                s1 -= b
        if min(s0, s1) - curvature * (hi - lo)**2 / 8 > limit:
            skip[lo:hi + 1] = b'\x01' * (hi - lo + 1)
        elif hi - lo >= 8:
            mid = (lo + hi) // 2
            middle = signed_costs(mid)
            visit(lo, mid, x, middle)
            visit(mid, hi, middle, y)
    visit(left, right, signed_costs(left), signed_costs(right))

def find_nearest_frame(models, current_positions, search_start, search_end, reverse, time_unit_ms, fine_step, loop_count=1, prepared=None):
    """先比较最大距离/默认速度，再比较总和，同分时按运行方向选最先遇到的帧"""
    if search_start > search_end or type(fine_step) is not int or fine_step <= 0:
        raise ValueError("搜索范围无效或搜索步长不是正整数")
    plans, fixed_peak, fixed_total = prepared or prepare_search(models, current_positions, time_unit_ms, reverse, loop_count)
    if not isfinite(fixed_peak):
        return None
    origin = search_end if reverse else search_start
    if not plans:
        return origin
    span = search_end - search_start
    last = (span + fine_step - 1) // fine_step
    best, candidates = inf, []
    skip = None
    for index in grid_indices(last):
        # 先积累同分候选以收紧总分上界，短动作或超大网格不分配区间标记表
        if skip is None and len(candidates) >= 64 and len(plans) * last > 60000 and last <= 2000000:
            skip = skip_equal_frames(plans, fixed_peak, fixed_total, candidates, origin, -fine_step if reverse else fine_step, last)
        if skip and skip[index]:
            continue
        offset = min(index * fine_step, span)
        frame = origin - offset if reverse else origin + offset
        peak, costs = fixed_peak, []
        for j, plan in enumerate(plans):
            cost = axis_cost(plan, frame)
            # 任意一轴已经输掉主评分，剩余轴无法让最大值变小
            if cost > best + MAX_COST_TOL or not isfinite(cost):
                # 下个候选先试这个轴，通常可以更早排除
                if j:
                    plans[0], plans[j] = plan, plans[0]
                break
            if cost > peak:
                peak = cost
            costs.append(cost)
        else:
            if peak + MAX_COST_TOL < best:
                candidates.clear()
            best = min(best, peak)
            candidates.append((peak, fixed_total + fsum(costs), index, frame))
            if index == 0 and peak == 0:
                return frame
    if not candidates:
        return None
    # 相对于全局最小值判同分，避免按访问顺序比较造成误差逐帧累积
    ties = [(total, i, frame) for peak, total, i, frame in candidates if peak <= best + MAX_COST_TOL]
    lowest = min(total for total, _, _ in ties)
    return min((i, frame) for total, i, frame in ties if total <= lowest + SUM_COST_TOL)[1]

def calculate_axis_min_time(distance, max_velocity, max_acc, max_dec):
    """计算单个虚轴从静止到静止的最短准备时间，单位秒"""
    # 判断运动距离是否合法
    if not isfinite(distance) or distance < 0:
        raise ValueError("运动距离必须为有效非负数")
    # 当前虚轴无需运动
    if distance == 0:
        return 0.0
    # 判断运动参数是否合法
    if not all(isfinite(v) and v > 0 for v in (max_velocity, max_acc, max_dec)):
        raise ValueError("最大速度和加减速度必须大于0")
    # 汇川准备运动采用相同的加减速度
    acc = min(max_acc, max_dec)
    # 计算加速到最大速度再减速到零所需的距离
    critical_distance = max_velocity ** 2 / acc
    # 三角形速度曲线
    if distance <= critical_distance:
        return 2 * sqrt(distance / acc)
    # 梯形速度曲线
    return distance / max_velocity + max_velocity / acc

def build_nearest_result(models, current_positions, selected_frame, time_unit_ms, reverse, loop_count):
    """计算各模型准备时间并生成强制就近输出结果"""
    # 判断是否找到公共接入帧
    if selected_frame is None:
        raise ValueError("未找到可用的公共接入帧")
    if type(loop_count) is not int or not 0 <= loop_count <= 65535:
        raise ValueError("循环次数无效")
    # 初始化PLC分组和公共准备时间
    groups = {}
    prepare_time = 0.0
    # 遍历所有模型
    for model in models:
        plc_id = str(model["plc_id"])
        model_id = model["model_id"]
        segments = model["segments"]
        # 获取当前位置和目标位置
        current = current_positions[(plc_id, model_id)]
        local = model_frame(model_clock(model, reverse, loop_count), selected_frame)
        target = calculate_curve_position(segments, local, time_unit_ms)
        # 计算各虚轴最短运动距离
        distances = calculate_model_distance(model, current, target)
        # 初始化三个虚轴的运动参数
        velocity = [0.0] * 3
        acceleration = [0.0] * 3
        execute = [False] * 3
        # 遍历各虚轴
        for i, distance in enumerate(distances):
            # 无需运动的虚轴直接跳过
            if distance == 0:
                continue
            vel, acc = get_move_params(model, i)
            # 计算当前虚轴准备时间
            axis_time = calculate_axis_min_time(distance, vel, acc, acc)
            # 更新公共准备时间
            prepare_time = max(prepare_time, axis_time)
            # 保存当前虚轴运动参数
            velocity[i] = vel
            acceleration[i] = acc
            execute[i] = True
        # 按照PLC编号保存当前模型的计算结果
        groups.setdefault(plc_id, []).append({
            "model_id": model_id,
            "current_HPY": current,
            "target_HPY": target,
            "velocity_HPY": velocity,
            "acceleration_HPY": acceleration,
            "deceleration_HPY": acceleration.copy(),
            "execute_HPY": execute
        })
    # 公共准备时间转换为毫秒
    prepare_ms = prepare_time * 1000
    if not isfinite(prepare_ms) or prepare_ms > 4294967295:
        raise ValueError("准备时间超出PLC毫秒范围")
    return {
        "prepare_time_ms": prepare_ms,
        "prepare_time_ms_ceil": ceil(prepare_ms),
        "selected_curve_time_ms": selected_frame,
        "reverse": reverse,
        "effective_loop_count": loop_count,
        "motor_limit_scale": 1.0,
        "devices": [{"plc_id": plc, "models": items} for plc, items in groups.items()]
    }


def format_result(result):
    """格式化输出JSON，所有HPY数组保持单行"""
    text = json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False)
    return re.sub(r'("\w+_HPY": \[)\s*([^\[\]]*?)\s*\]', lambda m: m[1] + " ".join(m[2].split()) + "]", text)

# 兼容原版读取函数名
load_nearest_parameters = read_input

def validate_timelines(models, time_unit_ms):
    """保证原始段有序，系数阶段连续覆盖各自原始段，允许原始段之间保持位置"""
    if not models or any(not m["segments"] for m in models):
        raise ValueError("模型列表和运动段不能为空")
    if type(time_unit_ms) not in (int, float) or not isfinite(time_unit_ms) or time_unit_ms <= 0:
        raise ValueError("系数时间单位必须大于0")
    for model in models:
        previous = 0
        for segment in model["segments"]:
            start, end = segment["start_frame"], segment["end_frame"]
            if any(type(t) not in (int, float) or not 0 <= t <= 4294967295 or int(t) != t for t in (start, end)):
                raise ValueError("原动作时间必须为无符号32位整数毫秒")
            if start < previous or start >= end:
                raise ValueError("原动作段时间重叠或无效")
            previous = end
            cursor = start
            for p in segment.get("coefficient_segments", [segment]):
                if any(type(p.get(k)) not in (int, float) for k in ("start_frame", "end_frame")):
                    raise ValueError("系数阶段时间必须为数值")
                if p["start_frame"] != cursor or not cursor < p["end_frame"] <= end:
                    raise ValueError("系数阶段时间必须连续")
                cursor = p["end_frame"]
                for k in "abcdef":
                    values = p.get(k)
                    if not isinstance(values, (list, tuple)) or len(values) != 3 or not all(type(v) in (int, float) and isfinite(v) for v in values):
                        raise ValueError(f"模型{model['model_id']}的系数{k}必须包含三个有效数值")
            if cursor != end:
                raise ValueError("系数阶段未覆盖完整运动段")

def calculate_nearest_entry(data):
    """根据输入JSON数据计算强制就近结果，不修改原始输入"""
    command = data["command"]      # 运行指令
    settings = data["settings"]    # 算法设置
    models = data["models"]        # 模型配置及原始轨迹
    runtime = data["runtime"]      # 设备实时状态
    # 获取运行指令
    trajectory_run = command["trajectory_run"]                  # 是否强制轨迹
    reverse = command.get("reverse", False)                     # 是否反向运行
    nearest_start = command.get("nearest_start", True)          # 是否就近启动
    use_specified_time = command.get("use_specified_time", False)  # 是否指定时间启动
    specified_time = command.get("specified_time_ms", 0)        # 指定接入时间
    stopped_time = command.get("stopped_time_ms")               # 上次停止时间
    loop_count = command.get("loop_count", 1 if command.get("loop_once", True) else 0)
    # 获取算法设置
    time_unit_ms = settings["forced_coefficient_time_unit_ms"]  # 系数时间单位
    fine_step = settings["fine_step_ms"]                        # 精搜索步长
    # 判断轨迹类型
    if trajectory_run is not True:
        raise ValueError("当前算法仅支持强制轨迹")
    if not all(type(v) is bool for v in (reverse, nearest_start, use_specified_time)):
        raise ValueError("运行方向和启动方式必须为布尔值")
    validate_timelines(models, time_unit_ms)
    # 上位机转换准备指令时按 model_id 查找，不允许不同 PLC 复用同一编号
    if len({model["model_id"] for model in models}) != len(models):
        raise ValueError("上位机按 model_id 配对，模型编号不能重复")
    current_positions = read_current_positions(models, runtime)
    loop_count = get_effective_loop_count(models, loop_count, time_unit_ms)
    # 判断启动模式
    if use_specified_time:
        frame_selection_mode = "specified_frame"        # 指定帧启动
    elif not nearest_start:
        frame_selection_mode = "action_boundary"        # 正常启动
    elif stopped_time is not None:
        frame_selection_mode = "current_segment_first"  # 优先在停止时间所属段搜索
    else:
        frame_selection_mode = "directional_nearest"    # 全动作范围搜索
    # 确定公共接入时间帧
    if frame_selection_mode == "specified_frame":
        # 指定时间启动
        start, end = find_search_range(models, None, reverse)
        if type(specified_time) is not int or not start <= specified_time <= end:
            raise ValueError("指定时间必须是动作范围内的整数毫秒")
        selected_frame = specified_time
    elif frame_selection_mode == "action_boundary":
        # 正常启动，正向取首帧，反向取末帧
        start, end = find_search_range(models, None, reverse)
        selected_frame = end if reverse else start
    else:
        # 每次只搜索一个公共运动段，找到可执行帧就结束
        selected_frame = None
        prepared = prepare_search(models, current_positions, time_unit_ms, reverse, loop_count)
        for start, end in find_search_ranges(models, stopped_time, reverse, loop_count):
            selected_frame = find_nearest_frame(models, current_positions, start, end, reverse, time_unit_ms, fine_step, loop_count, prepared)
            if selected_frame is not None:
                break
    return build_nearest_result(models, current_positions, selected_frame, time_unit_ms, reverse, loop_count)


# 上位机和 C++ 均可使用统一入口，保留原算法函数名
calculate = calculate_nearest_entry

def main():
    """命令行只返回一份 UTF-8 JSON，计算失败时不输出可下发的数据"""
    try:
        if len(sys.argv) > 2:
            raise ValueError("仅接受一个 JSON 文件路径或 -")
        path = sys.argv[1] if len(sys.argv) == 2 else None
        data = json.loads(sys.stdin.buffer.read().decode("utf-8-sig")) if path == "-" else read_input(path)
        result = calculate(data)
        output = format_result(result) if path is None else json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    except Exception as exc:
        error = json.dumps({"message": str(exc)}, ensure_ascii=False)
        sys.stderr.buffer.write((error + "\n").encode("utf-8"))
        return 1
    sys.stdout.buffer.write((output + "\n").encode("utf-8"))
    return 0

if __name__ == "__main__":
    sys.exit(main())
