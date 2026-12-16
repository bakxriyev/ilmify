/** The student's own monthly price in a group when one is set (group_students.custom_price), else the group's. */
export function ownPrice(groupPrice: number, relation?: { custom_price?: any } | null): number {
  const c = relation?.custom_price;
  return c !== null && c !== undefined && c !== '' && Number.isFinite(Number(c)) ? Number(c) : groupPrice;
}
