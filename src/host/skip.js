/*
 * @Description: 「跳过」与「不可用」的统一表达：数据源用带标记的错误告诉调度器这一次没有执行，不算失败、不退避、不触发规则
 * @Author: Yohann
 * @Date: 2026-12-24 20:20:00
 * @FilePath: /src/host/skip.js
 */

/**
 * 这一次被跳过（浏览器没开、额度用完、排队已满等）。调度器保留上次成功的数据，下个周期照常再试
 * @param {string} message 给用户看的原因
 * @returns {Error & { skipped: true }}
 */
export function skipError (message) {
  const err = new Error(message)
  err.skipped = true
  return err
}

/**
 * 当前环境做不了这件事（没装浏览器、宿主没有模型或所需服务）。同样不算失败，另带 unavailable 标记，页面据此给出不同的提示
 * @param {string} message 给用户看的原因
 * @returns {Error & { skipped: true, unavailable: true }}
 */
export function unavailableError (message) {
  const err = skipError(message)
  err.unavailable = true
  return err
}

/**
 * 是否是「跳过 / 不可用」类的错误
 * @param {unknown} err
 * @returns {boolean}
 */
export function isSkip (err) {
  return Boolean(err) && err.skipped === true
}
