'use strict';

/**
 * Vercel Node Function 入口（唯一函数，网关模式）。
 *
 * 职责：把 Vercel 的 Node 原生 (req, res) 桥接进 Fastify 5 实例——
 *   1) 模块级执行 setupServerless()（冷启动一次；温实例复用模块缓存）；
 *   2) handler 内 await ensureBoot()（幂等，已 ready 立即返回）；
 *   3) app.server.emit('request', req, res)（Fastify 官方 Serverless 模式，
 *      等价于把请求交给已监听的 http.Server 处理）；
 *   4) 复用 server.js 的全部装配（CORS、trace、错误包装、路由），
 *      但绝不 listen、绝不启动 flush 定时器（serverless 无意义且有害）。
 *
 * 显式不做的事：
 *   - 不 require('dotenv')（Vercel env 由平台注入）；
 *   - 不调用 server.start()（那会 app.listen 抢端口并 process.exit(1)）；
 *   - 不注册进程退出钩子（serverless 无优雅退出语义）。
 *
 * @module api/index
 */

/** 项目根的 serverless 部署链路（详见 docs/23-Vercel部署架构设计.md §2.1）。 */
const { app, setupServerless } = require('../demo/backend/server');

/** 模块级装配承诺（冷启动一次；失败置空允许下次请求重试）。 */
let bootPromise = null;

/**
 * 惰性装配：setupServerless() 完成 store 初始化（pg 模式为 Promise，json 模式同步）与
 * 路由注册，随后必须 await app.ready()——Fastify 路由经 avvio boot 才真正挂进 router，
 * 未 ready 就 emit 会在 preParsing 钩子链上崩溃（functions 为 undefined）。
 * json 模式下 setupServerless 返回 Fastify 实例（自身是 thenable），统一用
 * Promise.resolve() 归一化，保证任何驱动模式下并发调用共享同一承诺、失败可重试。
 *
 * @returns {Promise<void>} 装配完成；并发调用共享同一承诺
 */
function ensureBoot() {
  if (!bootPromise) {
    bootPromise = Promise.resolve(setupServerless())
      .then(() => app.ready())
      .catch((err) => {
        bootPromise = null; // 冷启动失败可重试（Neon 唤醒抖动等瞬时错误）
        throw err;
      });
  }
  return bootPromise;
}

/**
 * Vercel Function handler：装配完成后把原生 (req, res) 交给 Fastify。
 *
 * @param {import('http').IncomingMessage} req Vercel 注入的原始请求（url 保留 rewrite 前的原始路径）
 * @param {import('http').ServerResponse} res Vercel 注入的原始响应
 * @returns {Promise<void>} 响应由 Fastify 写入 res
 */
module.exports = async function handler(req, res) {
  await ensureBoot();
  app.server.emit('request', req, res);
};
