'use client';

import { useEffect, useMemo, useState } from 'react';
import { supabaseFetch, supabaseFetchAll } from '@/lib/supabase';
import { computeOrderLines, type FullOrder, type FullInv, type SettleMap, type FeeOverrideMap } from '@/lib/salesStats';
import { type MallFee } from '@/lib/mallFees';
import { OPEX_CATEGORIES, OPEX_COMPANIES, INSURANCE_RATE, toSupply, type OpexCatDef, type OpexRow } from '@/lib/opex';
import { salaryForYear, type SalaryYearRow } from '@/lib/salaryHistory';

interface Props {
  orders: FullOrder[];
  inventory: FullInv[];
  fees: MallFee[];
  bomRows: { set_name: string; component_name: string; component_qty: number }[];
  settle?: SettleMap;
  feeOverride?: FeeOverrideMap;
  userName?: string;
}

// 수동 추가 항목(카테고리당 여러 건)
type OpexItem = { id?: string; company: string; year: number; month: number; category: string; label?: string; amount: number };
// 카테고리 세부내역 한 줄(수동 = 기존 opex 1건 + 추가 opex_item 여러 건)
type ManualEntry = { id: string; source: 'legacy' | 'item'; label: string; amount: number };

const won = (n: number) => `${Math.round(n).toLocaleString('ko-KR')}원`;
const NATURES = ['고정', '변동', '준변동', '혼합'];
const nowYm = () => {
  const d = new Date(Date.now() + 9 * 3600 * 1000); // KST
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const prevYm = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const genKey = () => {
  try { if (typeof crypto !== 'undefined' && crypto.randomUUID) return 'c_' + crypto.randomUUID().slice(0, 8); } catch { /* noop */ }
  return 'c_' + Date.now().toString(36) + Math.floor(Math.random() * 1e5).toString(36);
};

// 기본 카테고리(코드) → DB 조회 실패 시 폴백
const FALLBACK_CATS: OpexCatDef[] = OPEX_CATEGORIES.map((c, i) => ({ key: c.key, label: c.label, nature: c.nature, taxable: c.taxable, sort: (i + 1) * 10, active: true }));

export default function OpexTab({ orders, inventory, fees, bomRows, settle, feeOverride, userName }: Props) {
  const [ym, setYm] = useState(nowYm());
  const [company, setCompany] = useState(OPEX_COMPANIES[0]);
  const [allCats, setAllCats] = useState<OpexCatDef[]>(FALLBACK_CATS);
  const [rows, setRows] = useState<OpexRow[]>([]);       // 기존 opex(카테고리당 1건)
  const [items, setItems] = useState<OpexItem[]>([]);    // 추가 등록분(카테고리당 여러 건)
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  // 항목 관리 패널
  const [manageOpen, setManageOpen] = useState(false);
  const [draft, setDraft] = useState<(OpexCatDef & { _new?: boolean })[]>([]);
  const [catSaving, setCatSaving] = useState(false);

  // 판관비 추가등록 모달
  const [addOpen, setAddOpen] = useState(false);
  const [addCat, setAddCat] = useState('');
  const [addLabel, setAddLabel] = useState('');
  const [addAmount, setAddAmount] = useState('');

  const [year, month] = ym.split('-').map(Number);

  const inputCats = useMemo(() => allCats.filter((c) => c.active !== false), [allCats]);
  const taxMap = useMemo(() => {
    const m: Record<string, boolean> = {};
    for (const c of allCats) m[c.key] = c.taxable;
    for (const c of OPEX_CATEGORIES) if (!(c.key in m)) m[c.key] = c.taxable; // 폴백
    return m;
  }, [allCats]);

  // 카테고리 로드 (활성/비활성 모두)
  async function loadCats() {
    try {
      const data = await supabaseFetchAll<OpexCatDef>('/opex_category?order=sort.asc&select=key,label,nature,taxable,sort,active');
      if (Array.isArray(data) && data.length) setAllCats(data);
      else setAllCats(FALLBACK_CATS);
    } catch { setAllCats(FALLBACK_CATS); }
  }
  useEffect(() => { loadCats(); }, []);

  // 월별·사업자별 공헌이익 — 매출현황과 동일한 computeOrderLines
  const monthAgg = useMemo(() => {
    const { lines } = computeOrderLines(orders, inventory, fees, bomRows, settle, feeOverride);
    const map = new Map<string, { rev: number; prof: number; mrev: number; cnt: number }>();
    let othersProf = 0, othersRev = 0, othersMrev = 0;
    for (const l of lines) {
      if (!l.date || l.date.slice(0, 7) !== ym) continue;
      if (OPEX_COMPANIES.includes(l.company)) {
        const a = map.get(l.company) || { rev: 0, prof: 0, mrev: 0, cnt: 0 };
        a.rev += l.rev; a.cnt++;
        if (l.profitKnown) { a.prof += l.profit; a.mrev += l.rev; }
        map.set(l.company, a);
      } else {
        othersRev += l.rev;
        if (l.profitKnown) { othersProf += l.profit; othersMrev += l.rev; }
      }
    }
    return { map, othersProf, othersRev, othersMrev };
  }, [orders, inventory, fees, bomRows, settle, feeOverride, ym]);

  // 결재(지출결의서) 태깅 품목 목록. excluded=true(체크 해제)면 세부내역엔 보이되 계산에서는 빠진다.
  // (건당 택배비처럼 이미 공헌이익에서 차감된 비용의 이중 차감 방지 — approval_items.opex_excluded 에 저장)
  const [resvDetail, setResvDetail] = useState<{ id: string; company: string; category: string; amount: number; desc: string; label: string; excluded: boolean }[]>([]);
  const [exclSupported, setExclSupported] = useState(true); // false = db/approval_item_opex_excluded.sql 미적용
  // 자동 태깅 합계: `${company}|${category}` → 지급액 합 (제외 품목은 빼고)
  const autoMap = useMemo(() => {
    const m: Record<string, number> = {};
    for (const d of resvDetail) if (!d.excluded) m[`${d.company}|${d.category}`] = (m[`${d.company}|${d.category}`] || 0) + d.amount;
    return m;
  }, [resvDetail]);
  // 인사(HR) — 재직 직원 연봉·담당 사업자 → 인건비·4대보험 자동
  const [employees, setEmployees] = useState<{ id?: string; name?: string; company?: string; salary?: number; status?: string; salary_alloc?: Record<string, number> | null }[]>([]);
  // 연도별 연봉(db/employee_salary_history.sql) — 조회하는 달의 연도 연봉으로 계산. 테이블이 없으면 빈 목록 → 기존처럼 현재 연봉 사용.
  const [salaryHist, setSalaryHist] = useState<SalaryYearRow[]>([]);
  useEffect(() => {
    (async () => {
      try {
        const [data, hist] = await Promise.all([
          supabaseFetchAll<{ id?: string; name?: string; company?: string; salary?: number; status?: string; salary_alloc?: Record<string, number> | null }>('/employees?select=id,name,company,salary,status,salary_alloc'),
          supabaseFetchAll<SalaryYearRow>('/employee_salary_history?select=employee_id,year,salary,incentive').catch(() => []),
        ]);
        setSalaryHist(hist);
        setEmployees(Array.isArray(data) ? data : []);
      } catch { setEmployees([]); }
    })();
  }, []);
  const [openCats, setOpenCats] = useState<Set<string>>(new Set()); // 세부내역 펼친 항목(복수)

  async function loadOpex(y: number, m: number) {
    setLoading(true);
    try {
      const [op, it] = await Promise.all([
        supabaseFetchAll<OpexRow>(`/opex?year=eq.${y}&month=eq.${m}&select=id,company,year,month,category,amount,memo`),
        supabaseFetchAll<OpexItem>(`/opex_item?year=eq.${y}&month=eq.${m}&select=id,company,year,month,category,label,amount`),
      ]);
      setRows(Array.isArray(op) ? op : []);
      setItems(Array.isArray(it) ? it : []);
    } catch { setRows([]); setItems([]); }
    finally { setLoading(false); }
  }
  // 승인된 지출결의서의 '품목별' 판관비 태깅을 사업자·항목별로 합산.
  // (지출일→없으면 발의일 기준 월 매칭. 품목 opex_category 별로 item.amount 합)
  async function loadAutoOpex(ymStr: string) {
    try {
      type TagItem = { id?: string; approval_id?: string; amount?: number; opex_category?: string; canceled?: boolean; description?: string; opex_excluded?: boolean };
      let supported = true;
      const [apps, its] = await Promise.all([
        supabaseFetchAll<{ id: string; company?: string; organizer?: string; spend_date?: string; issue_date?: string }>(
          '/approvals?doc_type=eq.지출결의서&status=eq.approved&select=id,company,organizer,spend_date,issue_date',
        ),
        supabaseFetchAll<TagItem>('/approval_items?opex_category=not.is.null&select=id,approval_id,amount,opex_category,canceled,description,opex_excluded')
          .catch(() => {
            // opex_excluded 컬럼 미적용 DB → 기존 방식으로 조회(전부 포함). 체크박스는 안내만.
            supported = false;
            return supabaseFetchAll<TagItem>('/approval_items?opex_category=not.is.null&select=id,approval_id,amount,opex_category,canceled,description');
          }),
      ]);
      setExclSupported(supported);
      const appMap = new Map<string, { company: string; ym: string; label: string }>();
      for (const a of Array.isArray(apps) ? apps : []) {
        const d = (a.spend_date || a.issue_date || '');
        appMap.set(String(a.id), { company: a.company || '미분류', ym: d.slice(0, 7), label: `${d || ''}${a.organizer ? ' · ' + a.organizer : ''}` });
      }
      const detail: { id: string; company: string; category: string; amount: number; desc: string; label: string; excluded: boolean }[] = [];
      for (const it of Array.isArray(its) ? its : []) {
        if (it.canceled || !it.opex_category) continue;
        const p = appMap.get(String(it.approval_id));
        if (!p || p.ym !== ymStr) continue; // 승인된 지출결의서 & 해당 월만
        detail.push({ id: String(it.id || ''), company: p.company, category: it.opex_category, amount: Number(it.amount) || 0, desc: it.description || '(품목)', label: p.label, excluded: !!it.opex_excluded });
      }
      setResvDetail(detail);
    } catch { setResvDetail([]); }
  }
  // 결재 자동연동 품목을 계산에 포함/제외 (체크 해제 = 제외). 저장 실패 시 화면을 되돌리고 알림.
  async function toggleResvInclude(id: string, include: boolean) {
    if (!id) return;
    if (!exclSupported) { alert('이 기능은 DB 설정이 필요합니다. db/approval_item_opex_excluded.sql 을 Supabase에서 실행해 주세요.'); return; }
    setResvDetail((prev) => prev.map((d) => (d.id === id ? { ...d, excluded: !include } : d)));
    try {
      const res = await supabaseFetch(`/approval_items?id=eq.${id}`, {
        method: 'PATCH', headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ opex_excluded: !include }),
      });
      const saved = res.ok ? await res.json() : null;
      if (!res.ok || !Array.isArray(saved) || saved.length !== 1) throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      setResvDetail((prev) => prev.map((d) => (d.id === id ? { ...d, excluded: include } : d)));
      alert(`저장 실패 — 변경이 반영되지 않았습니다. (${e instanceof Error ? e.message : ''})`);
    }
  }
  useEffect(() => { loadOpex(year, month); loadAutoOpex(ym); setOpenCats(new Set()); }, [year, month, ym]);

  const parse = (s: string) => Number(String(s).replace(/[^0-9.-]/g, '')) || 0;

  // 직원별 사업자 기여(월 급여): 배분(salary_alloc)이 있으면 사업자별로 나눠서, 없으면 소속 1곳에 연봉÷12.
  // 연봉은 조회 중인 연도 기준(연도별 기록 → 없으면 그 이전 가장 최근 연도 → 없으면 현재 연봉).
  const empContribs = useMemo(() => {
    const out: { name: string; company: string; monthly: number; annual: number; alloc: boolean }[] = [];
    for (const e of employees) {
      if (e.status && e.status !== 'active') continue;
      const name = e.name || '(이름없음)';
      const alloc = e.salary_alloc && typeof e.salary_alloc === 'object' && Object.keys(e.salary_alloc).length ? e.salary_alloc : null;
      if (alloc) {
        for (const [co, annual] of Object.entries(alloc)) {
          const a = Number(annual) || 0;
          if (a > 0) out.push({ name, company: co, monthly: a / 12, annual: a, alloc: true });
        }
      } else {
        const a = salaryForYear(salaryHist, String(e.id || ''), year, Number(e.salary) || 0);
        if (a > 0) out.push({ name, company: e.company || '', monthly: a / 12, annual: a, alloc: false });
      }
    }
    return out;
  }, [employees, salaryHist, year]);

  // 인사(연봉) 자동: 위 기여를 사업자별로 합 → 4대보험(insurance) = 급여×보험율.
  // ※ 인건비(labor)는 자동 반영하지 않는다 — 급여는 지출결의서로 등록되므로 이중 반영 방지.
  const hrAuto = useMemo(() => {
    const active = new Set(inputCats.map((c) => c.key));
    const m: Record<string, number> = {};
    for (const x of empContribs) {
      if (!OPEX_COMPANIES.includes(x.company) || x.monthly <= 0) continue;
      if (active.has('insurance')) m[`${x.company}|insurance`] = (m[`${x.company}|insurance`] || 0) + x.monthly * INSURANCE_RATE;
    }
    return m;
  }, [empContribs, inputCats]);

  // 자동 반영 = 결재 태깅(autoMap) + 인사 연봉(hrAuto)
  const autoResv = (co: string, catKey: string) => autoMap[`${co}|${catKey}`] || 0;   // 결재
  const autoHr = (co: string, catKey: string) => hrAuto[`${co}|${catKey}`] || 0;       // 인사(연봉)
  const autoPaid = (co: string, catKey: string) => autoResv(co, catKey) + autoHr(co, catKey);
  const autoSupplyCompany = (co: string) => {
    const combined: Record<string, number> = {};
    for (const [k, v] of Object.entries(autoMap)) combined[k] = (combined[k] || 0) + (Number(v) || 0);
    for (const [k, v] of Object.entries(hrAuto)) combined[k] = (combined[k] || 0) + (Number(v) || 0);
    return Object.entries(combined).reduce((a, [k, v]) => {
      const [c2, cat] = k.split('|');
      return c2 === co ? a + toSupply(taxMap[cat] ?? true, Number(v) || 0) : a;
    }, 0);
  };

  // 수동 세부: 기존 opex 1건 + 추가 opex_item 여러 건
  const manualList = (co: string, cat: string): ManualEntry[] => {
    const out: ManualEntry[] = [];
    for (const r of rows) if (r.company === co && r.category === cat && (Number(r.amount) || 0) > 0) out.push({ id: String(r.id), source: 'legacy', label: r.memo || '수동 입력', amount: Number(r.amount) || 0 });
    for (const it of items) if (it.company === co && it.category === cat) out.push({ id: String(it.id), source: 'item', label: it.label || '추가 항목', amount: Number(it.amount) || 0 });
    return out;
  };
  // 사업자 수동 합(지급액/공급가액) — 롤업·요약 공용
  const manualPaidCompany = (co: string) =>
    rows.filter((r) => r.company === co).reduce((a, r) => a + (Number(r.amount) || 0), 0)
    + items.filter((it) => it.company === co).reduce((a, it) => a + (Number(it.amount) || 0), 0);
  const manualSupplyCompany = (co: string) =>
    rows.filter((r) => r.company === co).reduce((a, r) => a + toSupply(taxMap[r.category] ?? true, Number(r.amount) || 0), 0)
    + items.filter((it) => it.company === co).reduce((a, it) => a + toSupply(taxMap[it.category] ?? true, Number(it.amount) || 0), 0);

  const opexAutoSupply = autoSupplyCompany(company);
  const opexPaid = manualPaidCompany(company) + inputCats.reduce((a, c) => a + autoPaid(company, c.key), 0);
  const opexSupply = manualSupplyCompany(company) + opexAutoSupply;

  const cur = monthAgg.map.get(company) || { rev: 0, prof: 0, mrev: 0, cnt: 0 };
  const operProfit = cur.prof - opexSupply;
  const operMargin = cur.mrev > 0 ? (operProfit / cur.mrev) * 100 : null;

  // ── 추가등록 ──
  function openAdd(catKey?: string) {
    setAddCat(catKey || inputCats[0]?.key || '');
    setAddLabel('');
    setAddAmount('');
    setAddOpen(true);
  }
  async function addItem() {
    const amt = parse(addAmount);
    if (!addCat) { alert('항목(카테고리)을 선택해주세요.'); return; }
    if (amt <= 0) { alert('금액을 입력해주세요.'); return; }
    setBusy(true);
    try {
      const res = await supabaseFetch('/opex_item', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: JSON.stringify([{ company, year, month, category: addCat, label: addLabel.trim() || null, amount: amt, created_by: userName || '' }]),
      });
      if (!res.ok) throw new Error(String(res.status));
      await loadOpex(year, month);
      setOpenCats((p) => new Set(p).add(addCat));
      setAddOpen(false);
    } catch (e) {
      alert(`추가 실패 (${e instanceof Error ? e.message : ''}). db/opex_item.sql 적용 여부를 확인해주세요.`);
    } finally { setBusy(false); }
  }
  async function delManual(m: ManualEntry) {
    if (!confirm(`'${m.label}' 항목을 삭제할까요?`)) return;
    setBusy(true);
    try {
      const path = m.source === 'item' ? `/opex_item?id=eq.${m.id}` : `/opex?id=eq.${m.id}`;
      const res = await supabaseFetch(path, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
      if (!res.ok) throw new Error(String(res.status));
      await loadOpex(year, month);
    } catch (e) {
      alert(`삭제 실패 (${e instanceof Error ? e.message : ''}).`);
    } finally { setBusy(false); }
  }

  async function copyPrevMonth() {
    const pv = prevYm(ym);
    const [py, pm] = pv.split('-').map(Number);
    setBusy(true);
    try {
      const [prevOp, prevIt] = await Promise.all([
        supabaseFetchAll<OpexRow>(`/opex?year=eq.${py}&month=eq.${pm}&company=eq.${encodeURIComponent(company)}&select=category,amount,memo`),
        supabaseFetchAll<OpexItem>(`/opex_item?year=eq.${py}&month=eq.${pm}&company=eq.${encodeURIComponent(company)}&select=category,label,amount`),
      ]);
      const payload: Record<string, unknown>[] = [];
      for (const r of prevOp) if (Number(r.amount) || 0) payload.push({ company, year, month, category: r.category, label: r.memo || null, amount: Number(r.amount) || 0, created_by: userName || '' });
      for (const it of prevIt) if (Number(it.amount) || 0) payload.push({ company, year, month, category: it.category, label: it.label || null, amount: Number(it.amount) || 0, created_by: userName || '' });
      if (!payload.length) { alert(`${py}년 ${pm}월 ${company} 판관비 데이터가 없습니다.`); return; }
      if (!confirm(`${py}년 ${pm}월 ${company} 판관비 ${payload.length}건을 이번 달에 추가합니다. (중복 주의)`)) return;
      const res = await supabaseFetch('/opex_item', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(payload) });
      if (!res.ok) throw new Error(String(res.status));
      await loadOpex(year, month);
      alert(`${payload.length}건을 불러왔습니다.`);
    } catch (e) { alert(`전월 데이터를 불러오지 못했습니다 (${e instanceof Error ? e.message : ''}).`); }
    finally { setBusy(false); }
  }

  // ── 항목 관리 ──
  function openManage() {
    setDraft(allCats.map((c) => ({ ...c })));
    setManageOpen(true);
  }
  function updateDraft(i: number, patch: Partial<OpexCatDef>) {
    setDraft((d) => d.map((c, idx) => (idx === i ? { ...c, ...patch } : c)));
  }
  function moveDraft(i: number, dir: -1 | 1) {
    setDraft((d) => {
      const j = i + dir;
      if (j < 0 || j >= d.length) return d;
      const n = [...d]; [n[i], n[j]] = [n[j], n[i]]; return n;
    });
  }
  function addDraft() {
    setDraft((d) => [...d, { key: genKey(), label: '', nature: '고정', taxable: true, active: true, _new: true }]);
  }
  function removeDraft(i: number) {
    setDraft((d) => {
      const c = d[i];
      if (c._new) return d.filter((_, idx) => idx !== i); // 새 항목은 즉시 제거
      return d.map((x, idx) => (idx === i ? { ...x, active: false } : x)); // 기존 항목은 숨김 처리
    });
  }
  async function saveCats() {
    const bad = draft.find((c) => !c.label.trim());
    if (bad) { alert('항목 이름을 모두 입력해주세요.'); return; }
    setCatSaving(true);
    try {
      const payload = draft.map((c, i) => ({
        key: c.key, label: c.label.trim(), nature: c.nature, taxable: c.taxable,
        active: c.active !== false, sort: (i + 1) * 10, updated_at: new Date().toISOString(),
      }));
      const res = await supabaseFetch('/opex_category?on_conflict=key', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(String(res.status));
      await loadCats();
      setManageOpen(false);
      alert('항목이 저장되었습니다.');
    } catch (e) {
      alert(`항목 저장 실패 (${e instanceof Error ? e.message : ''}). db/opex_category.sql 적용 여부를 확인해주세요.`);
    } finally { setCatSaving(false); }
  }

  // 전사 롤업
  const companyRollup = OPEX_COMPANIES.map((co) => {
    const agg = monthAgg.map.get(co) || { rev: 0, prof: 0, mrev: 0, cnt: 0 };
    const liveSupply = manualSupplyCompany(co) + autoSupplyCompany(co);
    return { co, rev: agg.rev, prof: agg.prof, mrev: agg.mrev, opex: liveSupply, oper: agg.prof - liveSupply };
  });
  const totalProf = companyRollup.reduce((a, r) => a + r.prof, 0) + monthAgg.othersProf;
  const totalRev = companyRollup.reduce((a, r) => a + r.rev, 0) + monthAgg.othersRev;
  const totalOpex = companyRollup.reduce((a, r) => a + r.opex, 0);
  const totalMrev = companyRollup.reduce((a, r) => a + r.mrev, 0) + monthAgg.othersMrev;
  const totalOper = totalProf - totalOpex;

  // 전체 펼치기/접기 대상 = 세부내역이 있는 카테고리
  const detailCatKeys = inputCats
    .filter((c) => manualList(company, c.key).length > 0 || autoHr(company, c.key) > 0 || resvDetail.some((d) => d.company === company && d.category === c.key))
    .map((c) => c.key);
  const allOpen = detailCatKeys.length > 0 && detailCatKeys.every((k) => openCats.has(k));
  const toggleAll = () => setOpenCats(allOpen ? new Set() : new Set(detailCatKeys));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <input type="month" value={ym} onChange={(e) => e.target.value && setYm(e.target.value)}
          className="px-3 py-2 rounded-lg border border-gray-200 text-base bg-white" />
        <span className="text-sm text-gray-400">경영진 전용 · 영업이익 = 공헌이익 − 판관비(공급가액 기준, 과세 항목 ÷1.1)</span>
        <button onClick={openManage} className="ml-auto px-3 py-1.5 rounded-lg border border-gray-200 text-sm text-gray-600 hover:bg-gray-50">⚙ 항목 관리</button>
      </div>

      {/* 전사 요약 */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4">
          <div className="text-sm text-gray-500">매출(공급가액)</div>
          <div className="text-2xl font-bold text-gray-800 mt-1" style={{ letterSpacing: '-0.02em' }}>{won(totalRev)}</div>
        </div>
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4">
          <div className="text-sm text-gray-500">공헌이익</div>
          <div className="text-2xl font-bold text-blue-700 mt-1" style={{ letterSpacing: '-0.02em' }}>{won(totalProf)}</div>
        </div>
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4">
          <div className="text-sm text-gray-500">판관비(합)</div>
          <div className="text-2xl font-bold text-gray-700 mt-1" style={{ letterSpacing: '-0.02em' }}>−{won(totalOpex)}</div>
        </div>
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4">
          <div className="text-sm text-gray-500">영업이익</div>
          <div className={`text-2xl font-bold mt-1 ${totalOper >= 0 ? 'text-green-700' : 'text-red-600'}`} style={{ letterSpacing: '-0.02em' }}>{won(totalOper)}</div>
          <div className="text-xs text-gray-400 mt-0.5">{totalMrev > 0 ? `영업이익률 ${(totalOper / totalMrev * 100).toFixed(1)}%` : ''}</div>
        </div>
      </div>

      {/* 사업자별 롤업 */}
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="px-5 py-3 border-b border-gray-100 text-base font-semibold text-gray-700">사업자별 손익 ({year}년 {month}월)</div>
        <div className="overflow-x-auto">
          <table className="w-full text-base">
            <thead className="bg-gray-50 text-sm text-gray-500">
              <tr>
                <th className="text-left font-medium px-5 py-2.5">사업자</th>
                <th className="text-right font-medium px-4 py-2.5">공헌이익</th>
                <th className="text-right font-medium px-4 py-2.5">판관비</th>
                <th className="text-right font-medium px-5 py-2.5">영업이익</th>
              </tr>
            </thead>
            <tbody>
              {companyRollup.map((r) => (
                <tr key={r.co} className={`border-t border-gray-50 cursor-pointer hover:bg-gray-50 ${r.co === company ? 'bg-blue-50/40' : ''}`} onClick={() => setCompany(r.co)}>
                  <td className="px-5 py-2.5 font-medium text-gray-700">{r.co}</td>
                  <td className="px-4 py-2.5 text-right text-blue-700 font-medium tabular-nums">{won(r.prof)}</td>
                  <td className="px-4 py-2.5 text-right text-gray-500 tabular-nums">−{won(r.opex)}</td>
                  <td className={`px-5 py-2.5 text-right font-semibold tabular-nums ${r.oper >= 0 ? 'text-green-700' : 'text-red-600'}`}>{won(r.oper)}</td>
                </tr>
              ))}
              {monthAgg.othersProf !== 0 && (
                <tr className="border-t border-gray-50 text-gray-400">
                  <td className="px-5 py-2.5">미분류/기타</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{won(monthAgg.othersProf)}</td>
                  <td className="px-4 py-2.5 text-right">−</td>
                  <td className="px-5 py-2.5 text-right tabular-nums">{won(monthAgg.othersProf)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 선택 사업자 판관비 입력 */}
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="px-5 py-3 border-b border-gray-100 flex items-center gap-2 flex-wrap">
          <span className="text-base font-semibold text-gray-700">판관비 입력</span>
          <div className="flex gap-1 bg-gray-100 rounded-lg p-1 ml-1">
            {OPEX_COMPANIES.map((c) => (
              <button key={c} onClick={() => setCompany(c)}
                className={`px-3 py-1 rounded-md text-sm font-medium transition-colors ${company === c ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
                {c}
              </button>
            ))}
          </div>
          <div className="ml-auto flex items-center gap-2">
            <button onClick={() => openAdd()} disabled={busy || inputCats.length === 0}
              className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium disabled:opacity-50">+ 판관비 추가등록</button>
            {detailCatKeys.length > 0 && (
              <button onClick={toggleAll} className="px-3 py-1.5 rounded-lg border border-gray-200 text-sm text-gray-600 hover:bg-gray-50">{allOpen ? '전체 접기' : '전체 펼치기'}</button>
            )}
            <button onClick={copyPrevMonth} disabled={busy} className="px-3 py-1.5 rounded-lg border border-gray-200 text-sm text-gray-600 hover:bg-gray-50 disabled:opacity-50">전월 복사</button>
          </div>
        </div>
        <div className="p-4 sm:p-5 space-y-2">
          {inputCats.map((c) => {
            const hr = autoHr(company, c.key), resv = autoResv(company, c.key);
            const mans = manualList(company, c.key);
            const manTotal = mans.reduce((a, x) => a + x.amount, 0);
            const catTotalSupply = toSupply(c.taxable, manTotal) + toSupply(c.taxable, hr + resv);
            const open = openCats.has(c.key);
            const resvItems = resvDetail.filter(d => d.company === company && d.category === c.key);
            const exclItems = resvItems.filter(d => d.excluded);
            const exclTotal = exclItems.reduce((a, d) => a + d.amount, 0);
            const hasDetail = manTotal > 0 || hr > 0 || resvItems.length > 0; // 전부 제외해도 다시 체크할 수 있게 펼침 유지
            return (
            <div key={c.key} className="border-b border-gray-50 last:border-b-0 pb-2">
              <div className="flex items-center gap-3 flex-wrap">
                <button type="button" onClick={() => hasDetail && setOpenCats((p) => { const n = new Set(p); if (n.has(c.key)) n.delete(c.key); else n.add(c.key); return n; })}
                  className={`w-40 flex-none text-left ${hasDetail ? 'cursor-pointer' : 'cursor-default'}`}>
                  <div className="text-base font-medium text-gray-700 flex items-center gap-1">
                    {hasDetail && <span className={`text-gray-400 text-xs transition-transform ${open ? 'rotate-90' : ''}`}>▸</span>}
                    {c.label}
                  </div>
                  <div className="text-xs text-gray-400 pl-3.5">{c.nature}{c.taxable ? '·과세' : '·면세'}</div>
                </button>
                <div className="flex-1 min-w-[160px] space-y-0.5 text-right">
                  {manTotal > 0 && <div className="text-xs text-gray-500">수동 {won(manTotal)}{mans.length > 1 ? ` · ${mans.length}건` : ''}</div>}
                  {hr > 0 && (
                    <div className="text-xs text-indigo-600">+ 인사(연봉 기준) 자동 {won(hr)}{c.key === 'insurance' ? ` (급여×${Math.round(INSURANCE_RATE * 100)}%)` : ''}</div>
                  )}
                  {resv > 0 && (
                    <div className="text-xs text-emerald-600">+ 결재 지출결의서 자동 {won(resv)}</div>
                  )}
                  {exclItems.length > 0 && (
                    <div className="text-xs text-gray-400">계산 제외 {exclItems.length}건 · {won(exclTotal)}</div>
                  )}
                  {!hasDetail && <div className="text-xs text-gray-300">입력 없음</div>}
                </div>
                <div className="w-32 flex-none text-right">
                  <div className="text-base font-semibold text-gray-800 tabular-nums">{catTotalSupply > 0 ? won(catTotalSupply) : '−'}</div>
                  <div className="text-xs text-gray-400">{catTotalSupply > 0 ? (c.taxable ? '통합·공급가' : '통합·면세') : ''}</div>
                </div>
                <button type="button" onClick={() => openAdd(c.key)} disabled={busy}
                  className="flex-none px-2 py-1 rounded-md border border-gray-200 text-xs text-gray-500 hover:bg-gray-50 disabled:opacity-50" title="이 항목에 추가 등록">+ 추가</button>
              </div>
              {open && (
                <div className="mt-1 ml-3.5 pl-3 border-l-2 border-gray-100 text-sm space-y-0.5 py-1">
                  {mans.map((m) => (
                    <div key={`${m.source}-${m.id}`} className="flex justify-between items-center text-gray-600 group">
                      <span>수동 · {m.label}</span>
                      <span className="flex items-center gap-2">
                        <span className="tabular-nums">{won(m.amount)}</span>
                        <button onClick={() => delManual(m)} disabled={busy} className="text-gray-300 hover:text-red-600 text-xs" title="삭제">×</button>
                      </span>
                    </div>
                  ))}
                  {c.key === 'insurance' && hr > 0 && (
                    <div className="flex justify-between text-indigo-600"><span>인사 · 급여합 {won(hr / INSURANCE_RATE)} × {Math.round(INSURANCE_RATE * 100)}%</span><span className="tabular-nums">{won(hr)}</span></div>
                  )}
                  {resvItems.map((d, i) => (
                    <label key={d.id || i} className={`flex justify-between items-center gap-2 cursor-pointer ${d.excluded ? 'text-gray-400' : 'text-emerald-600'}`}
                      title={d.excluded ? '계산에서 제외됨 — 체크하면 다시 포함' : '체크를 해제하면 판관비·영업이익 계산에서 제외'}>
                      <span className="flex items-center gap-2 min-w-0">
                        <input type="checkbox" checked={!d.excluded} onChange={(e) => toggleResvInclude(d.id, e.target.checked)} className="w-4 h-4 flex-none accent-emerald-600" />
                        <span className={d.excluded ? 'line-through' : ''}>결재 · {d.desc} {d.label && <span className="text-gray-400">({d.label})</span>}</span>
                        {d.excluded && <span className="flex-none text-xs bg-gray-100 text-gray-500 px-1.5 py-0.5 rounded">제외</span>}
                      </span>
                      <span className={`tabular-nums flex-none ${d.excluded ? 'line-through' : ''}`}>{won(d.amount)}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
            );
          })}
          {inputCats.length === 0 && <div className="text-sm text-gray-400 py-4 text-center">활성 항목이 없습니다. ‘⚙ 항목 관리’에서 추가하세요.</div>}
        </div>
        <div className="px-5 py-4 border-t border-gray-100 bg-gray-50/60">
          <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 text-base">
            <span className="text-gray-600">{company} · {month}월</span>
            <span className="text-gray-500">공헌이익 <b className="text-blue-700">{won(cur.prof)}</b></span>
            <span className="text-gray-500">판관비 <b className="text-gray-700">−{won(opexSupply)}</b>
              {opexPaid !== opexSupply && <span className="text-xs text-gray-400"> (지급 {won(opexPaid)})</span>}</span>
            <span className="text-gray-500">영업이익 <b className={operProfit >= 0 ? 'text-green-700' : 'text-red-600'}>{won(operProfit)}</b>
              {operMargin !== null && <span className="text-gray-400 text-sm"> ({operMargin.toFixed(1)}%)</span>}</span>
          </div>
        </div>
      </div>

      <p className="text-xs text-gray-400">
        ⚠️ 건당 택배 실운임(2,300원)은 이미 공헌이익에서 차감됩니다. 판관비 ‘물류·보관비’에는 <b>고정 창고비만</b> 넣어주세요(이중차감 방지).
        판관비는 <b>지급액(카드·계산서 총액) 그대로</b> 입력하세요. 과세 항목은 부가세 포함 금액을 넣으면 자동으로 부가세 제외(÷1.1)되어 반영됩니다. (면세 항목은 그대로)
        <br />각 항목의 금액은 <b>수동 추가 + 자동(결재·인사)을 모두 합산한 통합 금액</b>입니다. ‘+ 추가’ 또는 상단 <b>판관비 추가등록</b>으로 항목별 금액을 등록하면 기존 내용과 합산됩니다.
        <br />결재 자동연동 품목 중 <b>이미 공헌이익에서 차감된 비용(건당 택배비 등)</b>은 항목을 펼쳐 <b>체크를 해제</b>하면 판관비·영업이익 계산에서 빠집니다(결재 문서는 그대로, 다시 체크하면 복원).
        <br /><b className="text-emerald-600">결재(지출결의서) 판관비 태깅분</b>과 <b className="text-indigo-600">4대보험(인사 연봉 기준)</b>은 위 색상 표시로 <b>자동 합산</b>됩니다. 자동으로 잡히는 항목은 여기서 또 입력하지 마세요(이중 반영 방지).
        <br /><b>인건비(급여)는 자동 반영하지 않습니다</b> — 급여는 지출결의서로 등록되므로 이중 반영 방지. 4대보험 = 급여×약{Math.round(INSURANCE_RATE * 100)}%(회사부담 추정). 임대료 등 결재·인사에 없는 고정비만 수동 입력.
      </p>

      {/* 판관비 추가등록 모달 */}
      {addOpen && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-start justify-center p-4 overflow-y-auto" onClick={() => setAddOpen(false)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md my-8" onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-gray-100 flex items-center">
              <div className="text-lg font-semibold text-gray-800">판관비 추가등록 · {company}</div>
              <button onClick={() => setAddOpen(false)} className="ml-auto text-gray-400 hover:text-gray-600 text-xl leading-none">×</button>
            </div>
            <div className="p-5 space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-600 mb-1">항목(카테고리)</label>
                <select value={addCat} onChange={(e) => setAddCat(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 text-base bg-white focus:outline-none focus:ring-2 focus:ring-blue-400">
                  {inputCats.map((c) => <option key={c.key} value={c.key}>{c.label}{c.taxable ? ' (과세)' : ' (면세)'}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-600 mb-1">판관비 내용 <span className="text-gray-400">(선택)</span></label>
                <input value={addLabel} onChange={(e) => setAddLabel(e.target.value)} placeholder="예: 사무실 정수기 렌탈"
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 text-base bg-white focus:outline-none focus:ring-2 focus:ring-blue-400" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-600 mb-1">금액(지급액)</label>
                <input inputMode="numeric" value={addAmount ? Number(parse(addAmount)).toLocaleString('ko-KR') : ''}
                  onChange={(e) => setAddAmount(e.target.value)} placeholder="0"
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 text-base text-right tabular-nums bg-white focus:outline-none focus:ring-2 focus:ring-blue-400" />
                <div className="text-xs text-gray-400 mt-1">과세 항목은 부가세 포함 금액 입력 → 계산 시 자동 ÷1.1 반영.</div>
              </div>
            </div>
            <div className="px-5 py-4 border-t border-gray-100 flex gap-2 justify-end">
              <button onClick={() => setAddOpen(false)} className="px-4 py-2 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50">취소</button>
              <button onClick={addItem} disabled={busy} className="px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium disabled:opacity-50">{busy ? '저장 중…' : '추가'}</button>
            </div>
          </div>
        </div>
      )}

      {/* 항목 관리 모달 */}
      {manageOpen && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-start justify-center p-4 overflow-y-auto" onClick={() => setManageOpen(false)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl my-8" onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-gray-100 flex items-center">
              <div className="text-lg font-semibold text-gray-800">판관비 항목 관리</div>
              <button onClick={() => setManageOpen(false)} className="ml-auto text-gray-400 hover:text-gray-600 text-xl leading-none">×</button>
            </div>
            <div className="p-5 space-y-2 max-h-[60vh] overflow-y-auto">
              <div className="flex items-center gap-2 text-xs text-gray-400 px-1">
                <span className="flex-1">항목 이름</span><span className="w-24">성격</span><span className="w-20 text-center">과세여부</span><span className="w-24 text-center">순서·삭제</span>
              </div>
              {draft.map((c, i) => (
                <div key={c.key} className={`flex items-center gap-2 ${c.active === false ? 'opacity-45' : ''}`}>
                  <input value={c.label} onChange={(e) => updateDraft(i, { label: e.target.value })} placeholder="예: PG수수료"
                    className="flex-1 px-3 py-2 rounded-lg border border-gray-200 text-base bg-white focus:outline-none focus:ring-2 focus:ring-blue-400" />
                  <select value={c.nature} onChange={(e) => updateDraft(i, { nature: e.target.value })}
                    className="w-24 px-2 py-2 rounded-lg border border-gray-200 text-sm bg-white">
                    {NATURES.map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                  <label className="w-20 flex items-center justify-center gap-1.5 cursor-pointer" title="과세면 체크(부가세 포함 금액 입력 → 계산 시 자동 ÷1.1). 급여 등 면세는 체크 해제.">
                    <input type="checkbox" checked={c.taxable} onChange={(e) => updateDraft(i, { taxable: e.target.checked })} className="w-4 h-4 rounded border-gray-300 text-blue-600" />
                    <span className={`text-xs font-medium ${c.taxable ? 'text-blue-600' : 'text-gray-400'}`}>{c.taxable ? '과세' : '면세'}</span>
                  </label>
                  <div className="w-24 flex items-center justify-center gap-0.5">
                    <button onClick={() => moveDraft(i, -1)} className="px-1.5 py-1 text-gray-400 hover:text-gray-700" title="위로">▲</button>
                    <button onClick={() => moveDraft(i, 1)} className="px-1.5 py-1 text-gray-400 hover:text-gray-700" title="아래로">▼</button>
                    {c.active === false
                      ? <button onClick={() => updateDraft(i, { active: true })} className="px-1.5 py-1 text-xs text-blue-600" title="다시 사용">복구</button>
                      : <button onClick={() => removeDraft(i)} className="px-1.5 py-1 text-gray-400 hover:text-red-600" title="삭제(숨김)">🗑</button>}
                  </div>
                </div>
              ))}
              <button onClick={addDraft} className="mt-1 px-3 py-2 rounded-lg border border-dashed border-gray-300 text-sm text-gray-500 hover:bg-gray-50 w-full">+ 항목 추가</button>
              <p className="text-xs text-gray-500 pt-1 leading-relaxed">
                <b className="text-blue-600">과세</b> = 부가세가 붙는 거래(임대·광고·수수료·소모품 등). → 부가세 <b>포함</b> 금액을 그대로 입력하면 계산 시 자동으로 부가세 제외(÷1.1)됩니다.<br />
                <b>면세</b> = 부가세가 없는 항목(급여·4대보험 등). → 지급액 그대로 반영. · 삭제는 숨김 처리(과거 입력 금액 보존).
              </p>
            </div>
            <div className="px-5 py-4 border-t border-gray-100 flex gap-2 justify-end">
              <button onClick={() => setManageOpen(false)} className="px-4 py-2 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50">취소</button>
              <button onClick={saveCats} disabled={catSaving} className="px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium disabled:opacity-50">{catSaving ? '저장 중…' : '항목 저장'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
