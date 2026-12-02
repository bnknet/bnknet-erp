// 판매 유형(취급 유형) — 매출현황 '판매 유형별 매출'.
// 규칙: 도매·직거래로 등록한 주문은 브랜드와 무관하게 '도매'. 그 외 주문은 브랜드에 지정된 유형.
//       유형이 없는 브랜드·브랜드를 알 수 없는 매출은 '미분류'. 버킷은 서로 겹치지 않아 합계 = 전체 매출.
export const SALES_TYPES = ['홈쇼핑 제품', '공식벤더'] as const; // 브랜드에 지정하는 유형(추가 시 여기에)
export type SalesType = (typeof SALES_TYPES)[number];
export type SalesBucket = SalesType | '도매' | '미분류';
export const SALES_BUCKETS: SalesBucket[] = [...SALES_TYPES, '도매', '미분류'];

export interface TypeAgg { rev: number; prof: number; mrev: number }
export const emptyAgg = (): TypeAgg => ({ rev: 0, prof: 0, mrev: 0 });
export const emptyBuckets = (): Record<SalesBucket, TypeAgg> =>
  Object.fromEntries(SALES_BUCKETS.map((b) => [b, emptyAgg()])) as Record<SalesBucket, TypeAgg>;

type LineLike = { kind: string; brand: string };

export function bucketOf(line: LineLike, brandTypes: Map<string, string>): SalesBucket {
  if (line.kind === '도매') return '도매';
  const t = line.brand ? brandTypes.get(line.brand) : undefined;
  return (SALES_TYPES as readonly string[]).includes(t || '') ? (t as SalesType) : '미분류';
}

// 버킷 안에서 무엇이 매출을 만들었는지(펼쳐보기용 이름). 미분류는 이유가 보이게.
export function detailLabel(line: LineLike, bucket: SalesBucket): string {
  if (bucket !== '미분류') return line.brand || '(브랜드 미등록 상품)';
  if (line.kind === '과거') return '과거 실적 (브랜드 정보 없음)';
  if (line.kind === '로켓그로스') return '쿠팡 로켓그로스 (직접 입력분)';
  return line.brand ? `${line.brand} (유형 미지정)` : '브랜드 미등록 상품';
}
