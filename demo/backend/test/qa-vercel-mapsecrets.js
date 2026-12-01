'use strict';

/**
 * QA 脚本（严过关）：mapSecrets env 双通道语义——每次场景在独立子进程中跑，
 * 从命令行参数接收场景名，进程内直接调用 readMapSecret 输出判定（不回显明文）。
 * 用法：node qa-vercel-mapsecrets.js <scene>
 *   scene: no-env        本地无 MAP_* env → 预期命中密文箱（返回真值对象）
 *          paired-env    成对 env（测试值）→ 预期 env 值优先
 *          half-env      只有 MAP_JS_API_KEY → 预期回落密文箱
 *          neither       无 env 且模拟无密文箱（SECRETS_DIR 指到空目录）→ 预期 null
 */
const path = require('node:path');

const scene = String(process.argv[2] || '');
const PROJECT_ROOT = path.resolve(__dirname, '..', '..', '..');

if (scene === 'paired-env') {
  process.env.MAP_JS_API_KEY = 'qa-test-key-001';
  process.env.MAP_SECURITY_JS_CODE = 'qa-test-code-001';
} else if (scene === 'half-env') {
  process.env.MAP_JS_API_KEY = 'qa-test-key-002';
  delete process.env.MAP_SECURITY_JS_CODE;
}

if (scene === 'neither') {
  // secretBox 的 SECRETS_DIR 是模块加载时从 __dirname 派生的固定路径，无 env 开关；
  // 采用 require 缓存技巧不可行（路径写死）。改为临时把 .secrets/map.enc.json 改名，
  // 由父脚本在调用前后负责备份/还原（见父侧 qa-vercel-trustproxy.js 注记）——本场景
  // 仅在父脚本确认已把密文文件移走后调用。
}

const mapSecrets = require(path.join(PROJECT_ROOT, 'demo', 'backend', 'utils', 'mapSecrets.js'));
const secret = mapSecrets.readMapSecret();

const out = {
  scene,
  hasSecret: Boolean(secret),
  jsApiKeyMatchesEnv: Boolean(secret && secret.jsApiKey === 'qa-test-key-001'),
  securityJsCodeMatchesEnv: Boolean(secret && secret.securityJsCode === 'qa-test-code-001'),
  fromBox: Boolean(secret && secret.jsApiKey !== 'qa-test-key-001' && secret.jsApiKey !== 'qa-test-key-002')
};
console.log(JSON.stringify(out));
