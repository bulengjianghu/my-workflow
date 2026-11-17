-- 按项目选托管端（决策 LF-D1…）：gitlab（默认，原行为）/ local（issue、合入请求、备注、提交状态存本机库，合入在本机仓库做）。
-- 本期不做同步：每张本地表留远端编号与同步状态（unsynced / synced），以后连上内网再推到 GitLab。

-- 1. 项目的托管端；local_forbidden = 显式禁止改成本地托管（必须连内网走 GitLab 的项目）
alter table project add column forge text not null default 'gitlab' check (forge in ('gitlab', 'local'));
alter table project add column local_forbidden boolean not null default false;
alter table project add constraint project_forge_allowed check (not (forge = 'local' and local_forbidden));
-- 用户定（L-22）：gix 项目本地托管；media-platform 必须走 GitLab，不许回退到本地
update project set forge = 'local' where key = 'gix';
update project set local_forbidden = true where key = 'media-platform';

-- 2. 本地 issue（iid 从 10001 起，与 GitLab 编号段分开）
create table local_issue (
  project_id uuid not null references project(id),
  iid integer not null,
  title text not null,
  description text not null default '',
  state text not null default 'opened' check (state in ('opened', 'closed')),
  labels text[] not null default '{}',
  assignees text[] not null default '{}',
  milestone text,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  remote_iid integer,
  sync_state text not null default 'unsynced' check (sync_state in ('unsynced', 'synced')),
  synced_at timestamptz,
  primary key (project_id, iid)
);

-- 3. 本地合入请求 = 本机仓库里的一个分支（相对目标分支）
create table local_mr (
  project_id uuid not null references project(id),
  iid integer not null,
  title text not null,
  description text not null default '',
  state text not null default 'opened' check (state in ('opened', 'merged', 'closed')),
  source_branch text not null,
  target_branch text not null,
  -- 开着时 = 建时 / 最近一次核对时的源分支头提交（实时以分支为准）；合入后 = 合入的头提交
  head_sha text not null,
  merge_commit_sha text,
  merged_at timestamptz,
  merged_by text,
  -- 合入时目标分支上没有、源分支带进来的提交（溯源反查用）
  commits text[] not null default '{}',
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  remote_iid integer,
  sync_state text not null default 'unsynced' check (sync_state in ('unsynced', 'synced')),
  synced_at timestamptz,
  primary key (project_id, iid)
);
-- 同一分支同时只能有一个开着的合入请求（多智能体并发时防撞分支）
create unique index local_mr_open_branch on local_mr(project_id, source_branch) where state = 'opened';

-- 4. issue / 合入请求上的备注（GIX 任务页评论、合入门备注）
create table local_note (
  id bigserial primary key,
  project_id uuid not null references project(id),
  target text not null check (target in ('issue', 'mr')),
  target_iid integer not null,
  body text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  remote_id integer,
  sync_state text not null default 'unsynced' check (sync_state in ('unsynced', 'synced')),
  synced_at timestamptz
);
create index local_note_target on local_note(project_id, target, target_iid, id desc);

-- 5. 提交状态（合入门 gix/gate）
create table local_commit_status (
  project_id uuid not null references project(id),
  sha text not null,
  name text not null,
  state text not null check (state in ('pending', 'running', 'success', 'failed', 'canceled')),
  description text not null default '',
  target_url text,
  updated_at timestamptz not null default now(),
  sync_state text not null default 'unsynced' check (sync_state in ('unsynced', 'synced')),
  synced_at timestamptz,
  primary key (project_id, sha, name)
);
