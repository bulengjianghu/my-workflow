/** 难撤回的东西按路径判（放行门「动了哪里」、开始门代价、gix#10016 审法建议共用；单独一个文件，免得循环引用） */
export const HARD_RULES: Array<[RegExp, string]> = [
  [/(^|\/)migrations?\/|\.sql$/, "数据库表"],
  [/(^|\/)(routes|api|openapi|proto)\/|\.proto$|openapi\.(ya?ml|json)$|(^|\/)docs\/接口-/, "对外接口"],
  [/(^|\/)skills\/|(^|\/)SKILL\.md$/, "技能"],
];
export const hardOf = (p: string) => HARD_RULES.filter(([re]) => re.test(p)).map(([, l]) => l);
