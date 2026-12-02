-- 브랜드별 판매 유형 (2026-12-02) — 매출현황 '판매 유형별 매출'(홈쇼핑 제품 / 공식벤더 / 도매) 집계용
-- · 브랜드마다 유형을 한 번 지정(사업자와 무관하게 동일). 도매는 브랜드가 아니라 주문 경로(도매·직거래 등록)로 구분.
-- · 유형이 없는 브랜드는 화면에서 '미분류'로 표시.
-- 재실행 안전.

create table if not exists public.brand_sales_types (
  brand      text primary key,          -- inventory.brand 와 같은 값
  sales_type text not null,             -- '홈쇼핑 제품' | '공식벤더' (추가 유형은 코드 SALES_TYPES 에 등록)
  updated_by text,
  updated_at timestamptz not null default now()
);

alter table public.brand_sales_types enable row level security;
drop policy if exists "temp_anon_all_brand_sales_types" on public.brand_sales_types;
create policy "temp_anon_all_brand_sales_types" on public.brand_sales_types
  for all to anon using (true) with check (true);

notify pgrst, 'reload schema';
