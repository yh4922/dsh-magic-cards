/*
 * @Description: 授权闸门（最小版）：敏感能力一律视为未授权。完整的指纹与授权记录在后续里程碑实现，这里先保证默认安全
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/authz.js
 */

/** 需要授权后才能执行的数据源类型 */
export const GATED_SOURCE_TYPES = Object.freeze(['command', 'file'])

/**
 * 创建授权闸门
 * @returns {{ isAllowed: (card: unknown, item: { kind: string, where: string, value: string } | null) => boolean }}
 */
export function createAuthz () {
  /**
   * 某项敏感内容是否已获用户授权。
   * 本里程碑没有授权界面，也没有授权记录，所以一律返回 false：宁可卡片显示「待授权」，也不能在用户不知情时执行命令或读取文件。
   * @param {unknown} card 所属卡片
   * @param {{ kind: string, where: string, value: string } | null} item sensitiveItems 给出的条目
   * @returns {boolean}
   */
  function isAllowed (card, item) {
    return false
  }

  return { isAllowed }
}
