"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const hash = (data) => crypto.createHash("sha256").update(data).digest("hex");

function createUndoStore(root, writeFileSafe) {
  const exists = async (file) => { try { await fs.lstat(file); return true; } catch (e) { if (e.code === "ENOENT") return false; throw e; } };
  async function save(meta, data) {
    const token = crypto.randomBytes(24).toString("hex");
    const dir = path.join(root, token);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    if (data !== undefined) await fs.writeFile(path.join(dir, "original"), data, { mode: 0o600 });
    await fs.writeFile(path.join(dir, "meta.json"), JSON.stringify(meta), { mode: 0o600 });
    return { token, dir };
  }
  return {
    async change(file, action) {
      const before = await fs.readFile(file);
      const result = await action();
      const after = await fs.readFile(file);
      const { token } = await save({ kind: "file", target: file, expected: hash(after) }, before);
      return { result, undoToken: token };
    },
    async remove(target) {
      const { token, dir } = await save({ kind: "entry", target });
      await fs.rename(target, path.join(dir, "entry"));
      return { deleted: target, undoToken: token };
    },
    async restore(token) {
      if (typeof token !== "string" || !/^[a-f0-9]{48}$/.test(token)) throw new Error("撤销标识无效");
      const dir = path.join(root, token);
      const meta = JSON.parse(await fs.readFile(path.join(dir, "meta.json"), "utf8"));
      if (meta.kind === "entry") {
        if (await exists(meta.target)) throw new Error("原位置已有同名条目，未覆盖；请先处理冲突再撤销");
        await fs.rename(path.join(dir, "entry"), meta.target);
      } else {
        if (hash(await fs.readFile(meta.target)) !== meta.expected) throw new Error("配置在删除后发生变化，不能直接撤销；请在配置文件页比较备份");
        await writeFileSafe(meta.target, await fs.readFile(path.join(dir, "original"), "utf8"));
      }
      await fs.rm(dir, { recursive: true, force: true });
      return { ok: true };
    },
  };
}
module.exports = { createUndoStore };
