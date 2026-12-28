-- 직원 연도별 연봉·인센티브 (2026-12-28)
-- · 인사관리에서 직원별로 '연도 / 연봉 / 그 해 지급한 인센티브 / 메모'를 기록한다.
--   인상률은 바로 앞 연도 연봉 대비로 화면에서 계산(저장하지 않음).
-- · 영업이익 탭의 4대보험 자동 계산은 '조회하는 달의 연도' 연봉을 쓴다
--   (그 해 기록이 없으면 그 이전 가장 최근 연도 → 그것도 없으면 employees.salary).
--   → 내년 연봉을 입력해도 올해 영업이익 숫자는 변하지 않는다.
-- · 인센티브는 기록용 — 영업이익에 자동 반영하지 않는다(지급은 지출결의서로 처리).
-- 재실행 안전.

create table if not exists public.employee_salary_history (
  id          uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  year        int  not null,
  salary      bigint,            -- 그 해 연봉(원)
  incentive   bigint,            -- 그 해 지급한 인센티브 합계(원)
  memo        text,
  updated_by  text,
  updated_at  timestamptz not null default now(),
  unique (employee_id, year)
);

alter table public.employee_salary_history enable row level security;
drop policy if exists "temp_anon_all_employee_salary_history" on public.employee_salary_history;
create policy "temp_anon_all_employee_salary_history" on public.employee_salary_history
  for all to anon using (true) with check (true);

-- 지금 입력돼 있는 연봉을 2026년 연봉으로 옮겨 둔다(이미 2026년 기록이 있으면 건드리지 않음).
insert into public.employee_salary_history (employee_id, year, salary, updated_by)
select id, 2026, salary, '초기 이관' from public.employees where salary is not null
on conflict (employee_id, year) do nothing;

notify pgrst, 'reload schema';
