// 직원 연도별 연봉·인센티브 (db/employee_salary_history.sql)
// 인사관리(입력·표시)와 영업이익(4대보험 자동 계산)이 같은 규칙을 쓰도록 여기 한 곳에 둔다.

export interface SalaryYearRow {
  id?: string;
  employee_id: string;
  year: number;
  salary: number | null;     // 그 해 연봉(원)
  incentive: number | null;  // 그 해 지급한 인센티브 합계(원)
  memo?: string | null;
}

/** 올해 연도 (KST) */
export const kstYear = () => Number(new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 4));

/**
 * 해당 연도에 적용할 연봉: 그 해 기록 → 없으면 그 이전 가장 최근 연도 기록 → 둘 다 없으면 fallback(직원 카드의 현재 연봉).
 * 내년 연봉을 미리 입력해도 올해(과거) 계산이 변하지 않게 하기 위한 규칙.
 */
export function salaryForYear(rows: SalaryYearRow[], employeeId: string, year: number, fallback: number): number {
  let best: SalaryYearRow | null = null;
  for (const r of rows) {
    if (r.employee_id !== employeeId || r.salary == null || r.year > year) continue;
    if (!best || r.year > best.year) best = r;
  }
  return best ? Number(best.salary) || 0 : fallback;
}

/** 인상률(%) — 바로 앞 연도(연봉이 있는 가장 가까운 이전 연도) 대비. 비교할 연봉이 없으면 null. */
export function raiseInfo(
  rows: { year: number; salary: number | null }[],
  year: number,
  salary: number | null,
): { rate: number; baseYear: number } | null {
  if (salary == null) return null;
  let prev: { year: number; salary: number | null } | null = null;
  for (const r of rows) {
    if (r.salary == null || !(r.salary > 0) || r.year >= year) continue;
    if (!prev || r.year > prev.year) prev = r;
  }
  if (!prev || !prev.salary) return null;
  return { rate: ((salary - prev.salary) / prev.salary) * 100, baseYear: prev.year };
}

/** "+4.8%" / "-2.0%" / "0.0%" (직전 연도가 바로 전 해가 아니면 "(2024년 대비)"를 붙인다) */
export function raiseText(info: { rate: number; baseYear: number } | null, year: number): string {
  if (!info) return '-';
  const base = info.baseYear === year - 1 ? '' : ` (${info.baseYear}년 대비)`;
  return `${info.rate > 0 ? '+' : ''}${info.rate.toFixed(1)}%${base}`;
}
