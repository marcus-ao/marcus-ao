import yaml from 'js-yaml';

export type ParsedFrontmatter = {
  data: Record<string, unknown>;
  content: string;
};

const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m;

export function parseFrontmatter(raw: string, file = 'Markdown'): ParsedFrontmatter {
  const match = header.exec(raw);
  if (!match || match.index !== 0) throw new Error(file + ' [frontmatter] 缺少起止分隔符');
  let data: unknown;
  try {
    // 避免 YAML 在日历校验前将不存在的日期自动转换为下个月。
    data = yaml.load(match[1] ?? '', { schema: yaml.JSON_SCHEMA });
  } catch (error) {
    const line = error instanceof yaml.YAMLException && error.mark ? ' 第 ' + (error.mark.line + 2) + ' 行' : '';
    throw new Error(file + ' [frontmatter]' + line + ' YAML 无效');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(file + ' [frontmatter] 必须是字段映射');
  }
  return { data: data as Record<string, unknown>, content: raw.slice(match[0].length) };
}
