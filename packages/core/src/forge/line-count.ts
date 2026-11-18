/**
 * 两版文本之间的增删行数（只增删、不算「改」，口径同 git diff --numstat）。
 * Myers O((N+M)·D)：只求最短编辑距离 D，再由 D 与行数差解出增 / 删；先剥掉相同的头尾。
 * D 超过 maxD（大改动）时退回按行多重集合估算（不对齐顺序，可能偏小），approx 标出来。
 */
export function countLineChanges(before: string, after: string, maxD = 4000): { added: number; removed: number; approx: boolean } {
  const a = splitLines(before);
  const b = splitLines(after);
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length;
  let eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) {
    ea--;
    eb--;
  }
  const A = a.slice(s, ea);
  const B = b.slice(s, eb);
  const n = A.length;
  const m = B.length;
  if (!n || !m) return { added: m, removed: n, approx: false };
  const d = editDistance(A, B, maxD);
  if (d === null) return { ...multiset(A, B), approx: true };
  return { added: (d + m - n) / 2, removed: (d - m + n) / 2, approx: false };
}

function splitLines(s: string): string[] {
  if (!s) return [];
  const xs = s.split("\n");
  if (xs[xs.length - 1] === "") xs.pop();
  return xs;
}

function editDistance(a: string[], b: string[], maxD: number): number | null {
  const n = a.length;
  const m = b.length;
  const off = Math.min(maxD, n + m) + 1;
  const v = new Int32Array(2 * off + 1);
  for (let d = 0; d <= Math.min(maxD, n + m); d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) return d;
    }
  }
  return null;
}

function multiset(a: string[], b: string[]): { added: number; removed: number } {
  const c = new Map<string, number>();
  for (const x of a) c.set(x, (c.get(x) ?? 0) + 1);
  let common = 0;
  for (const y of b) {
    const k = c.get(y) ?? 0;
    if (k > 0) {
      common++;
      c.set(y, k - 1);
    }
  }
  return { added: b.length - common, removed: a.length - common };
}
