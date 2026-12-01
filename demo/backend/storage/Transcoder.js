'use strict';

/**
 * 音视频转码门面（一期空实现骨架）。
 *
 * 统一封装提交任务 / 查询状态 / 取消任务三项契约；状态机 queued|running|done|failed，
 * 终态保留 ≥7 天可查。默认 provider=none，业务层不触达本门面。
 * 完整参数 / 返回 / 异常 / 幂等语义见 docs/18 §4.5.1「C.5 最小接口契约」。
 * 本文件不 require 任何 SDK，不产生 HTTP 调用，不引入任何新依赖。
 */
class Transcoder {
  /**
   * 创建空实现转码门面实例。
   * @param {string} [provider='none'] 转码提供方标识，一期仅 none（空实现）
   */
  constructor(provider = 'none') {
    /** @type {string} 当前门面标识，仅供诊断；一期恒为 none */
    this.provider = provider;
  }

  /**
   * 提交转码任务：一期空实现。
   * 口径：profile.segmentSeconds 必须为 6、closedGop 必须为 true（C-13/C-14）；
   * 同 idempotencyKey 同 key 必须返回原 taskId（幂等，不重复起任务）；
   * segmentSeconds≠6 必须参数校验失败。
   * @param {string} key 内容寻址键（源对象）
   * @param {{tiers: string[], segmentSeconds: 6, codec: string, closedGop: true}} profile 转码模板
   * @param {{idempotencyKey: string, callbackUrl: string}} opts 提交选项
   * @returns {Promise<{taskId: string, variantKeys: string[], status: 'queued'}>}
   *   接入实现后返回任务 ID、变体键与 queued 初始态；一期不返回
   * @throws {Error} 恒抛 NOT_IMPLEMENTED；接入实现时参数非法抛参数校验错误
   */
  async submit(key, profile, opts) {
    throw new Error(`NOT_IMPLEMENTED: Transcoder.submit 未接入转码服务（key=${String(key)}）`);
  }

  /**
   * 查询转码任务状态：一期空实现。
   * 口径：状态机为 queued|running|done|failed；终态记录保留 ≥7 天可查；
   * 未知 taskId 抛 TaskNotFound（不得返回伪造的 done 状态）。
   * @param {string} taskId 转码任务 ID
   * @returns {Promise<{taskId: string, state: 'queued'|'running'|'done'|'failed', progress: number, variantKeys?: string[], error?: string, finishedAt?: string}>}
   *   接入实现后返回任务状态与进度；一期不返回
   * @throws {Error} 恒抛 NOT_IMPLEMENTED；接入实现时未知 taskId 抛 TaskNotFound
   */
  async status(taskId) {
    throw new Error(`NOT_IMPLEMENTED: Transcoder.status 未接入转码服务（taskId=${String(taskId)}）`);
  }

  /**
   * 取消转码任务：一期空实现。
   * 口径：下架 / 授权撤销时调用；终态任务返回 {cancelled:false} 且不抛异常（语义幂等）。
   * @param {string} taskId 转码任务 ID
   * @returns {Promise<{cancelled: boolean}>} 接入实现后返回是否成功取消；一期不返回
   * @throws {Error} 恒抛 NOT_IMPLEMENTED
   */
  async cancel(taskId) {
    throw new Error(`NOT_IMPLEMENTED: Transcoder.cancel 未接入转码服务（taskId=${String(taskId)}）`);
  }
}

module.exports = Transcoder;
