"""调速范围。单文件接口，Python 3.10+，仅使用标准库。
调用 calculate(data) 返回字典。命令行传 - 从标准输入读取 UTF-8 JSON，也可传入 JSON 路径。
无参数时读取同目录的 输入.json。只输出结果，不改输入。异常写入标准错误并返回退出码 1。
输入含 command、settings、models，使用上位机已完成业务类型映射和限速换算的模型。
command.trajectory_run 选择强制或非强制。输出为扁平对象，max_factor 为倍率，1.5 代表 150%。
仅当 unlimited 为 true 且 max_factor 为 null 时表示无限制。保留上位机原有校验，取有效上限中的较小值。
本文件仅计算调速范围，不用于运行中修改动作。
"""
import json
import sys
from pathlib import Path
import math
from math import isfinite

def read_input(parameter_path=None):
    """读取调速范围输入，默认使用脚本同目录的输入.json"""
    input_path = Path(parameter_path) if parameter_path is not None else Path(__file__).with_name("输入.json")
    with input_path.open("r", encoding="utf-8-sig") as file:
        return json.load(file)


def calculate_axis_state(t, a, b, c, d, e, f, time_scale):
    """计算单个虚轴在当前时刻的位置、速度和加速度"""
    pos = a + t * (b + t * (c + t * (d + t * (e + t * f))))
    vel = (b + t * (2*c + t * (3*d + t * (4*e + t * 5*f)))) * time_scale
    acc = (2*c + t * (6*d + t * (12*e + t * 20*f))) * time_scale**2
    return pos, vel, acc
def can_speed_up(models, time_unit_ms):
    """判断非强制轨迹是否允许升速"""
    if not models:
        raise ValueError("模型列表不能为空")
    # 遍历每一个模型
    for model in models:
        if not model["segments"]:
            raise ValueError("模型缺少运动段")
        # 单点、多级升降、无极旋转直接跳过
        if model["model_type"] in (2, 3, 4):
            continue
        if model["model_type"] not in (7, 9):
            raise ValueError("不支持的模型类型")
        # 遍历多点摆和XY多点摆的每一个运动段
        for segment in model["segments"]:
            pieces = segment.get("coefficient_segments", [segment])
            # 获取参与运动的虚轴，忽略整个运动段都静止的虚轴
            axes = [i for i in range(3) if any(p[k][i] != 0 for p in pieces for k in "bcdef")]
            # 只有一个虚轴运动，不存在同步性问题
            if len(axes) <= 1:
                continue
            # 遍历每一个运动阶段
            for p in pieces:
                duration = (p["end_frame"] - p["start_frame"]) / time_unit_ms
                reference = None
                # 遍历参与运动的虚轴
                for i in axes:
                    # 高阶曲线无法按照梯形速度判断同步
                    if p["d"][i] or p["e"][i] or p["f"][i]:
                        return False
                    b, c = p["b"][i], p["c"][i]
                    # 判断当前虚轴的运动状态
                    if c == 0:
                        phase = "静止" if b == 0 else "匀速"
                    else:
                        v0 = b
                        v1 = b + 2 * c * duration
                        tol = 1e-12 * max(abs(v0), abs(v1))
                        # 同一阶段内发生换向
                        if (v0 < -tol and v1 > tol) or (v0 > tol and v1 < -tol):
                            return False
                        phase = "加速" if abs(v1) > abs(v0) else "减速"
                    # 以第一个运动虚轴作为比较基准
                    if reference is None:
                        reference = phase
                    elif phase != reference:
                        return False
    return True
def calculate_axis_peak(duration, b, c, d, e, f, time_scale):
    """计算单个虚轴在当前运动阶段的最大速度、最大加速度、最大减速度"""
    if not all(map(isfinite, (duration, b, c, d, e, f, time_scale))):
        raise ValueError("运动参数必须是有限数值")
    if duration <= 0 or time_scale <= 0:
        raise ValueError("运动时间和时间转换系数必须大于0")
    scale2 = time_scale**2
    # 二次及以下的位置方程，直接计算起点和终点
    if d == e == f == 0:
        v0 = b
        v1 = b + 2 * c * duration
        peak_vel = max(abs(v0), abs(v1)) * time_scale
        a_abs = abs(2 * c) * scale2
        peak_acc = a_abs if v1 * c > 0 else 0.0
        peak_dec = a_abs if v0 * c < 0 else 0.0
        return peak_vel, peak_acc, peak_dec
    # 高阶位置方程
    # 速度方程
    def vel(t):
        return b + t * (2*c + t * (3*d + t * (4*e + t * 5*f)))
    # 加速度方程
    def acc(t):
        return 2*c + t * (6*d + t * (12*e + t * 20*f))
    # 加加速度方程
    def jerk(t):
        return 6*d + t * (24*e + t * 60*f)
    # 在每个单调区间内使用二分法求零点
    def add_roots(times, func):
        points = set(times)
        for left, right in zip(times, times[1:]):
            vl, vr = func(left), func(right)
            # 两端没有发生符号变化
            if not (vl < 0 < vr or vr < 0 < vl):
                continue
            # 二分法求解零点
            for _ in range(60):
                mid = (left + right) / 2
                if mid == left or mid == right:
                    break
                vm = func(mid)
                if vm == 0:
                    left = right = mid
                    break
                if (vm > 0) == (vl > 0):
                    left = mid
                else:
                    right = mid
            points.add((left + right) / 2)
        return sorted(points)
    # 初始化起始时间和结束时间
    times = [0.0, duration]
    # 求加加速度方程的顶点，划分单调区间
    if f != 0:
        t = -e / (5 * f)
        if 0 < t < duration:
            times.insert(1, t)
    # 求加速度极值点
    times = add_roots(times, jerk)
    # 求速度极值点
    times = add_roots(times, acc)
    # 计算最大速度
    peak_vel = max(abs(vel(t)) for t in times) * time_scale
    # 求速度零点，划分加速和减速区间
    times = add_roots(times, vel)
    # 初始化最大加速度和最大减速度
    peak_acc = peak_dec = 0.0
    # 遍历每一个区间
    for left, right in zip(times, times[1:]):
        mid = (left + right) / 2
        peak = max(abs(acc(left)), abs(acc(right))) * scale2
        # 速度和加速度同向为加速，反向为减速
        if vel(mid) * acc(mid) > 0:
            peak_acc = max(peak_acc, peak)
        else:
            peak_dec = max(peak_dec, peak)
    return peak_vel, peak_acc, peak_dec


def calculate_multi_motor_peak(model, peak_v, time_unit_ms):
    """7 型普通多点摆。P 为倾角，Y 为倾斜方向角。返回原速下实轴峰速上界（mm/s）。"""
    import heapq

    # 1. 检查模型和吊点，取出本次要计算的全部运动阶段
    if model["model_type"] != 7:
        raise ValueError("普通多点摆函数只接受 7 型模型")
    if type(time_unit_ms) not in (int, float) or not isfinite(time_unit_ms) or time_unit_ms <= 0:
        raise ValueError("系数时间单位必须大于0")
    if len(peak_v) != 3 or not all(isfinite(v) and v >= 0 for v in peak_v):
        raise ValueError("虚轴速度峰值无效")
    base1, base2, height = model["Baseheight1"], model["Baseheight2"], model["maxheight"]
    beta_init = model.get("betainit", 0.0)
    if not all(map(isfinite, (base1, base2, height, beta_init))) or height <= 0:
        raise ValueError("高度或初始角度无效")
    if not ((base1 > 0 and base2 == 0) or (base1 == 0 and base2 > 0)):
        raise ValueError("两个基准高度应一个为正数，另一个为零")

    points = model["point_init_pos"]
    if len(points) != model["motor_num"] or len(points) < 3:
        raise ValueError("吊点数量无效或与电机数不一致")
    if any(len(pt) not in (2, 3) or not all(map(isfinite, pt)) for pt in points):
        raise ValueError("吊点坐标无效")
    points = [(pt[0], pt[1], pt[2] if len(pt) == 3 else 0.0) for pt in points]
    # 主循环已检查每个系数阶段的时间，并按同一批阶段计算了 peak_v
    stages = [p for s in model["segments"] for p in s.get("coefficient_segments", [s])]
    if not stages or any(len(s["a"]) != 3 or not all(map(isfinite, s["a"])) for s in stages):
        raise ValueError("运动阶段为空或起点无效")

    # 吊点可能乱序或位于凸包内部，先构造逆时针凸包
    ordered = sorted(set((pt[0], pt[1]) for pt in points))
    hull = []
    for sequence in (ordered, reversed(ordered)):
        chain = []
        for x, y in sequence:
            while len(chain) >= 2:
                x1, y1 = chain[-2]
                x2, y2 = chain[-1]
                if (x2 - x1) * (y - y1) > (y2 - y1) * (x - x1):
                    break
                chain.pop()
            chain.append((x, y))
        hull.extend(chain[:-1])
    if len(hull) < 3:
        raise ValueError("吊点不能全部共线")
    for (x, y), (u, v) in zip(hull, hull[1:] + hull[:1]):
        if x * v - y * u <= 0:
            raise ValueError("模型中心必须严格位于吊点凸包内")

    vh, vp, _ = peak_v
    # 平台始终水平时，改变方向角不会改变绳长
    if not any(peak_v) or (vp == 0 and all(s["a"][1] == 0 for s in stages)):
        return float(vh)

    # 2. 区间运算，保留整段曲线可能达到的范围
    class _Interval:
        """双精度区间，每次运算向外扩一格，避免把计算范围向内舍入。"""
        __slots__ = ("lo", "hi")

        def __init__(self, lo, hi=None):
            self.lo = float(lo)
            self.hi = self.lo if hi is None else float(hi)
            if not (-math.inf < self.lo <= self.hi < math.inf):
                raise ValueError('精算区间无效或数值溢出')

        @staticmethod
        def outward(lo, hi):
            return _Interval(math.nextafter(lo, -math.inf), math.nextafter(hi, math.inf))

        def __add__(self, other):
            if not isinstance(other, _Interval):
                other = _Interval(other)
            if self.lo == self.hi == 0:
                return other
            if other.lo == other.hi == 0:
                return self
            return self.outward(self.lo + other.lo, self.hi + other.hi)

        __radd__ = __add__

        def __neg__(self):
            return _Interval(-self.hi, -self.lo)

        def __sub__(self, other):
            return self + (-other if isinstance(other, _Interval) else -float(other))

        def __mul__(self, other):
            if not isinstance(other, _Interval):
                other = _Interval(other)
            if self.lo == self.hi == 0 or other.lo == other.hi == 0:
                return _Interval(0)
            values = (self.lo*other.lo, self.lo*other.hi, self.hi*other.lo, self.hi*other.hi)
            return self.outward(min(values), max(values))

        __rmul__ = __mul__

        def __truediv__(self, other):
            if not isinstance(other, _Interval):
                other = _Interval(other)
            if other.lo <= 0 <= other.hi:
                raise ValueError("速度上界的区间除数包含0")
            if self.lo == self.hi == 0:
                return _Interval(0)
            # 直接相除，避免先取倒数时小尺寸溢出；也减少中间区间对象。
            values = (self.lo/other.lo, self.lo/other.hi, self.hi/other.lo, self.hi/other.hi)
            return self.outward(min(values), max(values))

        def square(self):
            lower = 0.0 if self.lo <= 0 <= self.hi else min(self.lo*self.lo, self.hi*self.hi)
            upper = max(self.lo*self.lo, self.hi*self.hi)
            result = self.outward(lower, upper)
            result.lo = max(0.0, result.lo)
            return result

        def sqrt(self):
            result = self.outward(math.sqrt(max(0.0, self.lo)), math.sqrt(max(0.0, self.hi)))
            result.lo = max(0.0, result.lo)
            return result

        def max_abs(self):
            return max(abs(self.lo), abs(self.hi))

        def min_abs(self):
            return 0.0 if self.lo <= 0 <= self.hi else min(abs(self.lo), abs(self.hi))

        def trig(self, cosine=False):
            if self.lo == self.hi == 0:
                return _Interval(1 if cosine else 0)
            # 扫描端点和区间内的三角函数极值；大角度直接用[-1,1]保守包围。
            if self.hi-self.lo >= 2*math.pi or max(abs(self.lo), abs(self.hi)) > 1e6:
                return _Interval(-1, 1)
            function = math.cos if cosine else math.sin
            values = [function(self.lo), function(self.hi)]
            first = math.floor(self.lo/(math.pi/2))-1
            last = math.ceil(self.hi/(math.pi/2))+1
            pi_range = _Interval(math.pi)
            # 对libm三角函数端点和pi常量外扩8 ulp；这是本平台数值包围策略。
            for _ in range(8):
                pi_range = pi_range.outward(pi_range.lo, pi_range.hi)
            for k in range(first, last+1):
                critical = pi_range * (k/2)
                if critical.lo <= self.hi and critical.hi >= self.lo:
                    values.append((1, 0, -1, 0)[k % 4] if cosine else (0, 1, 0, -1)[k % 4])
            lo, hi = min(values), max(values)
            for _ in range(8):
                lo, hi = math.nextafter(lo, -math.inf), math.nextafter(hi, math.inf)
            return _Interval(max(-1.0, lo), min(1.0, hi))

        def power(self, exponent):
            # 0 <= rho <= 1，底数越大、指数越小时幂越大
            result = _Interval(self.lo ** exponent.hi, self.hi ** exponent.lo)
            for _ in range(8):
                result = _Interval.outward(result.lo, result.hi)
            return _Interval(max(0, result.lo), min(1, result.hi))

    # 记录凸包各边到原点的距离范围，便于求倾斜方向与边界的交点
    edges = []
    for (x, y), (x2, y2) in zip(hull, hull[1:] + hull[:1]):
        dx, dy = _Interval(x2) - x, _Interval(y2) - y
        cross = _Interval(x) * y2 - _Interval(y) * x2
        if cross.lo <= 0:
            raise ValueError("凸包边与模型中心过近")
        r_min = (cross / (dx.square() + dy.square()).sqrt()).lo
        r_max = max((_Interval(a).square() + _Interval(b).square()).sqrt().hi for a, b in ((x, y), (x2, y2)))
        edges.append((x, y, dx, dy, cross, cross / _Interval(r_min, r_max)))

    # 3. 计算凸包交点、水平偏移和偏移速度
    def edge_motion(sy, cy, dbeta, p, dp, distance, speed):
        """沿当前方向与凸包求交，保留经过顶点时两侧的偏移变化率。"""
        for x, y, dx, dy, cross, valid_den in edges:
            den = sy * dy - cy * dx
            lo, hi = max(den.lo, valid_den.lo), min(den.hi, valid_den.hi)
            if lo > hi:
                continue
            den = _Interval(lo, hi)
            u = (cy * x - sy * y) / den
            if u.hi < 0 or u.lo > 1:
                continue
            radius = cross / den
            dr = -(radius.square() / cross) * (cy * dy + sy * dx) * dbeta

            sign = _Interval(-1, 1) if p.lo < 0 < p.hi else _Interval(-1 if p.hi <= 0 else 1)
            ratio = _Interval(p.min_abs(), p.max_abs()) / 1.5707963
            if ratio.lo >= 1:
                yield sign * radius, sign * dr
                continue
            n_raw = _Interval(1.73) + 0.52 * (distance / radius)
            if n_raw.hi <= 1:
                raise ValueError("参考高度异常，无法确定水平偏移速度上界")
            if n_raw.lo <= 1:
                yield None  # 区间可能太宽，交给外层继续细分
                return
            n = _Interval(min(100, n_raw.lo), min(100, n_raw.hi))
            dn = 0.52 * (speed / radius - distance * dr / radius.square())
            if n_raw.lo >= 100:
                dn = _Interval(0)
            elif n_raw.hi >= 100:
                dn = _Interval(min(0, dn.lo), max(0, dn.hi))

            rho = _Interval(max(0, ratio.lo), min(1, ratio.hi))
            weight = rho.power(n)
            # 求 rho**n * log(rho) 的范围。rho=0 的极限是 0，内部极值在 exp(-1/n)
            ends = (rho.lo, rho.hi)
            logs = [math.log(r) if r else 0.0 for r in ends]
            lo = min(r ** n.lo * log_r for r, log_r in zip(ends, logs))
            hi = max(r ** n.hi * log_r for r, log_r in zip(ends, logs))
            if rho.lo <= math.exp(-1 / n.lo) <= rho.hi:
                lo = min(lo, -1 / (math.e * n.lo))
            weight_log = _Interval(lo, hi)
            for _ in range(16):
                weight_log = _Interval.outward(weight_log.lo, weight_log.hi)

            offset = sign * radius * weight
            velocity = sign * (dr * weight + radius * weight_log * dn)
            velocity += radius * n * rho.power(n - 1) * (dp / 1.5707963)
            if ratio.hi >= 1:
                saturated = sign * dr
                velocity = _Interval(min(velocity.lo, saturated.lo), max(velocity.hi, saturated.hi))
            yield offset, velocity

    # 4. 根据三个虚轴的位姿和速度，计算每个吊点的绳长变化率
    # 同时覆盖 PLC 的圆周率常量和 Python 的 math.pi
    radians = _Interval(3.1415926, math.pi) / 180.0
    zero = _Interval(0)

    def forward(curves):
        """普通多点摆正解。沿倾斜方向投影后，绳向量只需水平、垂直两个分量。"""
        h, pitch, yaw, dh, dpitch, dyaw = (_Interval(min(v.lo for v in row), max(v.hi for v in row)) for row in curves)
        distance = h + base1 if base1 else _Interval(base2) + height - h
        speed = dh if base1 else -dh
        p, dp = -pitch * radians, -dpitch * radians
        beta, dbeta = -(yaw + beta_init) * radians, -dyaw * radians
        sp, cp = p.trig(), p.trig(True)
        sy, cy = beta.trig(), beta.trig(True)
        lower, upper = math.inf, 0.0
        for motion in edge_motion(sy, cy, dbeta, p, dp, distance, speed):
            if motion is None:
                return 0.0, math.inf
            offset, doffset = motion
            edge_lower = 0.0
            for x, y, z in points:
                t = sy * x + cy * y
                dt = (cy * x - sy * y) * dbeta
                X = (cp - 1) * t - sp * z + offset
                Z = sp * t + (cp - 1) * z - distance
                dX = -sp * dp * t + (cp - 1) * dt - cp * dp * z + doffset
                dZ = cp * dp * t + sp * dt - sp * dp * z - speed
                Y, dY = zero, zero

                # 速度等于绳向量的变化率在绳方向上的投影绝对值
                norm = math.nextafter(math.hypot(dX.max_abs(), dY.max_abs(), dZ.max_abs()), math.inf)
                # 选离零最远的分量作分母，减小区间误差
                if X.min_abs() > Z.min_abs():
                    X, Z, dX, dZ = Z, X, dZ, dX
                if Y.min_abs() > Z.min_abs():
                    Y, Z, dY, dZ = Z, Y, dZ, dY
                if Z.min_abs() == 0:
                    low, high = 0.0, norm
                else:
                    rx, ry = X / Z, Y / Z
                    projected = (dZ + rx * dX + ry * dY) / (_Interval(1) + rx.square() + ry.square()).sqrt()
                    low, high = projected.min_abs(), min(projected.max_abs(), norm)
                edge_lower, upper = max(edge_lower, low), max(upper, high)
            lower = min(lower, edge_lower)
        if not isfinite(lower):
            raise ValueError("当前方向找不到凸包交点")
        return lower, upper

    # 5. 把五次位置多项式和它的导数转成贝塞尔控制点，包住整个阶段的取值
    def controls(coeffs, powers):
        while len(coeffs) > 1 and coeffs[-1].lo == coeffs[-1].hi == 0:
            coeffs.pop()
        degree = len(coeffs) - 1
        for k in range(1, degree + 1):
            coeffs[k] = coeffs[k] * powers[k]
        row = []
        for i in range(degree + 1):
            value = _Interval(0)
            for k in range(i + 1):
                value += coeffs[k] * (_Interval(math.comb(i, k)) / math.comb(degree, k))
            row.append(value)
        return row

    def split(row):
        # 从时间中点精确分成左右两条子曲线，不做逐毫秒采样
        left, right = [row[0]], [row[-1]]
        while len(row) > 1:
            row = [(a + b) * 0.5 for a, b in zip(row, row[1:])]
            left.append(row[0])
            right.append(row[-1])
        return left, right[::-1]

    # 6. 所有阶段共用一个队列，优先收紧速度上界最高的时间区间
    queue = []
    best = 0.0
    sequence = 0
    rate = _Interval(1000) / time_unit_ms
    for piece in stages:
        duration = (_Interval(piece["end_frame"]) - piece["start_frame"]) / time_unit_ms
        powers = [_Interval(1)]
        for _ in range(5):
            powers.append(powers[-1] * duration)
        positions, velocities = [], []
        for axis in range(3):
            coeffs = [_Interval(piece[key][axis]) for key in "abcdef"]
            derivative = [coeffs[k] * k * rate for k in range(1, 6)]
            positions.append(controls(coeffs, powers))
            velocities.append(controls(derivative, powers))
        curves = positions + velocities
        low, high = forward(curves)
        best = max(best, low)
        sequence += 1
        heapq.heappush(queue, (-high, sequence, curves))

    # 目标相对精度 0.01%。达到细分上限也只返回现有上界，不能用采样最大值代替
    for _ in range(4096):
        upper = -queue[0][0]
        if upper - best <= max(1e-9, best * 1e-4):
            break
        _, _, curves = heapq.heappop(queue)
        for child in zip(*(split(row) for row in curves)):
            low, high = forward(child)
            best = max(best, low)
            sequence += 1
            heapq.heappush(queue, (-min(upper, high), sequence, child))
    result = max(best, -queue[0][0])
    if not math.isfinite(result):
        raise ValueError("无法确定有限的实轴速度上界，请检查参考高度及轨迹系数")
    return result

def calculate_xy_motor_peak(model, peak_v, time_unit_ms):
    """9 型 XY 多点摆。P、Y 分别为绕 X、Y 轴的倾角。返回原速下实轴峰速上界（mm/s）。"""
    import heapq

    # 1. 检查模型和吊点，取出本次要计算的全部运动阶段
    if model["model_type"] != 9:
        raise ValueError("XY 多点摆函数只接受 9 型模型")
    if type(time_unit_ms) not in (int, float) or not isfinite(time_unit_ms) or time_unit_ms <= 0:
        raise ValueError("系数时间单位必须大于0")
    if len(peak_v) != 3 or not all(isfinite(v) and v >= 0 for v in peak_v):
        raise ValueError("虚轴速度峰值无效")
    base1, base2, height = model["Baseheight1"], model["Baseheight2"], model["maxheight"]
    beta_init = model.get("betainit", 0.0)
    if not all(map(isfinite, (base1, base2, height, beta_init))) or height <= 0:
        raise ValueError("高度或初始角度无效")
    if not ((base1 > 0 and base2 == 0) or (base1 == 0 and base2 > 0)):
        raise ValueError("两个基准高度应一个为正数，另一个为零")

    points = model["point_init_pos"]
    if len(points) != model["motor_num"] or len(points) < 2:
        raise ValueError("吊点数量无效或与电机数不一致")
    if any(len(pt) not in (2, 3) or not all(map(isfinite, pt)) for pt in points):
        raise ValueError("吊点坐标无效")
    points = [(pt[0], pt[1], pt[2] if len(pt) == 3 else 0.0) for pt in points]
    # 主循环已检查每个系数阶段的时间，并按同一批阶段计算了 peak_v
    stages = [p for s in model["segments"] for p in s.get("coefficient_segments", [s])]
    if not stages or any(len(s["a"]) != 3 or not all(map(isfinite, s["a"])) for s in stages):
        raise ValueError("运动阶段为空或起点无效")

    vh, vp, vy = peak_v
    two_points = len(points) == 2
    if two_points:
        (x1, y1, z1), (x2, y2, z2) = points
        on_x = y1 == y2 == 0 and x1 != x2 and min(x1, x2) <= 0 <= max(x1, x2)
        on_y = x1 == x2 == 0 and y1 != y2 and min(y1, y2) <= 0 <= max(y1, y2)
        if z1 != 0 or z2 != 0 or not (on_x or on_y):
            raise ValueError("XY 双吊点必须位于同一坐标轴上且线段包含原点")
    else:
        # 吊点可能乱序或位于凸包内部，先构造逆时针凸包
        ordered = sorted(set((pt[0], pt[1]) for pt in points))
        hull = []
        for sequence in (ordered, reversed(ordered)):
            chain = []
            for x, y in sequence:
                while len(chain) >= 2:
                    x1, y1 = chain[-2]
                    x2, y2 = chain[-1]
                    if (x2 - x1) * (y - y1) > (y2 - y1) * (x - x1):
                        break
                    chain.pop()
                chain.append((x, y))
            hull.extend(chain[:-1])
        if len(hull) < 3:
            raise ValueError("吊点不能全部共线")
        for (x, y), (u, v) in zip(hull, hull[1:] + hull[:1]):
            if x * v - y * u <= 0:
                raise ValueError("模型中心必须严格位于吊点凸包内")

    if not any(peak_v):
        return 0.0
    level = vp == 0 and all(s["a"][1] == 0 for s in stages)
    roll_zero = vy == 0 and all(s["a"][2] + beta_init == 0 for s in stages)
    if level and roll_zero:
        return float(vh)
    # 双吊点都落在旋转轴线上时，绕该轴的转动不改变绳长
    if two_points and ((on_x and roll_zero) or (on_y and level)):
        return float(vh)

    # 2. 区间运算，保留整段曲线可能达到的范围
    class _Interval:
        """双精度区间，每次运算向外扩一格，避免把计算范围向内舍入。"""
        __slots__ = ("lo", "hi")

        def __init__(self, lo, hi=None):
            self.lo = float(lo)
            self.hi = self.lo if hi is None else float(hi)
            if not (-math.inf < self.lo <= self.hi < math.inf):
                raise ValueError('精算区间无效或数值溢出')

        @staticmethod
        def outward(lo, hi):
            return _Interval(math.nextafter(lo, -math.inf), math.nextafter(hi, math.inf))

        def __add__(self, other):
            if not isinstance(other, _Interval):
                other = _Interval(other)
            if self.lo == self.hi == 0:
                return other
            if other.lo == other.hi == 0:
                return self
            return self.outward(self.lo + other.lo, self.hi + other.hi)

        __radd__ = __add__

        def __neg__(self):
            return _Interval(-self.hi, -self.lo)

        def __sub__(self, other):
            return self + (-other if isinstance(other, _Interval) else -float(other))

        def __mul__(self, other):
            if not isinstance(other, _Interval):
                other = _Interval(other)
            if self.lo == self.hi == 0 or other.lo == other.hi == 0:
                return _Interval(0)
            values = (self.lo*other.lo, self.lo*other.hi, self.hi*other.lo, self.hi*other.hi)
            return self.outward(min(values), max(values))

        __rmul__ = __mul__

        def __truediv__(self, other):
            if not isinstance(other, _Interval):
                other = _Interval(other)
            if other.lo <= 0 <= other.hi:
                raise ValueError("速度上界的区间除数包含0")
            if self.lo == self.hi == 0:
                return _Interval(0)
            # 直接相除，避免先取倒数时小尺寸溢出；也减少中间区间对象。
            values = (self.lo/other.lo, self.lo/other.hi, self.hi/other.lo, self.hi/other.hi)
            return self.outward(min(values), max(values))

        def square(self):
            lower = 0.0 if self.lo <= 0 <= self.hi else min(self.lo*self.lo, self.hi*self.hi)
            upper = max(self.lo*self.lo, self.hi*self.hi)
            result = self.outward(lower, upper)
            result.lo = max(0.0, result.lo)
            return result

        def sqrt(self):
            result = self.outward(math.sqrt(max(0.0, self.lo)), math.sqrt(max(0.0, self.hi)))
            result.lo = max(0.0, result.lo)
            return result

        def max_abs(self):
            return max(abs(self.lo), abs(self.hi))

        def min_abs(self):
            return 0.0 if self.lo <= 0 <= self.hi else min(abs(self.lo), abs(self.hi))

        def trig(self, cosine=False):
            if self.lo == self.hi == 0:
                return _Interval(1 if cosine else 0)
            # 扫描端点和区间内的三角函数极值；大角度直接用[-1,1]保守包围。
            if self.hi-self.lo >= 2*math.pi or max(abs(self.lo), abs(self.hi)) > 1e6:
                return _Interval(-1, 1)
            function = math.cos if cosine else math.sin
            values = [function(self.lo), function(self.hi)]
            first = math.floor(self.lo/(math.pi/2))-1
            last = math.ceil(self.hi/(math.pi/2))+1
            pi_range = _Interval(math.pi)
            # 对libm三角函数端点和pi常量外扩8 ulp；这是本平台数值包围策略。
            for _ in range(8):
                pi_range = pi_range.outward(pi_range.lo, pi_range.hi)
            for k in range(first, last+1):
                critical = pi_range * (k/2)
                if critical.lo <= self.hi and critical.hi >= self.lo:
                    values.append((1, 0, -1, 0)[k % 4] if cosine else (0, 1, 0, -1)[k % 4])
            lo, hi = min(values), max(values)
            for _ in range(8):
                lo, hi = math.nextafter(lo, -math.inf), math.nextafter(hi, math.inf)
            return _Interval(max(-1.0, lo), min(1.0, hi))

        def power(self, exponent):
            # 0 <= rho <= 1，底数越大、指数越小时幂越大
            result = _Interval(self.lo ** exponent.hi, self.hi ** exponent.lo)
            for _ in range(8):
                result = _Interval.outward(result.lo, result.hi)
            return _Interval(max(0, result.lo), min(1, result.hi))

    # 记录凸包各边到原点的距离范围，便于求倾斜方向与边界的交点
    edges = []
    min_radius, max_radius = math.inf, 0.0
    if not two_points:
        for (x, y), (x2, y2) in zip(hull, hull[1:] + hull[:1]):
            dx, dy = _Interval(x2) - x, _Interval(y2) - y
            cross = _Interval(x) * y2 - _Interval(y) * x2
            if cross.lo <= 0:
                raise ValueError("凸包边与模型中心过近")
            r_min = (cross / (dx.square() + dy.square()).sqrt()).lo
            r_max = max((_Interval(a).square() + _Interval(b).square()).sqrt().hi for a, b in ((x, y), (x2, y2)))
            min_radius, max_radius = min(min_radius, r_min), max(max_radius, r_max)
            edges.append((x, y, dx, dy, cross, cross / _Interval(r_min, r_max)))

    # 3. 计算凸包交点、水平偏移和偏移速度
    def edge_motion(sy, cy, dbeta, p, dp, distance, speed):
        """沿当前方向与凸包求交，保留经过顶点时两侧的偏移变化率。"""
        for x, y, dx, dy, cross, valid_den in edges:
            den = sy * dy - cy * dx
            lo, hi = max(den.lo, valid_den.lo), min(den.hi, valid_den.hi)
            if lo > hi:
                continue
            den = _Interval(lo, hi)
            u = (cy * x - sy * y) / den
            if u.hi < 0 or u.lo > 1:
                continue
            radius = cross / den
            dr = -(radius.square() / cross) * (cy * dy + sy * dx) * dbeta

            sign = _Interval(-1, 1) if p.lo < 0 < p.hi else _Interval(-1 if p.hi <= 0 else 1)
            ratio = _Interval(p.min_abs(), p.max_abs()) / 1.5707963
            if ratio.lo >= 1:
                yield sign * radius, sign * dr
                continue
            n_raw = _Interval(1.73) + 0.52 * (distance / radius)
            if n_raw.hi <= 1:
                raise ValueError("参考高度异常，无法确定水平偏移速度上界")
            if n_raw.lo <= 1:
                yield None  # 区间可能太宽，交给外层继续细分
                return
            n = _Interval(min(100, n_raw.lo), min(100, n_raw.hi))
            dn = 0.52 * (speed / radius - distance * dr / radius.square())
            if n_raw.lo >= 100:
                dn = _Interval(0)
            elif n_raw.hi >= 100:
                dn = _Interval(min(0, dn.lo), max(0, dn.hi))

            rho = _Interval(max(0, ratio.lo), min(1, ratio.hi))
            weight = rho.power(n)
            # 求 rho**n * log(rho) 的范围。rho=0 的极限是 0，内部极值在 exp(-1/n)
            ends = (rho.lo, rho.hi)
            logs = [math.log(r) if r else 0.0 for r in ends]
            lo = min(r ** n.lo * log_r for r, log_r in zip(ends, logs))
            hi = max(r ** n.hi * log_r for r, log_r in zip(ends, logs))
            if rho.lo <= math.exp(-1 / n.lo) <= rho.hi:
                lo = min(lo, -1 / (math.e * n.lo))
            weight_log = _Interval(lo, hi)
            for _ in range(16):
                weight_log = _Interval.outward(weight_log.lo, weight_log.hi)

            offset = sign * radius * weight
            velocity = sign * (dr * weight + radius * weight_log * dn)
            velocity += radius * n * rho.power(n - 1) * (dp / 1.5707963)
            if ratio.hi >= 1:
                saturated = sign * dr
                velocity = _Interval(min(velocity.lo, saturated.lo), max(velocity.hi, saturated.hi))
            yield offset, velocity

    def xy_offsets(sp, cp, sr, cr, dp, dr, distance, speed):
        """XY 多点摆从两个倾角计算合成倾角、偏移方向和水平偏移速度。"""
        zero = _Interval(0)
        if two_points:
            yield zero, zero, zero, zero
            return

        nx, ny = -sr * cp, sp
        dnx, dny = -cr * dr * cp + sr * sp * dp, cp * dp
        sine = (nx.square() + ny.square()).sqrt()
        cosine = cp * cr
        tilt = _Interval.outward(math.atan2(sine.lo, cosine.hi), math.atan2(sine.hi, cosine.lo))
        if tilt.lo <= 1e-8:
            yield zero, zero, zero, zero
            if tilt.hi <= 1e-8:
                return

        if sine.lo <= 0:
            # 合成倾角可能为零。直接限制偏移和速度，避免方向角求导时除以零
            n = _Interval(1.73) + 0.52 * (distance / _Interval(min_radius, max_radius))
            if n.lo <= 1 or cosine.lo <= 0:
                yield None
                return
            n0, n1 = min(100, n.lo), min(100, n.hi)
            rho = min(1.0, tilt.hi / 1.5707963)
            slope = max_radius ** 2 / min_radius
            w = math.hypot(dnx.max_abs(), dny.max_abs())
            scale = math.pi / (2 * 1.5707963)

            def log_peak(power):
                t = min(rho, math.exp(-1 / power))
                return -(t ** power) * math.log(t) if t > 0 else 1 / (math.e * power)

            pos = max_radius * rho ** n0
            vel = (slope + max_radius) * w * scale * rho ** (n0 - 1)
            vel += 0.52 * (speed.max_abs() * log_peak(n0) + distance.max_abs() * slope * w * scale * log_peak(n0 - 1) / min_radius)
            vel += max_radius * n1 * rho ** (n0 - 1) * w / (cosine.lo * 1.5707963)
            for _ in range(32):
                pos, vel = math.nextafter(pos, math.inf), math.nextafter(vel, math.inf)
            yield _Interval(-pos, pos), _Interval(-pos, pos), _Interval(-vel, vel), _Interval(-vel, vel)
            return

        sy, cy = nx / sine, ny / sine
        dbeta = (ny * dnx - nx * dny) / sine.square()
        dtilt = (sp * cr * dp + cp * sr * dr) / sine
        for motion in edge_motion(sy, cy, dbeta, tilt, dtilt, distance, speed):
            if motion is None:
                yield None
                return
            offset, doffset = motion
            yield sy * offset, cy * offset, cy * dbeta * offset + sy * doffset, -sy * dbeta * offset + cy * doffset

    # 4. 根据三个虚轴的位姿和速度，计算每个吊点的绳长变化率
    # 同时覆盖 PLC 的圆周率常量和 Python 的 math.pi
    radians = _Interval(3.1415926, math.pi) / 180.0

    def forward(curves):
        """XY 多点摆正解。先绕固定 X 轴，再绕固定 Y 轴，最后叠加水平偏移。"""
        h, pitch, roll, dh, dpitch, droll = (_Interval(min(v.lo for v in row), max(v.hi for v in row)) for row in curves)
        distance = h + base1 if base1 else _Interval(base2) + height - h
        speed = dh if base1 else -dh
        p, dp = -pitch * radians, -dpitch * radians
        r, dr = -(roll + beta_init) * radians, -droll * radians
        if max(p.max_abs(), r.max_abs()) >= math.pi / 2:
            if max(p.min_abs(), r.min_abs()) >= math.pi / 2:
                raise ValueError("XY 多点摆的两个倾角都须在 (-90°, 90°) 内")
            return 0.0, math.inf
        sp, cp = p.trig(), p.trig(True)
        sr, cr = r.trig(), r.trig(True)
        lower, upper = math.inf, 0.0
        for motion in xy_offsets(sp, cp, sr, cr, dp, dr, distance, speed):
            if motion is None:
                return 0.0, math.inf
            ox, oy, dox, doy = motion
            edge_lower = 0.0
            for x, y, z in points:
                y1, z1 = cp * y - sp * z, sp * y + cp * z
                X = cr * x + sr * z1 - x + ox
                Y = y1 - y + oy
                Z = -sr * x + cr * z1 - z - distance
                dX = (-sr * x + cr * z1) * dr + sr * y1 * dp + dox
                dY = -z1 * dp + doy
                dZ = (-cr * x - sr * z1) * dr + cr * y1 * dp - speed

                # 速度等于绳向量的变化率在绳方向上的投影绝对值
                norm = math.nextafter(math.hypot(dX.max_abs(), dY.max_abs(), dZ.max_abs()), math.inf)
                # 选离零最远的分量作分母，减小区间误差
                if X.min_abs() > Z.min_abs():
                    X, Z, dX, dZ = Z, X, dZ, dX
                if Y.min_abs() > Z.min_abs():
                    Y, Z, dY, dZ = Z, Y, dZ, dY
                if Z.min_abs() == 0:
                    low, high = 0.0, norm
                else:
                    rx, ry = X / Z, Y / Z
                    projected = (dZ + rx * dX + ry * dY) / (_Interval(1) + rx.square() + ry.square()).sqrt()
                    low, high = projected.min_abs(), min(projected.max_abs(), norm)
                edge_lower, upper = max(edge_lower, low), max(upper, high)
            lower = min(lower, edge_lower)
        if not isfinite(lower):
            raise ValueError("当前方向找不到凸包交点")
        return lower, upper

    # 5. 把五次位置多项式和它的导数转成贝塞尔控制点，包住整个阶段的取值
    def controls(coeffs, powers):
        while len(coeffs) > 1 and coeffs[-1].lo == coeffs[-1].hi == 0:
            coeffs.pop()
        degree = len(coeffs) - 1
        for k in range(1, degree + 1):
            coeffs[k] = coeffs[k] * powers[k]
        row = []
        for i in range(degree + 1):
            value = _Interval(0)
            for k in range(i + 1):
                value += coeffs[k] * (_Interval(math.comb(i, k)) / math.comb(degree, k))
            row.append(value)
        return row

    def split(row):
        # 从时间中点精确分成左右两条子曲线，不做逐毫秒采样
        left, right = [row[0]], [row[-1]]
        while len(row) > 1:
            row = [(a + b) * 0.5 for a, b in zip(row, row[1:])]
            left.append(row[0])
            right.append(row[-1])
        return left, right[::-1]

    # 6. 所有阶段共用一个队列，优先收紧速度上界最高的时间区间
    queue = []
    best = 0.0
    sequence = 0
    rate = _Interval(1000) / time_unit_ms
    for piece in stages:
        duration = (_Interval(piece["end_frame"]) - piece["start_frame"]) / time_unit_ms
        powers = [_Interval(1)]
        for _ in range(5):
            powers.append(powers[-1] * duration)
        positions, velocities = [], []
        for axis in range(3):
            coeffs = [_Interval(piece[key][axis]) for key in "abcdef"]
            derivative = [coeffs[k] * k * rate for k in range(1, 6)]
            positions.append(controls(coeffs, powers))
            velocities.append(controls(derivative, powers))
        curves = positions + velocities
        low, high = forward(curves)
        best = max(best, low)
        sequence += 1
        heapq.heappush(queue, (-high, sequence, curves))

    # 目标相对精度 0.01%。达到细分上限也只返回现有上界，不能用采样最大值代替
    for _ in range(4096):
        upper = -queue[0][0]
        if upper - best <= max(1e-9, best * 1e-4):
            break
        _, _, curves = heapq.heappop(queue)
        for child in zip(*(split(row) for row in curves)):
            low, high = forward(child)
            best = max(best, low)
            sequence += 1
            heapq.heappush(queue, (-min(upper, high), sequence, child))
    result = max(best, -queue[0][0])
    if not math.isfinite(result):
        raise ValueError("无法确定有限的实轴速度上界，请检查参考高度及轨迹系数")
    return result


def calculate_range(data):
    """直接返回供上位机读取的调速范围对象，不覆盖输入。"""
    if type(data["command"]["trajectory_run"]) is not bool:
        raise ValueError("trajectory_run 必须为布尔值")
    trajectory_run = data["command"]["trajectory_run"]              # True 强制轨迹，False 非强制轨迹
    time_unit_ms = data["settings"]["forced_coefficient_time_unit_ms"]  # 系数时间单位（毫秒）
    if type(time_unit_ms) not in (int, float) or not isfinite(time_unit_ms) or time_unit_ms <= 0:
        raise ValueError("系数时间单位必须大于0")
    time_scale = 1000 / time_unit_ms  # 时间单位转换系数
    models = data["models"]                                        # 模型列表
    if not models:
        raise ValueError("模型列表不能为空")

    # 判断轨迹运行方式
    if trajectory_run:
        # 强制轨迹，直接计算最大调速倍率
        allow_speed_up = True
    else:
        # 非强制轨迹，判断是否允许升速
        allow_speed_up = can_speed_up(models, time_unit_ms)

    # 同步不通过时只限制升速，仍须核算是否连 100% 都会超限。
    max_factor = float("inf") if allow_speed_up else 1.0

    # 遍历每一个模型
    for model in models:
        model_id = model["model_id"]                      # 模型ID
        model_type = model["model_type"]                  # 模型类型
        max_motor_velocity = model["max_motor_velocity"]  # 实轴最大速度
        max_velocity = model["max_velocity_HPY"]          # 虚轴最大速度
        max_acc = model.get("max_acceleration_HPY")       # 虚轴最大加速度
        max_dec = model.get("max_deceleration_HPY")       # 虚轴最大减速度
        segments = model["segments"]                      # 所有运动段

        # 判断模型类型和运动段是否合法
        if model_type not in (2, 3, 4, 7, 9) or not segments:
            raise ValueError(f"模型{model_id}类型不支持或缺少运动段")
        if not isfinite(max_motor_velocity) or max_motor_velocity <= 0:
            raise ValueError(f"模型{model_id}实轴限速无效")
        # 单点类计算一个虚轴，多点类计算三个虚轴
        axis_count = 1 if model_type in (2, 3, 4) else 3

        # 初始化当前模型各虚轴的峰值
        peak_v = [0.0] * axis_count
        peak_ad = [0.0] * axis_count

        # 遍历当前模型的每一个运动段
        for segment in segments:
            pieces = segment.get("coefficient_segments", [segment])
            previous_end = segment["start_frame"]
            # 遍历每一个运动阶段
            for p in pieces:
                # 判断运动阶段时间是否合法
                if p["start_frame"] != previous_end or p["end_frame"] <= previous_end:
                    raise ValueError(f"模型{model_id}运动阶段时间异常")
                duration = (p["end_frame"] - p["start_frame"]) / time_unit_ms
                previous_end = p["end_frame"]
                # 获取运动方程系数
                b, c, d, e, f = p["b"], p["c"], p["d"], p["e"], p["f"]
                # 遍历每一个有效虚轴
                for i in range(axis_count):
                    # 静止虚轴直接跳过
                    if b[i] == c[i] == d[i] == e[i] == f[i] == 0:
                        continue
                    # 计算当前阶段的速度、加速度、减速度峰值
                    vel, acc, dec = calculate_axis_peak(duration, b[i], c[i], d[i], e[i], f[i], time_scale)
                    # 更新当前虚轴在整个模型中的峰值
                    peak_v[i] = max(peak_v[i], vel)
                    peak_ad[i] = max(peak_ad[i], acc, dec)

            # 所有子阶段遍历结束后，检查当前运动段是否完整
            if not pieces or previous_end != segment["end_frame"]:
                raise ValueError(f"模型{model_id}运动阶段未覆盖完整运动段")

        # 汇总完当前模型的所有运动段，再逐轴计算倍率
        for i in range(axis_count):
            # 根据速度限制计算最大倍率，跳过静止轴
            if peak_v[i] > 0:
                limit = max_velocity[i]
                if not isfinite(limit) or limit <= 0:
                    raise ValueError(f"模型{model_id}虚轴{i+1}限速无效")
                max_factor = min(max_factor, limit / peak_v[i])

            # 根据当前虚轴的加减速度限制计算最大倍率
            if peak_ad[i] > 0:
                for limits in (max_acc, max_dec):
                    if limits is None:
                        continue
                    if not isfinite(limits[i]) or limits[i] <= 0:
                        raise ValueError(f"模型{model_id}虚轴{i+1}加减速度限制无效")
                    max_factor = min(max_factor, math.sqrt(limits[i] / peak_ad[i]))

        # 按模型类型计算当前模型在 1 倍速下的实轴最大速度
        match model_type:
            case 2 | 3 | 4:
                motor_peak = peak_v[0]
            case 7:
                motor_peak = calculate_multi_motor_peak(model, peak_v, time_unit_ms)
            case 9:
                motor_peak = calculate_xy_motor_peak(model, peak_v, time_unit_ms)

        # 当前模型的实轴限速只参与一次倍率计算
        if motor_peak > 0:
            max_factor = min(max_factor, max_motor_velocity / motor_peak)

    if math.isnan(max_factor) or max_factor <= 0:
        raise ValueError("最大倍率必须大于0")
    if trajectory_run:
        category = "强制轨迹：按原始曲线计算"
    elif not allow_speed_up:
        category = "不同步或未确认同步的非单点：只能降速，最高100%"
    elif all(m["model_type"] in (2, 3, 4) for m in models):
        category = "全部单点/多级升降/无极旋转：可升速、可降速" if any(m["model_type"] == 4 for m in models) else "全部单点/多级升降：可升速、可降速"
    else:
        category = "同步非单点：可升速、可降速"
    unlimited = math.isinf(max_factor)
    return {"max_factor": None if unlimited else max_factor, "unlimited": unlimited,
            "action_category": category, "range_version": "shared_json_v2"}


# 上位机和 C++ 均可使用统一入口，保留原算法函数名
calculate = calculate_range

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
