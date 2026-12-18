/**
 * 可复现随机数。
 * ------------------------------------------------------------
 * 为什么不用 Math.random：蒙特卡洛的结果必须能被复查。
 * 同一个 seed 跑两次，P5/P50/P95 必须一模一样，
 * 否则评审问"这个区间哪来的"就没法回答。
 *
 * 算法用 mulberry32：32 位状态、周期 2^32、实现只有十行，
 * 分布质量足够做区间估计（不是密码学用途）。
 */

/**
 * 创建一个伪随机数发生器。
 * @param seed 任意 32 位整数（负数、0 都可以）
 * @returns 每调一次返回 [0, 1) 之间的数
 */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return function next(): number {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 把外部传入的 seed 规整成 32 位无符号整数 */
export function normalizeSeed(seed: unknown): number {
  if (seed === undefined || seed === null || seed === "") {
    return 20261214;
  }
  const n = Number(seed);
  if (!Number.isFinite(n)) return 20261214;
  return Math.abs(Math.trunc(n)) >>> 0;
}

/** 用种子字符串（比如输入指纹）生成一个 seed */
export function seedFromString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
