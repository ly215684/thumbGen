#!/usr/bin/env node
// 发布脚本：同步版本号 → 生成 CHANGELOG → 提交并打 tag → 推送。
// 构建三平台安装包与创建 Release 由 .github/workflows/release.yml 在 tag 上完成。
// 用法：bun run release [patch|minor|major]（默认 patch）
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const pkgPath = join(root, "package.json");
const configPath = join(root, "mygo.config.ts");
const changelogPath = join(root, "CHANGELOG.md");

function fail(message) {
  console.error(`\n✗ ${message}`);
  process.exit(1);
}

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { cwd: root, encoding: "utf8", ...opts });
}

function tryRun(cmd, args) {
  try {
    return run(cmd, args, { stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function bump(version, kind) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!m) fail(`无法解析版本号：${version}`);
  let [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (kind === "major") {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (kind === "minor") {
    minor += 1;
    patch = 0;
  } else if (kind === "patch") {
    patch += 1;
  } else {
    fail(`未知的版本类型：${kind}（可用 patch / minor / major）`);
  }
  return `${major}.${minor}.${patch}`;
}

const GROUPS = [
  ["feat", "新功能"],
  ["fix", "修复"],
  ["perf", "性能"],
  ["refactor", "重构"],
  ["docs", "文档"],
  ["test", "测试"],
  ["chore", "杂项"],
];

/** 按提交前缀把 git log 汇总成发布说明。 */
function buildNotes(version, lastTag) {
  const range = lastTag ? `${lastTag}..HEAD` : "HEAD";
  const raw = tryRun("git", ["log", range, "--pretty=format:%h%x09%s"]);
  const entries = new Map(GROUPS.map(([key]) => [key, []]));
  const others = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    const [hash, ...rest] = line.split("\t");
    const subject = rest.join("\t").trim();
    const m = /^(\w+)(?:\([^)]*\))?!?:\s*(.*)$/.exec(subject);
    const key = m ? m[1].toLowerCase() : "";
    const text = m ? m[2] : subject;
    if (entries.has(key)) entries.get(key).push(`- ${text}（${hash}）`);
    else others.push(`- ${subject}（${hash}）`);
  }

  const today = new Date().toISOString().slice(0, 10);
  const lines = [`## v${version} · ${today}`, ""];
  for (const [key, title] of GROUPS) {
    const list = entries.get(key);
    if (!list || list.length === 0) continue;
    lines.push(`### ${title}`, ...list, "");
  }
  if (others.length > 0) lines.push("### 其他", ...others, "");
  if (lines.length === 2) lines.push("- 无代码变更记录", "");
  return `${lines.join("\n").trimEnd()}\n`;
}

/** 覆盖式写入当前版本段，重复执行不会叠加。 */
function writeChangelog(version, notes) {
  const old = existsSync(changelogPath) ? readFileSync(changelogPath, "utf8") : "";
  let base = old;
  const marker = `## v${version}`;
  const at = base.indexOf(marker);
  if (at >= 0) {
    const next = base.indexOf("\n## v", at + marker.length);
    base = base.slice(0, at) + (next >= 0 ? base.slice(next + 1) : "");
  }
  if (!base.trim()) base = "# 更新日志\n";
  const firstSection = base.indexOf("## v");
  const merged =
    firstSection >= 0
      ? `${base.slice(0, firstSection).trimEnd()}\n\n${notes}\n${base.slice(firstSection).trimStart()}`
      : `${base.trimEnd()}\n\n${notes}`;
  writeFileSync(changelogPath, merged);
}

// ---------- 1. 前置检查 ----------
if (!existsSync(join(root, ".git"))) fail("当前目录不是 git 仓库，请先 git init 并提交初始版本。");
if (tryRun("git", ["status", "--porcelain"])) fail("工作区有未提交的改动，请先提交后再发布。");

// ---------- 2. 版本号 ----------
const pkgText = readFileSync(pkgPath, "utf8");
const pkg = JSON.parse(pkgText);
const configText = readFileSync(configPath, "utf8");
const cfgVersion = /version:\s*"([^"]+)"/.exec(configText)?.[1];
if (!cfgVersion) fail("mygo.config.ts 中找不到 version 字段。");
if (cfgVersion !== pkg.version) {
  console.warn(`⚠ package.json（${pkg.version}）与 mygo.config.ts（${cfgVersion}）版本不一致，以 package.json 为准。`);
}
const next = bump(pkg.version, process.argv[2] ?? "patch");
console.log(`→ 版本 ${pkg.version} → ${next}`);

const nextPkg = `${JSON.stringify({ ...pkg, version: next }, null, 2)}\n`;
const nextConfig = configText.replace(/version:\s*"[^"]+"/, `version: "${next}"`);
writeFileSync(pkgPath, nextPkg);
writeFileSync(configPath, nextConfig);

// ---------- 3. CHANGELOG ----------
const lastTag = tryRun("git", ["describe", "--tags", "--abbrev=0"]);
const notes = buildNotes(next, lastTag);
writeChangelog(next, notes);
console.log(`→ 已更新 CHANGELOG.md（${lastTag || "首个版本"} 之后的提交）`);

// ---------- 4. 提交并打 tag ----------
run("git", ["add", "-A"], { stdio: "inherit" });
run("git", ["commit", "-m", `chore(release): v${next}`], { stdio: "inherit" });
// 必须打附注标签：git push --follow-tags 只会推送附注标签，轻量标签不会被带上
run("git", ["tag", "-a", `v${next}`, "-m", `v${next}`], { stdio: "inherit" });
console.log(`✓ 已提交并打 tag v${next}`);

// ---------- 5. 推送（构建与发布由 GitHub Actions 完成）----------
if (!tryRun("git", ["remote"])) {
  console.log("\n没有配置 git remote，跳过推送。添加后执行：git push --follow-tags");
} else {
  const remote = tryRun("git", ["remote"]).split("\n")[0].trim();
  try {
    run("git", ["push", remote, "HEAD"], { stdio: "inherit" });
    console.log(`✓ 已推送代码到 ${remote}`);
  } catch {
    console.warn(`⚠ 代码推送失败，请稍后手动执行：git push ${remote} HEAD`);
  }
  try {
    // 显式推送 tag，确保 GitHub Actions 的 push: tags 触发条件生效
    run("git", ["push", remote, `refs/tags/v${next}`], { stdio: "inherit" });
    console.log(`✓ 已推送 tag v${next}`);
  } catch {
    console.warn(`⚠ tag 推送失败，请手动执行：git push ${remote} refs/tags/v${next}`);
  }
}
console.log(
  `\nGitHub Actions 会在 tag 推上去后构建三平台安装包，并以 CHANGELOG 的 v${next} 段落作为发布说明创建 Release。`,
);