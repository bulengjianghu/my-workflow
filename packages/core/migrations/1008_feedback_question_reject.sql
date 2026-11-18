-- 放行门追问 / 打回（开始门与放行门改造 S7；S8 校准读打回分类）。
-- feedback_question：人在审阅页对某条主张追问（锚 anchor 可空），编号 Q-n 每个项目一套（不占 counter：counter.seq 枚举与 domain/enums.ts 对齐，这里用自己的 no 列 + 项目内唯一）。
-- feedback_reply：智能体的回答，只追加；视图取最新一条。
-- feedback_reject：人打回，理由分类 direction 方向不对 / unclear 看不懂 / evidence 证据不足 / other 其他；
--   在 MR 上另写一条备注（不动 GIX 门备注），写的结果记在 note_* 列；GitLab 写失败不影响这条记录。
--   同一事务里记一条人的审核意见（finding_id）：未下结论的意见挡合入门，智能体下结论（修了 / 不改并说明）后按现有规则放行。

create table feedback_question (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  task_id uuid not null references task(id),
  no integer not null check (no >= 1),
  code text not null,
  text text not null,
  anchor jsonb,
  created_by text not null,
  created_at timestamptz not null default now(),
  unique (project_id, no),
  unique (project_id, code)
);
create index feedback_question_task on feedback_question(task_id, no);

create table feedback_reply (
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references feedback_question(id),
  text text not null,
  refs text[] not null default '{}',
  created_by text not null,
  created_at timestamptz not null default now()
);
create index feedback_reply_question on feedback_reply(question_id, created_at);

create table feedback_reject (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references project(id),
  task_id uuid not null references task(id),
  mr_iid integer,
  reason text not null check (reason in ('direction', 'unclear', 'evidence', 'other')),
  text text not null,
  created_by text not null,
  created_at timestamptz not null default now(),
  finding_id uuid references review_finding(id),
  note_id text,
  note_error text,
  note_at timestamptz
);
create index feedback_reject_task on feedback_reject(task_id, created_at);
