"use strict";

// 只解析 Skills 使用的顶层字符串元数据，不将 YAML 块标记作为描述展示。
function parseSkillText(input) {
  const text = input.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const frontmatter = text.match(/^---\s*\n([\s\S]*?)\n---\s*(?:\n|$)/);
  const meta = {};
  if (frontmatter) {
    const lines = frontmatter[1].split("\n");
    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].match(/^(name|description):\s*(.*)$/);
      if (!match) continue;
      let value = match[2].trim();
      if (/^[|>][+-]?\d?$/.test(value)) {
        const block = [];
        while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || !lines[i + 1].trim())) block.push(lines[++i].trim());
        value = block.join(" ").replace(/\s+/g, " ").trim();
      } else if (value.startsWith('"')) {
        try { value = JSON.parse(value); } catch { value = ""; }
      } else if (value.startsWith("'")) {
        value = value.endsWith("'") ? value.slice(1, -1).replace(/''/g, "'") : "";
      }
      if (/^[\[{]/.test(value)) value = "";
      meta[match[1]] = value;
    }
  }
  const title = text.match(/^#\s+(.+)$/m)?.[1] || "";
  return { name: meta.name || "", description: meta.description || title || "暂无可用描述，请检查 SKILL.md 元数据", fallbackTitle: title };
}

module.exports = { parseSkillText };
