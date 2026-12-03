/**
 * 這筆行程算不算「本人」（行事曆主人，如 Peggy）的：主角有本人，或沒有主角。
 * 例外：沒有主角但有乘客姓名（公司財務人員預約用車，0042）→ 是別人的事，不算本人忙。
 */
export function isSelfEvent(
  e: { subjectNames: string[]; driver?: { passenger?: string | null } | null },
  selfName: string | null | undefined,
): boolean {
  if (e.subjectNames.length === 0) return !e.driver?.passenger?.trim();
  return !!selfName && e.subjectNames.includes(selfName);
}
