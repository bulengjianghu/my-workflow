-- M-6：GitLab 不可达时立项照常，issue 记「待建」，由在途对账重试建 / 关联，成功后删行。
create table task_issue_pending (
  task_id uuid primary key references task(id) on delete cascade,
  plan jsonb not null,
  body text not null,
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
