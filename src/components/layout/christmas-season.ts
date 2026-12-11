// The festive decorations (tree strip, Santa) show from 1 December to
// 6 January, and switch themselves off outside that window.
export function isChristmasSeason(now: Date = new Date()): boolean {
  const month = now.getMonth(); // 0 = January, 11 = December
  return month === 11 || (month === 0 && now.getDate() <= 6);
}
