"use strict";
/* ════════════ 数据（真实界面） ════════════
   原型 03-data.js 的示例数据换成空壳：S 的形状与原型一致，由 11-live.js 从服务端（/api/tools/*）读来填充（10-map.js 做换算）。
   这里只留各页共用的常量与构造函数。 */
const NOW_TXT="";
const CATS=["单测","本机冒烟","iPhone 真机","Android 真机","人工看","回归场景"];
/* 检查项行：[id, 来源 rule|self, 状态, 证据级别, 证据出处, 选项] */
function C(id,src,st,tier,from,o={}){return Object.assign({id,src,st,tier,from},o)}
/* 时间线节点：[时间, 类别 stage|ask|ans|review|gate|merge|you|copy, 标题, 说明, 选项] */
function N(t,k,title,note,o={}){return Object.assign({t,k,title,note:note||""},o)}
function seedTasks(){return []}
function seedAsks(){return {}}
function seedPolicy(){return {}}
function seedLeads(){return []}
function seedRules(){return []}
function seedReleases(){return {}}
const LEAD_SRC=["对话","会议","文档","GitLab issue","GitHub issue","客户反馈","合入请求审核","执行中发现"];
const SCENARIOS=[];   /* 回归场景（11-live.js 填） */
const TERMS=[];       /* 技术名词表改由 glossary_get 读（11-live.js），这里只留空壳 */
const STATS={cards:[],release:[],model:[],change:[],attr:[]};
const GITLAB_ISSUES={};
