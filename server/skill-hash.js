'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// 只比较同名条目。顶层允许共享目录链接，内部软链、特殊文件或超大目录不作相同判定。
function skillHash(root) {
  const digest = crypto.createHash('sha256');
  let bytes = 0,
    count = 0;
  function visit(relative) {
    const file = path.join(root, relative);
    const stat = fs.lstatSync(file);
    if (++count > 1500) throw Error('目录过大');
    if (stat.isDirectory()) {
      digest.update(JSON.stringify(['dir', relative]));
      for (const name of fs.readdirSync(file).sort()) {
        if (name !== '.git') visit(path.join(relative, name));
      }
    } else {
      bytes += stat.size;
      if (!stat.isFile() || bytes > 16 * 1024 * 1024) throw Error('无法完整比较');
      digest.update(JSON.stringify(['file', relative, stat.size]));
      digest.update(fs.readFileSync(file));
    }
  }
  try {
    root = fs.realpathSync(root);
    visit('');
    return digest.digest('hex');
  } catch {
    return null;
  }
}
function compareSkills(agents, dirs) {
  const groups = new Map();
  for (const [id, a] of Object.entries(agents))
    for (const skill of a.skills) {
      const key = skill.name.trim().toLowerCase();
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ skill, id });
    }
  for (const entries of groups.values()) {
    if (entries.length < 2) continue;
    const hashes = new Set(
      entries.map(({ id, skill }) => {
        const file = skill.id + (skill.dir ? '' : '.md') + (skill.disabled ? '.disabled' : '');
        return skillHash(path.join(dirs[skill.source === '共享' ? 'shared' : id], file));
      }),
    );
    const comparison = hashes.has(null) ? '待核对' : hashes.size === 1 ? '完全重复' : '冲突';
    for (const { skill } of entries) skill.comparison = comparison;
  }
}
module.exports = { compareSkills, skillHash };
