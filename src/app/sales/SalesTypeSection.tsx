'use client';

import { useState } from 'react';
import { SALES_BUCKETS, SALES_TYPES, type SalesBucket, type TypeAgg } from '@/lib/salesType';
import { promptReloadIfStale } from '@/lib/staleChunk';

// 매출현황 — 판매 유형별 매출(홈쇼핑 제품 / 공식벤더 / 도매). 계산은 SalesContent(공용 computeOrderLines 결과)에서 넘겨받는다.
export interface TypeRow { company: string; buckets: Record<SalesBucket, TypeAgg>; total: TypeAgg }
interface Props {
  rows: TypeRow[];                                              // 사업자별(매출 큰 순)
  detail: Record<SalesBucket, { name: string; rev: number; prof: number; mrev: number }[]>; // 버킷별 브랜드 내역
  brandList: { brand: string; rev: number }[];                  // 설정용: 전체 브랜드 + 기간 온라인 매출
  brandTypes: Map<string, string>;
  onSetType: (brand: string, type: string | null) => void;
  canEdit: boolean;
  supported: boolean;                                           // false = db/brand_sales_types.sql 미적용
  periodLabel: string;
  companyFilter: string;
}

const won = (n: number) => `${Math.round(n).toLocaleString('ko-KR')}원`;
const pct = (a: number, b: number) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : '-');
const BUCKET_STYLE: Record<SalesBucket, string> = {
  '홈쇼핑 제품': 'text-orange-700', '공식벤더': 'text-blue-700', '도매': 'text-emerald-700', '미분류': 'text-red-600',
};

export default function SalesTypeSection({ rows, detail, brandList, brandTypes, onSetType, canEdit, supported, periodLabel, companyFilter }: Props) {
  const [open, setOpen] = useState<SalesBucket | null>(null);
  const [settingOpen, setSettingOpen] = useState(false);

  const sum = (pick: (r: TypeRow) => TypeAgg) => rows.reduce((a, r) => { const v = pick(r); return { rev: a.rev + v.rev, prof: a.prof + v.prof, mrev: a.mrev + v.mrev }; }, { rev: 0, prof: 0, mrev: 0 });
  const grand = sum((r) => r.total);
  const colTotals = Object.fromEntries(SALES_BUCKETS.map((b) => [b, sum((r) => r.buckets[b])])) as Record<SalesBucket, TypeAgg>;
  const showUnclassified = colTotals['미분류'].rev > 0;
  const cols = SALES_BUCKETS.filter((b) => b !== '미분류' || showUnclassified);
  const untagged = brandList.filter((b) => !brandTypes.get(b.brand));
  const untaggedWithSales = untagged.filter((b) => b.rev > 0);

  const totalCell = (v: TypeAgg) => (
    <td className="py-2 pr-3 text-right align-top">
      <div className="font-semibold text-gray-800 tabular-nums">{won(v.rev)}</div>
      <div className="text-sm font-medium text-gray-700 tabular-nums mt-0.5">이익률 {v.mrev > 0 ? `${Math.round((v.prof / v.mrev) * 100)}%` : '-'}</div>
      <div className={`text-sm tabular-nums ${v.prof < 0 ? 'text-red-600' : 'text-gray-600'}`}>공헌이익 {won(v.prof)}</div>
    </td>
  );
  const cell = (key: string, v: TypeAgg, base: number) => (
    <td key={key} className="py-2 pr-3 text-right align-top">
      {v.rev > 0 ? (
        <>
          <div className="text-gray-800 tabular-nums">{won(v.rev)}</div>
          <div className="text-sm font-medium text-gray-700 tabular-nums mt-0.5">비중 {pct(v.rev, base)} · 이익률 {v.mrev > 0 ? `${Math.round((v.prof / v.mrev) * 100)}%` : '-'}</div>
          <div className={`text-sm tabular-nums ${v.prof < 0 ? 'text-red-600' : 'text-gray-600'}`}>공헌이익 {won(v.prof)}</div>
        </>
      ) : <span className="text-gray-300">−</span>}
    </td>
  );

  async function exportExcel() {
    try {
      const XLSX = await import('xlsx');
      const a: Record<string, string | number>[] = [];
      for (const r of [...rows, { company: '전체', buckets: colTotals, total: grand }]) {
        for (const b of cols) {
          const v = r.buckets[b];
          a.push({ 기간: periodLabel, 사업자: r.company, 판매유형: b, '매출(공급가액)': Math.round(v.rev), '사업자 내 비중(%)': r.total.rev > 0 ? Math.round((v.rev / r.total.rev) * 1000) / 10 : 0, 공헌이익: Math.round(v.prof), '공헌이익률(%)': v.mrev > 0 ? Math.round((v.prof / v.mrev) * 1000) / 10 : 0 });
        }
      }
      const d: Record<string, string | number>[] = [];
      for (const b of cols) for (const x of detail[b]) d.push({ 기간: periodLabel, 판매유형: b, 브랜드: x.name, '매출(공급가액)': Math.round(x.rev), '유형 내 비중(%)': colTotals[b].rev > 0 ? Math.round((x.rev / colTotals[b].rev) * 1000) / 10 : 0, 공헌이익: Math.round(x.prof), '공헌이익률(%)': x.mrev > 0 ? Math.round((x.prof / x.mrev) * 1000) / 10 : 0 });
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(a), '사업자×판매유형');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(d), '판매유형×브랜드');
      XLSX.writeFile(wb, `판매유형별매출_${periodLabel.replace(/[^0-9A-Za-z가-힣~.-]/g, '_')}.xlsx`);
    } catch (e) {
      if (!promptReloadIfStale(e)) alert('엑셀 내보내기 중 오류가 발생했습니다.');
    }
  }

  return (
    <div className="bg-white rounded-xl p-5 shadow-sm border border-gray-100">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <h3 className="font-semibold text-gray-700">판매 유형별 매출</h3>
        <div className="flex items-center gap-2">
          <span className="text-sm text-gray-400">{companyFilter === '전체' ? '전 사업자' : companyFilter} · {periodLabel}</span>
          <button onClick={exportExcel} disabled={rows.length === 0} className="px-3 py-1.5 rounded-lg border border-gray-200 text-sm text-gray-600 hover:bg-gray-50 disabled:opacity-50">엑셀</button>
          {canEdit && <button onClick={() => setSettingOpen(true)} className="px-3 py-1.5 rounded-lg border border-blue-200 text-sm text-blue-700 hover:bg-blue-50">⚙ 브랜드 유형 설정{untagged.length > 0 ? ` (미지정 ${untagged.length})` : ''}</button>}
        </div>
      </div>

      {!supported && (
        <div className="mb-3 text-sm bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2">
          브랜드 유형을 저장할 테이블이 아직 없습니다. Supabase에서 <b>db/brand_sales_types.sql</b>을 실행하면 유형을 지정할 수 있습니다. (그 전에는 도매 외 매출이 모두 미분류로 보입니다)
        </div>
      )}
      {supported && untaggedWithSales.length > 0 && (
        <div className="mb-3 text-sm bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2">
          ⚠️ 이 기간에 매출이 있는데 유형이 지정되지 않은 브랜드 {untaggedWithSales.length}개 — {untaggedWithSales.slice(0, 6).map((b) => b.brand).join(', ')}{untaggedWithSales.length > 6 ? ' 외' : ''}. {canEdit ? '‘브랜드 유형 설정’에서 지정해 주세요.' : '실장님께 유형 지정을 요청해 주세요.'}
        </div>
      )}

      {rows.length === 0 ? <div className="text-center text-gray-400 py-6">해당 기간 매출이 없습니다</div> : (
        <div className="overflow-x-auto">
          <table className="w-full text-base">
            <thead>
              <tr className="text-sm text-gray-400 border-b">
                <th className="py-2 pr-3 text-left">사업자</th>
                {cols.map((b) => <th key={b} className={`py-2 pr-3 text-right font-semibold ${BUCKET_STYLE[b]}`}>{b}</th>)}
                <th className="py-2 pr-3 text-right">합계</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.company} className="border-b border-gray-50">
                  <td className="py-2 pr-3 align-top">
                    <div className="font-medium text-gray-700">{r.company}</div>
                    <div className="text-sm font-medium text-gray-600">전체의 {pct(r.total.rev, grand.rev)}</div>
                  </td>
                  {cols.map((b) => cell(b, r.buckets[b], r.total.rev))}
                  {totalCell(r.total)}
                </tr>
              ))}
              <tr className="bg-gray-50/70 font-semibold">
                <td className="py-2 pr-3 text-gray-700 align-top">전체</td>
                {cols.map((b) => cell(b, colTotals[b], grand.rev))}
                {totalCell(grand)}
              </tr>
            </tbody>
          </table>
          <p className="text-xs text-gray-400 mt-2">
            금액 = 매출(공급가액). 둘째 줄 = 그 사업자 매출 중 비중 · 공헌이익률, 셋째 줄 = 공헌이익 금액. <b>도매</b>는 도매·직거래로 등록한 주문(브랜드 무관), 그 외는 브랜드에 지정한 유형으로 분류합니다.
            <br />ERP 이전(2026년 6월까지) 실적은 사업자별 브랜드 정보가 없어, <b>전체 사업자 조회 시 ‘과거 실적’ 한 줄</b>로 브랜드 실적표 기준 분류합니다(도매 구분 없음 · 상단 매출 합계와 소폭 다를 수 있음). 사업자를 선택하면 과거 구간은 미분류로 표시됩니다.
          </p>
          <div className="flex flex-wrap gap-2 mt-3">
            {cols.filter((b) => colTotals[b].rev > 0).map((b) => (
              <button key={b} onClick={() => setOpen(open === b ? null : b)}
                className={`px-3 py-1.5 rounded-lg text-sm border ${open === b ? 'bg-slate-700 text-white border-slate-700' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'}`}>
                {b} 브랜드 보기 {open === b ? '▴' : '▾'}
              </button>
            ))}
          </div>
          {open && (
            <table className="w-full text-sm mt-3">
              <thead>
                <tr className="text-xs text-gray-400 border-b">
                  <th className="py-1.5 pr-3 text-left">{open} · 브랜드</th><th className="py-1.5 pr-3 text-right">매출</th>
                  <th className="py-1.5 pr-3 text-right">유형 내 비중</th><th className="py-1.5 pr-3 text-right">공헌이익</th><th className="py-1.5 pr-3 text-right">공헌이익률</th>
                </tr>
              </thead>
              <tbody>
                {detail[open].map((x) => (
                  <tr key={x.name} className="border-b border-gray-50">
                    <td className="py-1.5 pr-3 text-gray-700">{x.name}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums text-gray-700">{won(x.rev)}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums text-gray-500">{pct(x.rev, colTotals[open].rev)}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums text-gray-500">{won(x.prof)}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums text-gray-500">{x.mrev > 0 ? `${Math.round((x.prof / x.mrev) * 100)}%` : '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* 브랜드 유형 설정 */}
      {settingOpen && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-start justify-center p-4 overflow-y-auto" onClick={() => setSettingOpen(false)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-xl my-8" onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-gray-100 flex items-center">
              <div>
                <div className="text-lg font-semibold text-gray-800">브랜드 유형 설정</div>
                <div className="text-xs text-gray-400 mt-0.5">브랜드마다 한 번만 지정하면 과거 매출까지 함께 분류됩니다. 누르는 즉시 저장됩니다.</div>
              </div>
              <button onClick={() => setSettingOpen(false)} className="ml-auto text-gray-400 hover:text-gray-600 text-xl leading-none">×</button>
            </div>
            <div className="p-4 max-h-[65vh] overflow-y-auto divide-y divide-gray-50">
              {brandList.length === 0 && <div className="text-sm text-gray-400 py-6 text-center">재고에 등록된 브랜드가 없습니다</div>}
              {brandList.map((b) => {
                const cur = brandTypes.get(b.brand) || '';
                return (
                  <div key={b.brand} className="py-2 flex flex-wrap items-center gap-2">
                    <div className="flex-1 min-w-[120px]">
                      <div className={`font-medium ${cur ? 'text-gray-700' : 'text-red-600'}`}>{b.brand}</div>
                      <div className="text-xs text-gray-400">이 기간 매출(도매 제외) {b.rev > 0 ? won(b.rev) : '없음'}</div>
                    </div>
                    <div className="flex gap-1">
                      {SALES_TYPES.map((t) => (
                        <button key={t} disabled={!supported} onClick={() => onSetType(b.brand, t)}
                          className={`px-3 py-1.5 rounded-lg text-sm border disabled:opacity-50 ${cur === t ? 'bg-blue-600 text-white border-blue-600' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'}`}>{t}</button>
                      ))}
                      <button disabled={!supported || !cur} onClick={() => onSetType(b.brand, null)}
                        className="px-2.5 py-1.5 rounded-lg text-sm border border-gray-200 text-gray-400 hover:bg-gray-50 disabled:opacity-40" title="유형 지정 해제">해제</button>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="px-5 py-3 border-t border-gray-100 flex justify-between items-center">
              <span className="text-xs text-gray-400">도매는 여기서 지정하지 않습니다(도매·직거래 주문은 자동으로 도매로 집계).</span>
              <button onClick={() => setSettingOpen(false)} className="px-4 py-2 rounded-lg bg-slate-700 hover:bg-slate-800 text-white text-sm font-medium">닫기</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
