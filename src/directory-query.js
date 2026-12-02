export const pageSize = 25;

export function pageNumber(query) {
  if (query.page === undefined) return 1;
  if (typeof query.page !== 'string' || !/^[1-9]\d{0,6}$/.test(query.page)) return null;
  return Number(query.page);
}

export function searchTerm(value = '') {
  return typeof value === 'string' && value.length <= 320 && !value.includes('\0') ? value.trim() : null;
}
