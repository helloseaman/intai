'use strict';

/**
 * 一次性导出工具：本机 PG km_demo schema 全量导出为可导入 Neon 的 SQL 文件。
 *
 * 背景：本机未安装 pg_dump.exe，用 node-postgres 查询系统目录自行导出：
 *   1) 表结构（CREATE TABLE + 全部列/表中文 COMMENT——铁律①：迁移后零缺失）
 *   2) 索引（CREATE INDEX）
 *   3) 数据（INSERT，按行导出；空表跳过）
 *   4) 视图 v_schema_comment_audit（COMMENT 自检视图，随库迁移）
 * 导出文件直接可在 Neon psql/控制台 SQL Editor 执行（幂等性：CREATE IF NOT EXISTS + ON CONFLICT DO NOTHING 由导入侧选择）。
 *
 * 用法：node tools/export-km-demo.js [输出文件路径]
 * 输出默认：demo/backend/db/km_demo_export.sql（git 忽略，含数据与真实互动记录，勿外传）。
 * 连接串来源：环境变量 PG_URL 或本地密文箱（与 store-pg.js 同源）。
 */

const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const config = require('../config');
const secretBox = require('../utils/secretBox');

/** 表清单（按依赖安全顺序：先无外键依赖的基础表，再引用表）。 */
const TABLES = [
  'admin', 'app_config', 'users', 'topics',
  'materials', 'map_points', 'map_routes',
  'audit_logs', 'events', 'favorites', 'likes', 'ratings', 'comments',
  'building_poi', 'collect_item'
];

/** 表间依赖（comment 依赖 users/materials 等，按此排序已安全）。 */

/**
 * SQL 字面量转义（单引号翻倍、反斜杠保持原样——PG 标准转义只有 E'' 前缀才处理反斜杠）。
 * @param {string} v 原始字符串
 * @returns {string} 安全 SQL 字面量
 */
function sqlStr(v) {
  return "'" + String(v).replace(/'/g, "''") + "'";
}

/**
 * 把任意 JS 值转为 SQL 字面量（null/number/boolean/字符串/数组/对象）。
 * 数组（text[] 等）：ARRAY[...]::text[] 形式或 '{}' 兜底；
 * 对象（jsonb）：JSON 字符串字面量（纯数字/布尔也由 JSON 编码保留语义，如 2、true）。
 * @param {*} v 行字段值
 * @returns {string} SQL 字面量
 */
function sqlVal(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (v instanceof Date) return sqlStr(v.toISOString());
  if (Array.isArray(v)) {
    if (v.length === 0) return "'{}'";
    return 'ARRAY[' + v.map((x) => sqlVal(x)).join(', ') + ']';
  }
  if (typeof v === 'object') return sqlStr(JSON.stringify(v));
  return sqlStr(String(v));
}

/** 导出主流程：结构 + 索引 + COMMENT + 视图 + 数据，事务化写入单文件。 */
async function main() {
  const out = process.argv[2] || path.join(__dirname, '..', 'db', 'km_demo_export.sql');
  const connectionString = process.env.PG_URL || secretBox.load('pg');
  if (!connectionString) throw new Error('缺少 PG_URL 或密文箱 pg.enc.json');
  const client = new Client({ connectionString, connectionTimeoutMillis: 10000, statement_timeout: 60000 });
  await client.connect();

  const lines = [];
  lines.push('-- km_demo schema 全量导出（结构 + 中文 COMMENT + 数据 + 自检视图）');
  lines.push('-- 导出时间: ' + new Date().toISOString());
  lines.push('-- 源: 本机 PG km_demo schema；目标: Neon 云 PG（直接执行本文件即可）');
  lines.push('BEGIN;');
  lines.push("CREATE SCHEMA IF NOT EXISTS km_demo;");

  // ── 序列（列 DEFAULT nextval 依赖；从源库读真实当前值，避免目标库从 1 重发主键）──
  const seqs = await client.query(
    `SELECT sequencename, last_value, increment_by, min_value, max_value, cache_size, cycle
     FROM pg_sequences WHERE schemaname='km_demo' ORDER BY sequencename`);
  for (const s of seqs.rows) {
    // setval 用 last_value（含真实推进值），target 已存在则 IF NOT EXISTS 不重建、仅对齐进度
    lines.push('CREATE SEQUENCE IF NOT EXISTS km_demo.' + s.sequencename +
      ' INCREMENT BY ' + s.increment_by +
      ' MINVALUE ' + s.min_value +
      ' MAXVALUE ' + s.max_value +
      ' CACHE ' + s.cache_size +
      (s.cycle ? ' CYCLE' : ' NO CYCLE') + ';');
    // 未使用过的序列 last_value 为 null，setval(null) 非法——回退到 min_value
    const startVal = s.last_value == null ? s.min_value : s.last_value;
    lines.push("SELECT setval('km_demo." + s.sequencename + "', " + startVal + ", " + (s.last_value == null ? 'false' : 'true') + ");");
  }

  // ── 表结构 + 列注释 ──
  for (const t of TABLES) {
    // 列清单与类型（udt_name 补 information_schema 的 ARRAY 具化缺口：text[]/jsonb 等）
    const cols = await client.query(
      `SELECT c.column_name,
              CASE WHEN c.data_type = 'ARRAY'
                   THEN format_type(a.atttypid, a.atttypmod)
                   WHEN c.data_type = 'character varying' AND c.character_maximum_length IS NOT NULL
                   THEN 'varchar(' || c.character_maximum_length || ')'
                   WHEN c.data_type = 'timestamp without time zone' THEN 'timestamp'
                   WHEN c.data_type = 'timestamp with time zone' THEN 'timestamptz'
                   WHEN c.data_type = 'USER-DEFINED' THEN t.typname
                   ELSE c.data_type END AS type_name,
              c.column_default, c.is_nullable
       FROM information_schema.columns c
       JOIN pg_class p ON p.relname = c.table_name AND p.relnamespace = 'km_demo'::regnamespace
       JOIN pg_attribute a ON a.attrelid = p.oid AND a.attname = c.column_name AND a.attnum > 0
       LEFT JOIN pg_type t ON t.oid = a.atttypid
       WHERE c.table_schema='km_demo' AND c.table_name=$1
       ORDER BY c.ordinal_position`, [t]);
    const colDefs = [];
    for (const c of cols.rows) {
      let def = '  ' + '"' + c.column_name + '" ' + String(c.type_name).toUpperCase();
      if (c.column_default) {
        // nextval('xxx_seq'::regclass) 在源库靠 search_path 解析为 km_demo.xxx_seq；
        // 目标库（Neon）search_path 不含 km_demo，必须显式补 schema 前缀，否则建表失败。
        const normalized = String(c.column_default).replace(
          /nextval\('([a-z_][a-z0-9_]*)'::regclass\)/gi,
          "nextval('km_demo.$1'::regclass)");
        def += ' DEFAULT ' + normalized;
      }
      if (c.is_nullable === 'NO') def += ' NOT NULL';
      colDefs.push(def);
    }
    lines.push('CREATE TABLE IF NOT EXISTS km_demo.' + t + ' (');
    lines.push(colDefs.join(',\n'));
    lines.push(');');

    // 表注释
    const tc = await client.query(
      `SELECT obj_description(('km_demo.' || $1)::regclass, 'pg_class') AS cmt`, [t]);
    if (tc.rows[0] && tc.rows[0].cmt) {
      lines.push('COMMENT ON TABLE km_demo.' + t + ' IS ' + sqlStr(tc.rows[0].cmt) + ';');
    }
    // 列注释（铁律①：每一列必须有中文说明）
    const cc = await client.query(
      `SELECT column_name, col_description(('km_demo.' || $1)::regclass, ordinal_position) AS cmt
       FROM information_schema.columns
       WHERE table_schema='km_demo' AND table_name=$1
       ORDER BY ordinal_position`, [t]);
    for (const r of cc.rows) {
      if (r.cmt) {
        lines.push('COMMENT ON COLUMN km_demo.' + t + '.' + r.column_name + ' IS ' + sqlStr(r.cmt) + ';');
      }
    }
  }

  // ── 索引 ──
  const idx = await client.query(
    `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='km_demo' ORDER BY indexname`);
  const indexNames = new Set(idx.rows.map(r => r.indexname));
  for (const r of idx.rows) {
    // 主键约束自带索引跳过（CREATE TABLE 只带了 DEFAULT/NOT NULL，无 PK —— 但稳妥起见保留全部 CREATE INDEX）
    lines.push(r.indexdef.replace('CREATE INDEX', 'CREATE INDEX IF NOT EXISTS') + ';');
  }

  // ── 视图（v_schema_comment_audit 自检）──
  const vv = await client.query(
    `SELECT definition FROM pg_views WHERE schemaname='km_demo' AND viewname='v_schema_comment_audit'`);
  if (vv.rows[0]) {
    lines.push('CREATE OR REPLACE VIEW km_demo.v_schema_comment_audit AS ' + vv.rows[0].definition.replace(/;\s*$/, '') + ';');
  }

  // ── 数据 ──
  let totalRows = 0;
  const counts = {};
  for (const t of TABLES) {
    const n = await client.query('SELECT COUNT(*)::int AS n FROM km_demo.' + t);
    counts[t] = n.rows[0].n;
    if (n.rows[0].n === 0) continue;
    // 记录列类型（jsonb 列的 number/boolean 值必须走 JSON 字符串字面量，裸数字无法隐式转 jsonb）
    const colTypes = {};
    const ct = await client.query(
      `SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS typ
       FROM pg_class p
       JOIN pg_attribute a ON a.attrelid = p.oid AND a.attnum > 0
       WHERE p.relname = $1 AND p.relnamespace = 'km_demo'::regnamespace`, [t]);
    for (const r of ct.rows) colTypes[r.attname] = String(r.typ);

    const data = await client.query('SELECT * FROM km_demo.' + t);
    const colNames = data.fields.map(f => '"' + f.name + '"');
    for (const row of data.rows) {
      const vals = data.fields.map(f => {
        const typ = colTypes[f.name] || '';
        if (typ === 'jsonb' || typ === 'json') {
          if (row[f.name] === null || row[f.name] === undefined) return 'NULL';
          return sqlStr(JSON.stringify(row[f.name]));
        }
        return sqlVal(row[f.name]);
      });
      lines.push('INSERT INTO km_demo.' + t + ' (' + colNames.join(', ') + ') VALUES (' + vals.join(', ') + ') ON CONFLICT DO NOTHING;');
      totalRows++;
    }
  }

  lines.push('COMMIT;');
  lines.push('-- 导出完毕：' + totalRows + ' 行数据，' + TABLES.length + ' 张表');

  fs.writeFileSync(out, lines.join('\n'), 'utf8');
  await client.end();

  console.log('导出完成: ' + out);
  console.log('表行数对账: ' + JSON.stringify(counts));
  console.log('总行数: ' + totalRows);
}

main().catch((e) => { console.error('[export] 失败:', e.message); process.exit(1); });
