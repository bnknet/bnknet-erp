-- 브랜드명 통합 + 과거 브랜드 판매 유형 입력 기록 (2026-12-02, 실장 지시 · ERP API로 적용 완료 — 실행 불필요)
-- 1) 과거 브랜드 실적표(brand_sales) 이름 통합: 그레이온→그레인온(3행), 월라쥬→웰라쥬(8행), 더 향→더향(4행), 이경제→이경제 흑염소(7행)
-- 2) 재고·상품마스터 브랜드: 이경제 → 이경제 흑염소 (각 1건, '이경제 흑염소진액 진 30포')
-- 3) brand_sales_types 입력 18건(대리 입력) + 옛 이름 '이경제' 삭제:
--    홈쇼핑 제품: 이경제 흑염소, 웰라쥬, 종근당건강, 리투알, 홀리데이즈, 딥트, 세라몰, 라이필, 김오곤, GC녹십자, 뉴트리원, 에이지투웨니스
--    공식벤더: 에스떼미알레, 이선민알부민, 공병, 가방, 아르데코, GC녹십자 겔   ('더 향'은 기존 '더향'(공식벤더)로 통합)
-- 유형 미지정으로 남은 과거 브랜드(실장 회신 대기): 하이뮨, 알부민, 리즐온, 그레인온, 트루알엑스, 알레스버, 실크테라피, 마이메이트, 김오곤 알부민, 코이

-- ─── 되돌릴 때만 실행 ───
/*
update brand_sales set brand = '그레이온' where id in ('d4c95176-10a7-4715-a751-fac775e6c488','3fcc0247-f9f5-4e74-b895-6429cd68821e','c0fe909f-89e3-4a8c-aaf1-9a413719654b');
update brand_sales set brand = '월라쥬' where id in ('c24c72d9-7705-4cff-8537-03f92efbf01f','397f8adb-a7d1-4b56-b94a-fdcb06698313','d8f63615-c9ca-413e-8a55-05a6ee63f57d','67cccd30-cc2b-4d14-b418-d161cdb82cea','57ae68ca-9a16-4fa5-8993-62772f2671a9','b1058514-5dc6-4acc-9798-09938a5407a4','621bddbe-82e7-4d49-a32a-24f97e5bec23','496d6eec-9c14-443e-bbb3-10563ea1785b');
update brand_sales set brand = '더 향' where id in ('588a3e68-198d-4774-9595-8fd83caa32bc','c8a01c46-e244-4255-becd-d1e003632f18','a1b4b3a9-d29a-482f-8992-e841b123bcbc','aa3eb6c9-d93b-4bfd-ac75-daff1d44da97');
update brand_sales set brand = '이경제' where id in ('07c518c5-8241-437a-b656-f3f88911195f','ccc4f48b-5510-4b95-922c-562ef995bacb','28aea280-4239-4332-aef8-200d0767d325','7c4617f8-f18e-4d35-a4d8-5568eb7f00de','35c4bd99-b932-4803-868d-4490f6aa457f','e892a8da-0123-4f38-b944-de6ec615b63a','9dd51572-c06a-4a9b-9d4c-e84060c6601a');
update inventory set brand = '이경제' where id = '1d04ad01-6b3d-4960-8b3b-ea87a329b743';
update products set brand = '이경제' where id = 'd1a23fb7-32de-4a96-8845-8f250ad10949';
delete from brand_sales_types where brand in ('이경제 흑염소','웰라쥬','종근당건강','에스떼미알레','리투알','홀리데이즈','이선민알부민','딥트','공병','세라몰','라이필','김오곤','가방','GC녹십자','아르데코','뉴트리원','GC녹십자 겔','에이지투웨니스');
insert into brand_sales_types (brand, sales_type, updated_by) values ('이경제', '홈쇼핑 제품', '방성훈') on conflict (brand) do nothing;
*/
