/**
 * python/调速范围算法 的双精度区间。运算向外舍入，避免低估实轴峰速。
 */

import { nextAfter } from "./algorithm-params";

export { fsum } from "./algorithm-params";

export const nextUp = (value: number): number => nextAfter(value, Number.POSITIVE_INFINITY);
export const nextDown = (value: number): number => nextAfter(value, Number.NEGATIVE_INFINITY);

export const comb = (n: number, k: number): number => {
  let result = 1;
  for (let index = 1; index <= k; index += 1) result = (result * (n - k + index)) / index;
  return Math.round(result);
};

type Operand = SpeedInterval | number;

/** 内部双精度区间：每次运算向外扩一格，避免把计算范围向内舍入 */
export class SpeedInterval {
  lo: number;
  hi: number;

  constructor(lo: number, hi?: number) {
    this.lo = lo;
    this.hi = hi === undefined ? lo : hi;
    if (!(Number.isFinite(this.lo) && Number.isFinite(this.hi) && this.lo <= this.hi)) {
      throw new Error("精算区间无效或数值溢出");
    }
  }

  static outward(lo: number, hi: number): SpeedInterval {
    return new SpeedInterval(nextDown(lo), nextUp(hi));
  }

  static of(value: Operand): SpeedInterval {
    return value instanceof SpeedInterval ? value : new SpeedInterval(value);
  }

  isZero(): boolean {
    return this.lo === 0 && this.hi === 0;
  }

  add(other: Operand): SpeedInterval {
    const right = SpeedInterval.of(other);
    if (this.isZero()) return right;
    if (right.isZero()) return this;
    return SpeedInterval.outward(this.lo + right.lo, this.hi + right.hi);
  }

  neg(): SpeedInterval {
    return new SpeedInterval(-this.hi, -this.lo);
  }

  sub(other: Operand): SpeedInterval {
    return this.add(other instanceof SpeedInterval ? other.neg() : -other);
  }

  mul(other: Operand): SpeedInterval {
    const right = SpeedInterval.of(other);
    if (this.isZero() || right.isZero()) return new SpeedInterval(0);
    const values = [
      this.lo * right.lo,
      this.lo * right.hi,
      this.hi * right.lo,
      this.hi * right.hi,
    ];
    return SpeedInterval.outward(Math.min(...values), Math.max(...values));
  }

  div(other: Operand): SpeedInterval {
    const right = SpeedInterval.of(other);
    if (right.lo <= 0 && 0 <= right.hi) throw new Error("速度上界的区间除数包含0");
    if (this.isZero()) return new SpeedInterval(0);
    // 直接相除，避免先取倒数时小尺寸溢出
    const values = [
      this.lo / right.lo,
      this.lo / right.hi,
      this.hi / right.lo,
      this.hi / right.hi,
    ];
    return SpeedInterval.outward(Math.min(...values), Math.max(...values));
  }

  square(): SpeedInterval {
    const lower = this.lo <= 0 && 0 <= this.hi ? 0 : Math.min(this.lo * this.lo, this.hi * this.hi);
    const upper = Math.max(this.lo * this.lo, this.hi * this.hi);
    const result = SpeedInterval.outward(lower, upper);
    result.lo = Math.max(0, result.lo);
    return result;
  }

  sqrt(): SpeedInterval {
    const result = SpeedInterval.outward(Math.sqrt(Math.max(0, this.lo)), Math.sqrt(Math.max(0, this.hi)));
    result.lo = Math.max(0, result.lo);
    return result;
  }

  maxAbs(): number {
    return Math.max(Math.abs(this.lo), Math.abs(this.hi));
  }

  minAbs(): number {
    return this.lo <= 0 && this.hi >= 0 ? 0 : Math.min(Math.abs(this.lo), Math.abs(this.hi));
  }

  widen(steps: number): SpeedInterval {
    let { lo, hi } = this;
    for (let i = 0; i < steps; i++) {
      lo = nextDown(lo);
      hi = nextUp(hi);
    }
    return new SpeedInterval(lo, hi);
  }

  /** 底数为 [0,1] 内的倾角比例，幂随指数增大而减小。 */
  power(exponent: SpeedInterval): SpeedInterval {
    const range = new SpeedInterval(this.lo ** exponent.hi, this.hi ** exponent.lo).widen(8);
    return new SpeedInterval(Math.max(0, range.lo), Math.min(1, range.hi));
  }

  /** 扫描端点和区间内的三角函数极值；大角度直接用 [-1,1] 保守包围 */
  trig(cosine = false): SpeedInterval {
    if (this.isZero()) return new SpeedInterval(cosine ? 1 : 0);
    if (this.hi - this.lo >= 2 * Math.PI || Math.max(Math.abs(this.lo), Math.abs(this.hi)) > 1e6) {
      return new SpeedInterval(-1, 1);
    }
    const fn = cosine ? Math.cos : Math.sin;
    const values = [fn(this.lo), fn(this.hi)];
    const first = Math.floor(this.lo / (Math.PI / 2)) - 1;
    const last = Math.ceil(this.hi / (Math.PI / 2)) + 1;
    // 对三角函数端点和 pi 常量外扩 8 ulp
    for (let k = first; k <= last; k += 1) {
      const critical = PI_RANGE.mul(k / 2);
      if (critical.lo <= this.hi && critical.hi >= this.lo) {
        const quarter = ((k % 4) + 4) % 4;
        values.push(cosine ? [1, 0, -1, 0][quarter]! : [0, 1, 0, -1][quarter]!);
      }
    }
    let lo = Math.min(...values);
    let hi = Math.max(...values);
    for (let index = 0; index < 8; index += 1) {
      lo = nextDown(lo);
      hi = nextUp(hi);
    }
    return new SpeedInterval(Math.max(-1, lo), Math.min(1, hi));
  }
}

export const interval = (lo: number, hi?: number): SpeedInterval => new SpeedInterval(lo, hi);
const PI_RANGE = interval(Math.PI).widen(8);

/** heapq 等价的二叉堆：比较函数返回负数表示 left 先出 */
export class BinaryHeap<T> {
  private readonly items: T[] = [];

  constructor(private readonly compare: (left: T, right: T) => number) {}

  get size(): number {
    return this.items.length;
  }

  peek(): T | undefined {
    return this.items[0];
  }

  push(item: T): void {
    const items = this.items;
    items.push(item);
    let index = items.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.compare(items[index]!, items[parent]!) >= 0) break;
      [items[index], items[parent]] = [items[parent]!, items[index]!];
      index = parent;
    }
  }

  pop(): T | undefined {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (items.length > 0 && last !== undefined) {
      items[0] = last;
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        if (left < items.length && this.compare(items[left]!, items[smallest]!) < 0) smallest = left;
        if (right < items.length && this.compare(items[right]!, items[smallest]!) < 0) smallest = right;
        if (smallest === index) break;
        [items[index], items[smallest]] = [items[smallest]!, items[index]!];
        index = smallest;
      }
    }
    return top;
  }
}
