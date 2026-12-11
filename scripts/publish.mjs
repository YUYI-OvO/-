#!/usr/bin/env node
/**
 * 一键发布：把安装包传到 Gitee 发行版，并把 latest.json 的版本号改成 package.json 的版本。
 *
 * 用法：
 *   npm run release                     # 上传附件 + 更新公告版本号
 *   npm run release -- "这次改了什么"     # 同时更新公告里的更新说明
 *   npm run release -- --force "说明"     # 强制重新上传附件（同名覆盖）
 *
 * 前置：项目根目录 .env.local 里写 GITEE_TOKEN=你的私人令牌（勾 projects 权限）。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OWNER = 'yuyiaigc';
const REPO = 'fei-yi-collector';
const BRANCH = 'master';

const args = process.argv.slice(2);
const force = args.includes('--force');
const notes = args.filter((a) => !a.startsWith('--')).join(' ').trim();

const log = (...a) => console.log(...a);
const die = (msg) => {
  console.error('✖ ' + msg);
  process.exit(1);
};

async function readToken() {
  try {
    const txt = await fs.readFile(path.join(ROOT, '.env.local'), 'utf8');
    for (const line of txt.split(/\r?\n/)) {
      const m = line.match(/^\s*GITEE_TOKEN\s*=\s*(\S+)\s*$/);
      if (m) return m[1];
    }
  } catch {
    /* 没有本地文件就走环境变量 */
  }
  return process.env.GITEE_TOKEN || '';
}

const token = await readToken();
if (!token) die('缺少 GITEE_TOKEN：请在项目根目录 .env.local 里写 GITEE_TOKEN=你的令牌');

const auth = `access_token=${encodeURIComponent(token)}`;

async function call(method, p, body) {
  const url = `https://gitee.com/api/v5${p}${p.includes('?') ? '&' : '?'}${auth}`;
  const init = { method, headers: {} };
  if (body instanceof FormData) {
    init.body = body;
  } else if (body) {
    init.headers['Content-Type'] = 'application/json;charset=UTF-8';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${text.slice(0, 300)}`);
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

try {
  // 1. 版本与安装包
  const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
  const version = pkg.version;
  const tag = `v${version}`;
  log(`→ 目标版本 ${version}`);

  const name = `YuYi-${version}-Setup.exe`;
  const installer = path.join(ROOT, 'release', name);
  const stat = await fs.stat(installer).catch(() => null);
  if (!stat) die(`找不到安装包：release/${name}\n  先跑 npm run build:win-installer`);
  log(`→ 安装包 ${name}（${(stat.size / 1048576).toFixed(1)} MB）`);

  // 自动更新用的元数据，由 electron-builder 生成
  const ymlPath = path.join(ROOT, 'release', 'latest.yml');
  const ymlStat = await fs.stat(ymlPath).catch(() => null);
  if (!ymlStat) die('找不到 release/latest.yml，自动更新会失效；检查 electron-builder.yml 的 publish 配置');

  // 2. 发行版
  let release = null;
  try {
    release = await call('GET', `/repos/${OWNER}/${REPO}/releases/tags/${tag}`);
  } catch {
    release = null;
  }
  if (!release) {
    log(`→ 发行版 ${tag} 不存在，创建中…`);
    release = await call('POST', `/repos/${OWNER}/${REPO}/releases`, {
      tag_name: tag,
      name: `羽弈 ${version}`,
      body: `本次更新：${notes || '细节优化与问题修复'}`,
      target_commitish: BRANCH,
      prerelease: false,
    });
    log(`  已创建（id=${release.id}）`);
  } else {
    log(`→ 发行版 ${tag} 已存在（id=${release.id}）`);
  }

  // 3. 附件：安装包 + latest.yml（自动更新元数据）
  // 注意：release 对象里的 assets 只有名字，id / size 要走 attach_files 接口拿
  const attach =
    (await call('GET', `/repos/${OWNER}/${REPO}/releases/${release.id}/attach_files`)) || [];

  const uploads = [
    { file: installer, name, always: force },
    { file: ymlPath, name: 'latest.yml', always: true },
  ];

  for (const up of uploads) {
    const size = (await fs.stat(up.file)).size;
    const same = attach.find((a) => a.name === up.name);
    if (same && !up.always && same.size === size) {
      log(`→ ${up.name} 已是最新，跳过`);
      continue;
    }
    if (same) {
      await call('DELETE', `/repos/${OWNER}/${REPO}/releases/${release.id}/attach_files/${same.id}`);
      log(`→ 删除旧附件 ${up.name}`);
    }
    log(`→ 上传 ${up.name}…`);
    const fd = new FormData();
    fd.append('file', new Blob([await fs.readFile(up.file)]), up.name);
    await call('POST', `/repos/${OWNER}/${REPO}/releases/${release.id}/attach_files`, fd);
    log('  完成');
  }

  // 4. 公告板
  const filePath = 'latest.json';
  const cur = await call('GET', `/repos/${OWNER}/${REPO}/contents/${filePath}?ref=${BRANCH}`);
  const curText = Buffer.from(cur.content || '', 'base64').toString('utf8');
  let doc = {};
  try {
    doc = JSON.parse(curText);
  } catch {
    doc = {};
  }
  doc.version = version;
  if (notes) doc.notes = notes;
  if (!doc.url) doc.url = `https://gitee.com/${OWNER}/${REPO}/releases`;
  // 自动更新地址：该版本 latest.yml 所在的发行版下载目录
  doc.feed = `https://gitee.com/${OWNER}/${REPO}/releases/download/${tag}`;
  const nextText = JSON.stringify(doc, null, 2) + '\n';

  if (nextText.trim() !== curText.trim()) {
    await call('PUT', `/repos/${OWNER}/${REPO}/contents/${filePath}`, {
      content: Buffer.from(nextText, 'utf8').toString('base64'),
      message: `发布 ${version}`,
      sha: cur.sha,
      branch: BRANCH,
    });
    log('→ latest.json 已更新');
  } else {
    log('→ latest.json 已是目标版本，跳过');
  }

  // 5. 回读验证
  const raw = await fetch(`https://gitee.com/${OWNER}/${REPO}/raw/${BRANCH}/${filePath}?t=${Date.now()}`);
  log('\n线上 latest.json：');
  log((await raw.text()).trim());
  log('\n✔ 发布完成');
} catch (e) {
  die(e instanceof Error ? e.message : String(e));
}
