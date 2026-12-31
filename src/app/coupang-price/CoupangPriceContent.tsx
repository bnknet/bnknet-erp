'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { supabaseFetchAll } from '@/lib/supabase';
import { loadDbMatches } from '@/lib/orderConvert';
import { buildFeeMap, lookupFee, normalizeMall, type MallFee } from '@/lib/mallFees';
import {
  computeOrderLines, makeUnitCostResolver, UNIT_SHIPPING,
  type FullOrder, type FullInv, type SettleMap, type FeeOverrideMap,
} from '@/lib/salesStats';

// 쿠팡 가격 화면(테스트) — 사방넷으로 수집된 쿠팡 주문에서 '판매 구성(쿠팡 상품·옵션)'별
// 최근 판매가·판매수량·공헌이익률·일자별 추이를 보여 주고, 현재 원가 기준 최소 가격(손익분기·목표)을 계산한다.
// 매출·공헌이익은 매출 현황과 같은 공용 함수(computeOrderLines)를 그대로 쓴다.

interface OrderRow extends FullOrder { collect_quantity?: number; canceled_qty?: number }
type BomRow = { set_name: string; component_name: string; component_qty?: number };

interface DayStat {
  date: string;
  n: number;        // 판매 구성 기준 판매 개수
  amt: number;      // 판매금액 합
  min: number;      // 그날 최저 판매가
  max: number;      // 그날 최고 판매가
  rev: number;      // 공헌이익 계산이 된 줄의 매출(공급가액)
  profit: number;   // 공헌이익
}
interface Listing {
  key: string;
  company: string;
  rep: string;        // 대표상품명
  name: string;       // 쿠팡 상품명(수집상품명)
  option: string;     // 쿠팡 옵션(수집옵션)
  pack: number;       // 판매 구성 1개에 들어가는 낱개 수
  n: number;          // 기간 판매 개수(판매 구성 기준)
  units: number;      // 기간 낱개 수량
  amt: number;        // 기간 판매금액(부가세 포함)
  rev: number;        // 공헌이익 계산이 된 줄의 매출(공급가액)
  profit: number;     // 기간 공헌이익
  missCost: boolean;  // 원가를 몰라 공헌이익을 못 낸 주문이 있음
  unitCost: number | null; // 현재 재고 원가(낱개, 부가세 포함). 세트는 구성품 합
  feeRate: number | null;  // 쿠팡 수수료율(%) — 몰 수수료 화면 값
  days: DayStat[];    // 일자 오름차순
}
type Status = 'loss' | 'under' | 'ok' | 'unknown';
interface Row extends Listing {
  lastDate: string;
  lastAvg: number;
  lastMin: number;
  lastMax: number;
  change: number | null;    // 전 판매일 평균가 대비
  cost: number | null;      // 판매 구성 1개 원가
  breakEven: number | null; // 손익분기 가격(10원 올림)
  target: number | null;    // 목표 가격(10원 올림)
  margin: number | null;    // 기간 공헌이익률(%)
  gap: number | null;       // 최근 판매가 − 손익분기 가격
  status: Status;
}

const COMPANY_ORDER = ['BNKNET', 'IX글로벌', '더블아이', 'SJ글로벌'];
const PERIODS = [7, 14, 30];
const ORDER_SELECT =
  '/orders?select=upload_date,mall_name,product_name,collect_product,collect_option,collect_quantity,quantity,amount,canceled,canceled_qty,company,order_number,delivery_fee,source,manual_cost,manual_shipping,unit_cost';

// 날짜는 KST 기준
const kstDate = (offsetDays = 0) => {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};
const won = (n: number) => Math.round(n).toLocaleString();
const ceil10 = (n: number) => Math.ceil(n / 10) * 10; // 쿠팡 판매가는 10원 단위
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const pct1 = (n: number) => `${(Math.round(n * 10) / 10).toFixed(1)}%`;
// 판매 개수 표시 — 부분반품이 섞이면 소수가 되므로 반올림(1개 미만만 소수 첫째 자리)
const cnt = (n: number) => (n >= 1 ? Math.round(n) : Math.round(n * 10) / 10).toLocaleString();

const STATUS_LABEL: Record<Status, string> = { loss: '손익분기 밑', under: '목표 미달', ok: '정상', unknown: '계산 불가' };
const STATUS_CLASS: Record<Status, string> = {
  loss: 'bg-red-100 text-red-700',
  under: 'bg-amber-100 text-amber-700',
  ok: 'bg-green-100 text-green-700',
  unknown: 'bg-gray-100 text-gray-600',
};

function buildListings(
  orders: OrderRow[], inventory: FullInv[], fees: MallFee[], bom: BomRow[],
  settle: SettleMap, feeOverride: FeeOverrideMap,
): Listing[] {
  // computeOrderLines 가 건너뛰는 줄(취소, 수량·금액 모두 0)을 먼저 빼서 주문 ↔ 계산 줄을 1:1로 맞춘다.
  const valid = orders.filter((o) => !o.canceled && !((Number(o.quantity) || 0) < 1 && (Number(o.amount) || 0) === 0));
  const { lines } = computeOrderLines(valid, inventory, fees, bom, settle, feeOverride);
  if (lines.length !== valid.length) throw new Error('주문 줄 수와 계산 줄 수가 달라 화면을 만들 수 없습니다.');

  const costOf = makeUnitCostResolver(inventory, bom);
  const feeMap = buildFeeMap(fees);
  const map = new Map<string, Listing & { dayMap: Map<string, DayStat> }>();

  valid.forEach((o, i) => {
    const l = lines[i];
    if (l.kind !== '일반' || normalizeMall(l.mall) !== '쿠팡') return;
    const cq = Number(o.collect_quantity) > 0 ? Number(o.collect_quantity) : 1; // 판매 구성 주문 개수
    // 부분취소·부분반품 주문은 수량·금액이 남은 만큼만 들어 있다 → 원래 수량으로 구성을 가르고, 남은 비율만큼만 판매 개수로 센다.
    const origQty = l.qty + Math.max(0, Number(o.canceled_qty) || 0);
    const pack = Math.round((origQty / cq) * 100) / 100;
    const sold = origQty > 0 ? cq * (l.qty / origQty) : cq;
    const name = (o.collect_product || o.product_name || '').trim();
    const key = [l.company, name, l.option, pack].join('|');
    let g = map.get(key);
    if (!g) {
      const fee = lookupFee(feeMap, l.company, l.mall, 0);
      g = {
        key, company: l.company, rep: l.rep, name, option: l.option, pack,
        n: 0, units: 0, amt: 0, rev: 0, profit: 0, missCost: false,
        unitCost: costOf(o), feeRate: fee.found ? fee.rate : null,
        days: [], dayMap: new Map(),
      };
      map.set(key, g);
    }
    g.units += l.qty;
    if (l.profitKnown) { g.rev += l.rev; g.profit += l.profit; } else g.missCost = true;
    if (l.amt <= 0 || sold <= 0) return; // 금액 없는 줄은 가격 통계에서 제외
    const price = l.amt / sold;
    g.n += sold; g.amt += l.amt;
    let d = g.dayMap.get(l.date);
    if (!d) { d = { date: l.date, n: 0, amt: 0, min: price, max: price, rev: 0, profit: 0 }; g.dayMap.set(l.date, d); }
    d.n += sold; d.amt += l.amt;
    if (price < d.min) d.min = price;
    if (price > d.max) d.max = price;
    if (l.profitKnown) { d.rev += l.rev; d.profit += l.profit; }
  });

  const out: Listing[] = [];
  for (const g of map.values()) {
    if (g.n <= 0) continue;
    const { dayMap, ...rest } = g;
    out.push({ ...rest, days: [...dayMap.values()].sort((a, b) => a.date.localeCompare(b.date)) });
  }
  return out;
}

function toRow(l: Listing, targetPct: number): Row {
  const last = l.days[l.days.length - 1];
  const prev = l.days.length > 1 ? l.days[l.days.length - 2] : null;
  const lastAvg = last.amt / last.n;
  const cost = l.unitCost != null ? l.unitCost * l.pack : null;
  const r = l.feeRate != null ? l.feeRate / 100 : null;
  // 공헌이익 = 판매가 − 수수료(판매가×r) − 원가 − 택배 운임. 0이 되는 판매가가 손익분기, 목표율 m이면 분모에서 m을 더 뺀다.
  const base = cost != null && r != null ? cost + UNIT_SHIPPING : null;
  const beRaw = base != null && r != null && 1 - r > 0 ? base / (1 - r) : null;
  const tgRaw = base != null && r != null && 1 - r - targetPct / 100 > 0 ? base / (1 - r - targetPct / 100) : null;
  const breakEven = beRaw != null ? ceil10(beRaw) : null;
  let status: Status = 'unknown';
  if (beRaw != null) status = lastAvg < beRaw ? 'loss' : tgRaw == null || lastAvg < tgRaw ? 'under' : 'ok';
  return {
    ...l,
    lastDate: last.date, lastAvg, lastMin: last.min, lastMax: last.max,
    change: prev ? lastAvg - prev.amt / prev.n : null,
    cost, breakEven, target: tgRaw != null ? ceil10(tgRaw) : null,
    margin: l.rev > 0 ? (l.profit / l.rev) * 100 : null,
    gap: breakEven != null ? lastAvg - breakEven : null,
    status,
  };
}

// 일자별 평균 판매가 추이(판매가 있었던 날만)
function Spark({ days }: { days: DayStat[] }) {
  if (days.length < 2) return <span className="text-sm text-gray-400">-</span>;
  const vals = days.map((d) => d.amt / d.n);
  const min = Math.min(...vals), max = Math.max(...vals);
  const W = 72, H = 24;
  const pts = vals
    .map((v, i) => `${((i / (vals.length - 1)) * W).toFixed(1)},${(max === min ? H / 2 : H - 3 - ((v - min) / (max - min)) * (H - 6)).toFixed(1)}`)
    .join(' ');
  const diff = vals[vals.length - 1] - vals[0];
  const stroke = diff > 0 ? '#dc2626' : diff < 0 ? '#2563eb' : '#6b7280';
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="inline-block align-middle">
      <polyline points={pts} fill="none" stroke={stroke} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function Change({ v }: { v: number | null }) {
  if (v == null) return <span className="text-gray-400">-</span>;
  const r = Math.round(v);
  if (r === 0) return <span className="text-gray-500">변동 없음</span>;
  return r > 0
    ? <span className="text-red-600 font-medium">▲ {won(r)}</span>
    : <span className="text-blue-600 font-medium">▼ {won(-r)}</span>;
}

type SortKey = 'product' | 'margin' | 'gap';

export default function CoupangPriceContent() {
  const [days, setDays] = useState(14);
  const [listings, setListings] = useState<Listing[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [company, setCompany] = useState('전체');
  const [targetPct, setTargetPct] = useState(10);
  const [search, setSearch] = useState('');
  const [warnOnly, setWarnOnly] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>('product');
  const [openKey, setOpenKey] = useState<string | null>(null);

  const since = kstDate(-(days - 1));
  const today = kstDate();

  const load = useCallback(async () => {
    setLoading(true); setLoadError(null);
    try {
      await loadDbMatches(true); // 담당자 등록 매칭을 계산 전에 반영
      const [orders, inventory, fees, bom, stRows, foRows] = await Promise.all([
        supabaseFetchAll<OrderRow>(
          `${ORDER_SELECT}&mall_name=like.*${encodeURIComponent('쿠팡')}*&upload_date=gte.${since}&order=upload_date.asc,id.asc`,
        ),
        supabaseFetchAll<FullInv>('/inventory?select=product_name,company,brand,cost_price'),
        supabaseFetchAll<MallFee>('/mall_fees?select=company,mall,rate'),
        supabaseFetchAll<BomRow>('/product_bom?select=set_name,component_name,component_qty').catch(() => [] as BomRow[]),
        supabaseFetchAll<{ order_number: string; fee: number; cost: number; amount: number }>('/order_settlements?select=order_number,fee,cost,amount')
          .catch(() => [] as { order_number: string; fee: number; cost: number; amount: number }[]),
        supabaseFetchAll<{ order_number: string; fee_rate: number }>('/order_fee_overrides?select=order_number,fee_rate')
          .catch(() => [] as { order_number: string; fee_rate: number }[]),
      ]);
      const settle: SettleMap = new Map();
      for (const s of stRows) if (s.order_number) settle.set(String(s.order_number), { fee: Number(s.fee) || 0, cost: Number(s.cost) || 0, amount: Number(s.amount) || 0 });
      const feeOverride: FeeOverrideMap = new Map();
      for (const f of foRows) if (f.order_number) feeOverride.set(String(f.order_number), Number(f.fee_rate) || 0);
      setListings(buildListings(orders, inventory, fees, bom, settle, feeOverride));
    } catch (e) {
      setListings([]);
      setLoadError(e instanceof Error ? e.message : '데이터를 불러오지 못했습니다.');
    } finally { setLoading(false); }
  }, [since]);

  useEffect(() => { (async () => { await load(); })(); }, [load]);

  const rows = useMemo(() => listings.map((l) => toRow(l, targetPct)), [listings, targetPct]);
  const companies = useMemo(() => {
    const present = new Set(rows.map((r) => r.company));
    return ['전체', ...COMPANY_ORDER.filter((c) => present.has(c)), ...[...present].filter((c) => !COMPANY_ORDER.includes(c)).sort()];
  }, [rows]);
  const scoped = useMemo(() => (company === '전체' ? rows : rows.filter((r) => r.company === company)), [rows, company]);
  // 같은 상품·옵션 문구인데 쿠팡 상품(페이지)이 다른 구성 — 구분되도록 쿠팡 상품명을 함께 보여 준다.
  const sameOption = useMemo(() => {
    const c = new Map<string, number>();
    for (const r of rows) { const k = `${r.company}|${r.rep}|${r.option}|${r.pack}`; c.set(k, (c.get(k) || 0) + 1); }
    return c;
  }, [rows]);
  const showName = (r: Row) => !r.option || (sameOption.get(`${r.company}|${r.rep}|${r.option}|${r.pack}`) || 0) > 1;

  const summary = useMemo(() => {
    let amt = 0, n = 0, rev = 0, profit = 0, loss = 0, under = 0;
    for (const r of scoped) {
      amt += r.amt; n += r.n; rev += r.rev; profit += r.profit;
      if (r.status === 'loss') loss++;
      if (r.status === 'under') under++;
    }
    return { amt, n, profit, margin: rev > 0 ? (profit / rev) * 100 : null, loss, under };
  }, [scoped]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    let v = scoped;
    if (q) v = v.filter((r) => `${r.rep} ${r.name} ${r.option}`.toLowerCase().includes(q));
    if (warnOnly) v = v.filter((r) => r.status === 'loss' || r.status === 'under');
    const out = [...v];
    if (sortKey === 'margin') out.sort((a, b) => (a.margin ?? Infinity) - (b.margin ?? Infinity));
    else if (sortKey === 'gap') out.sort((a, b) => (a.gap ?? Infinity) - (b.gap ?? Infinity));
    else {
      // 상품별 판매금액 많은 순 → 같은 상품 안에서는 판매 구성 판매금액 많은 순
      const repAmt = new Map<string, number>();
      for (const r of v) { const k = `${r.company}|${r.rep}`; repAmt.set(k, (repAmt.get(k) || 0) + r.amt); }
      out.sort((a, b) => {
        const ka = `${a.company}|${a.rep}`, kb = `${b.company}|${b.rep}`;
        if (ka !== kb) return (repAmt.get(kb) || 0) - (repAmt.get(ka) || 0) || ka.localeCompare(kb);
        return b.amt - a.amt;
      });
    }
    return out;
  }, [scoped, search, warnOnly, sortKey]);

  function exportExcel() {
    const main = visible.map((r) => ({
      사업자: r.company, 상품: r.rep, '쿠팡 상품명': r.name, 옵션: r.option, '구성 낱개 수': r.pack,
      '최근 판매일': r.lastDate, '최근 판매가(평균)': Math.round(r.lastAvg), '최근 최저가': Math.round(r.lastMin), '최근 최고가': Math.round(r.lastMax),
      '전 판매일 대비': r.change == null ? '' : Math.round(r.change),
      '판매 개수': Math.round(r.n * 10) / 10, '낱개 수량': r.units, '판매금액(부가세 포함)': Math.round(r.amt),
      공헌이익: Math.round(r.profit), '공헌이익률(%)': r.margin == null ? '' : Math.round(r.margin * 10) / 10,
      '원가(구성 기준)': r.cost == null ? '' : Math.round(r.cost), '쿠팡 수수료율(%)': r.feeRate ?? '',
      '손익분기 가격': r.breakEven ?? '', [`목표 가격(${targetPct}%)`]: r.target ?? '', 상태: STATUS_LABEL[r.status],
    }));
    const daily = visible.flatMap((r) => r.days.map((d) => ({
      사업자: r.company, 상품: r.rep, '쿠팡 상품명': r.name, 옵션: r.option, 일자: d.date,
      '평균 판매가': Math.round(d.amt / d.n), 최저가: Math.round(d.min), 최고가: Math.round(d.max), '판매 개수': Math.round(d.n * 10) / 10,
      '공헌이익률(%)': d.rev > 0 ? Math.round((d.profit / d.rev) * 1000) / 10 : '',
    })));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(main), '판매 구성별');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(daily), '일자별');
    XLSX.writeFile(wb, `쿠팡가격_${since}_${today}.xlsx`);
  }

  const marginClass = (m: number | null) =>
    m == null ? 'text-gray-500' : m < 0 ? 'text-red-600' : m < targetPct ? 'text-amber-600' : 'text-green-700';

  const dayTable = (r: Row) => (
    <div className="overflow-x-auto">
      <table className="text-sm min-w-[520px] w-full">
        <thead>
          <tr className="text-gray-500 border-b border-gray-200">
            <th className="py-1.5 text-left font-medium">일자</th>
            <th className="py-1.5 text-right font-medium">평균 판매가</th>
            <th className="py-1.5 text-right font-medium">최저 ~ 최고</th>
            <th className="py-1.5 text-right font-medium">전 판매일 대비</th>
            <th className="py-1.5 text-right font-medium">판매 개수</th>
            <th className="py-1.5 text-right font-medium">공헌이익률</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {[...r.days].reverse().map((d, i, arr) => {
            const before = arr[i + 1];
            const avg = d.amt / d.n;
            const m = d.rev > 0 ? (d.profit / d.rev) * 100 : null;
            return (
              <tr key={d.date}>
                <td className="py-1.5 text-gray-700">{md(d.date)}</td>
                <td className="py-1.5 text-right font-medium text-gray-800">{won(avg)}</td>
                <td className="py-1.5 text-right text-gray-600">{d.min === d.max ? '-' : `${won(d.min)} ~ ${won(d.max)}`}</td>
                <td className="py-1.5 text-right"><Change v={before ? avg - before.amt / before.n : null} /></td>
                <td className="py-1.5 text-right text-gray-700">{cnt(d.n)}</td>
                <td className={`py-1.5 text-right font-medium ${marginClass(m)}`}>{m == null ? '-' : pct1(m)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className="space-y-4">
      {/* 조건 */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex gap-1.5 flex-wrap">
          {companies.map((c) => (
            <button key={c} onClick={() => setCompany(c)}
              className={`px-3 py-1.5 rounded-lg text-base font-medium ${company === c ? 'bg-slate-700 text-white' : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'}`}>{c}</button>
          ))}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex gap-1 bg-gray-100 rounded-lg p-0.5">
            {PERIODS.map((p) => (
              <button key={p} onClick={() => setDays(p)}
                className={`px-3 py-1 rounded-md text-sm font-medium ${days === p ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>최근 {p}일</button>
            ))}
          </div>
          <label className="flex items-center gap-1.5 text-sm text-gray-600">
            목표 공헌이익률
            <input type="number" min={0} max={80} step={0.5} value={targetPct}
              onChange={(e) => setTargetPct(Math.min(80, Math.max(0, Number(e.target.value) || 0)))}
              className="w-16 text-right px-2 py-1 border border-gray-200 rounded-lg text-base focus:outline-none focus:ring-2 focus:ring-blue-400" />
            %
          </label>
          <button onClick={exportExcel} disabled={visible.length === 0}
            className="px-3 py-1.5 text-sm border border-gray-200 rounded-lg text-gray-600 hover:bg-gray-50 disabled:opacity-40">📊 엑셀</button>
        </div>
      </div>

      {loadError && (
        <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl px-4 py-3 text-base">
          데이터를 불러오지 못했습니다: {loadError}
          <button onClick={load} className="ml-3 underline">다시 시도</button>
        </div>
      )}

      {loading ? (
        <div className="text-center py-12 text-gray-400">불러오는 중...</div>
      ) : (
        <>
          {/* 요약 */}
          <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
              <div className="text-sm text-gray-500">쿠팡 판매금액 ({md(since)}~{md(today)})</div>
              <div className="text-2xl font-bold text-gray-800 mt-1">{won(summary.amt)}원</div>
              <div className="text-sm text-gray-600 mt-0.5">판매 {cnt(summary.n)}개 · 부가세 포함</div>
            </div>
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
              <div className="text-sm text-gray-500">공헌이익률</div>
              <div className={`text-2xl font-bold mt-1 ${marginClass(summary.margin)}`}>{summary.margin == null ? '-' : pct1(summary.margin)}</div>
              <div className="text-sm text-gray-600 mt-0.5">공헌이익 {won(summary.profit)}원</div>
            </div>
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
              <div className="text-sm text-gray-500">손익분기 밑으로 팔리는 구성</div>
              <div className={`text-2xl font-bold mt-1 ${summary.loss > 0 ? 'text-red-600' : 'text-gray-800'}`}>{summary.loss}개</div>
              <div className="text-sm text-gray-600 mt-0.5">최근 판매가 기준</div>
            </div>
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
              <div className="text-sm text-gray-500">목표 {targetPct}% 미달 구성</div>
              <div className={`text-2xl font-bold mt-1 ${summary.under > 0 ? 'text-amber-600' : 'text-gray-800'}`}>{summary.under}개</div>
              <div className="text-sm text-gray-600 mt-0.5">손익분기는 넘음</div>
            </div>
          </div>

          {/* 검색·정렬 */}
          <div className="flex items-center gap-3 flex-wrap">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="상품명·옵션 검색"
              className="flex-1 min-w-[180px] max-w-sm px-3 py-2 border border-gray-200 rounded-lg text-base focus:outline-none focus:ring-2 focus:ring-blue-400" />
            <select value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)}
              className="px-3 py-2 border border-gray-200 rounded-lg text-base text-gray-700 bg-white">
              <option value="product">상품별 판매금액 많은 순</option>
              <option value="margin">공헌이익률 낮은 순</option>
              <option value="gap">손익분기 여유 적은 순</option>
            </select>
            <label className="flex items-center gap-1.5 text-base text-gray-700">
              <input type="checkbox" checked={warnOnly} onChange={(e) => setWarnOnly(e.target.checked)} className="w-4 h-4" />
              주의 구성만
            </label>
            <span className="text-sm text-gray-500">{visible.length}개 구성</span>
          </div>

          {visible.length === 0 ? (
            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 py-12 text-center text-gray-500">
              조건에 맞는 쿠팡 판매 내역이 없습니다.
            </div>
          ) : (
            <>
              {/* 데스크탑 표 */}
              <div className="hidden sm:block bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-base min-w-[860px]">
                    <thead className="bg-gray-50 border-b border-gray-100">
                      <tr className="text-sm text-gray-500 whitespace-nowrap">
                        <th className="px-4 py-3 text-left font-medium">상품 · 판매 구성</th>
                        <th className="px-3 py-3 text-right font-medium">최근 판매가 (전 판매일 대비)</th>
                        <th className="px-3 py-3 text-center font-medium">추이</th>
                        <th className="px-3 py-3 text-right font-medium">판매</th>
                        <th className="px-3 py-3 text-right font-medium">공헌이익률</th>
                        <th className="px-3 py-3 text-right font-medium">원가</th>
                        <th className="px-3 py-3 text-right font-medium">최소 가격</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {visible.map((r) => (
                        <Fragment key={r.key}>
                          <tr onClick={() => setOpenKey(openKey === r.key ? null : r.key)} className="cursor-pointer hover:bg-gray-50">
                            <td className="px-4 py-2.5">
                              <div className="font-medium text-gray-800">
                                {r.rep}
                                <span className={`ml-2 inline-block whitespace-nowrap px-2 py-0.5 rounded-full text-sm font-medium ${STATUS_CLASS[r.status]}`}>{STATUS_LABEL[r.status]}</span>
                              </div>
                              <div className="text-sm text-gray-600">
                                {r.option || '옵션 없음'}
                                {r.pack !== 1 && <span className="ml-1.5 text-gray-500">(낱개 {r.pack}개)</span>}
                                {company === '전체' && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">{r.company}</span>}
                              </div>
                              {showName(r) && <div className="text-sm text-gray-500 max-w-[340px] truncate" title={r.name}>{r.name}</div>}
                            </td>
                            <td className="px-3 py-2.5 text-right whitespace-nowrap">
                              <div><span className="font-bold text-gray-800">{won(r.lastAvg)}</span><span className="ml-2 text-sm"><Change v={r.change} /></span></div>
                              <div className="text-sm text-gray-600">
                                {md(r.lastDate)}{r.lastMin !== r.lastMax && ` · ${won(r.lastMin)}~${won(r.lastMax)}`}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-center"><Spark days={r.days} /></td>
                            <td className="px-3 py-2.5 text-right whitespace-nowrap">
                              <div className="text-gray-800">{cnt(r.n)}개</div>
                              <div className="text-sm text-gray-600">{won(r.amt)}원</div>
                            </td>
                            <td className="px-3 py-2.5 text-right whitespace-nowrap">
                              <div className={`font-bold ${marginClass(r.margin)}`}>{r.margin == null ? '-' : pct1(r.margin)}</div>
                              <div className="text-sm text-gray-600">{r.margin == null ? '원가 없음' : `${won(r.profit)}원`}</div>
                            </td>
                            <td className="px-3 py-2.5 text-right text-gray-700">{r.cost == null ? '-' : won(r.cost)}</td>
                            <td className="px-3 py-2.5 text-right whitespace-nowrap">
                              <div className="text-gray-700"><span className="text-sm text-gray-500 mr-1.5">손익분기</span>{r.breakEven == null ? '-' : won(r.breakEven)}</div>
                              <div className="font-medium text-gray-800"><span className="text-sm font-normal text-gray-500 mr-1.5">목표 {targetPct}%</span>{r.target == null ? '-' : won(r.target)}</div>
                            </td>
                          </tr>
                          {openKey === r.key && (
                            <tr className="bg-gray-50">
                              <td colSpan={7} className="px-4 py-3">
                                <div className="text-sm text-gray-600 mb-2">쿠팡 상품명: {r.name}{r.missCost && ' · 원가를 몰라 공헌이익 계산에서 빠진 주문이 있습니다'}</div>
                                {dayTable(r)}
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 모바일 카드 */}
              <div className="sm:hidden space-y-3">
                {visible.map((r) => (
                  <div key={r.key} className="bg-white rounded-2xl shadow-sm border border-gray-100 p-4">
                    <div className="flex items-start justify-between gap-2" onClick={() => setOpenKey(openKey === r.key ? null : r.key)}>
                      <div className="min-w-0">
                        <div className="font-medium text-gray-800">{r.rep}</div>
                        <div className="text-sm text-gray-600">
                          {r.option || '옵션 없음'}{r.pack !== 1 && ` (낱개 ${r.pack}개)`}{company === '전체' && ` · ${r.company}`}
                        </div>
                        {showName(r) && <div className="text-sm text-gray-500 truncate">{r.name}</div>}
                      </div>
                      <span className={`flex-shrink-0 whitespace-nowrap px-2 py-0.5 rounded-full text-sm font-medium ${STATUS_CLASS[r.status]}`}>{STATUS_LABEL[r.status]}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-x-4 gap-y-2 mt-3 text-sm">
                      <div>
                        <div className="text-gray-500">최근 판매가 ({md(r.lastDate)})</div>
                        <div className="text-lg font-bold text-gray-800">{won(r.lastAvg)}</div>
                        <div><Change v={r.change} /></div>
                      </div>
                      <div>
                        <div className="text-gray-500">공헌이익률</div>
                        <div className={`text-lg font-bold ${marginClass(r.margin)}`}>{r.margin == null ? '-' : pct1(r.margin)}</div>
                        <div className="text-gray-600">판매 {cnt(r.n)}개</div>
                      </div>
                      <div>
                        <div className="text-gray-500">손익분기 가격</div>
                        <div className="text-base text-gray-800">{r.breakEven == null ? '-' : won(r.breakEven)}</div>
                      </div>
                      <div>
                        <div className="text-gray-500">목표 가격 ({targetPct}%)</div>
                        <div className="text-base font-medium text-gray-800">{r.target == null ? '-' : won(r.target)}</div>
                      </div>
                    </div>
                    {openKey === r.key && <div className="mt-3 pt-3 border-t border-gray-100">{dayTable(r)}</div>}
                  </div>
                ))}
              </div>
            </>
          )}

          <div className="text-sm text-gray-600 space-y-1">
            <p>· 판매가는 사방넷으로 수집해 ERP에 올린 쿠팡 주문의 판매금액을 주문 개수로 나눈 값이며, ERP 등록일 기준입니다. 줄을 누르면 일자별 가격이 보입니다.</p>
            <p>· 공헌이익률은 매출 현황과 같은 계산입니다(판매 시점 원가, 쿠팡 수수료율, 주문당 택배 운임 {won(UNIT_SHIPPING)}원). 광고비·쿠폰은 들어 있지 않습니다.</p>
            <p>· 손익분기 가격 = (현재 원가 × 구성 낱개 수 + 택배 운임) ÷ (1 − 쿠팡 수수료율). 목표 가격은 여기서 목표 공헌이익률만큼 더 남는 가격입니다. 10원 단위로 올림했습니다.</p>
            <p>· 쿠팡 Wing 자동 가격 조정의 &lsquo;최소 가격&rsquo;을 정할 때 참고하시면 됩니다.</p>
          </div>
        </>
      )}
    </div>
  );
}
