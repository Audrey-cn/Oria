export const objectCompanions = [
  { id: 'paper-boat', zh: '纸船', en: 'Paper Boat' },
  { id: 'paper-plane', zh: '纸飞机', en: 'Paper Plane' },
  { id: 'paper-book', zh: '小书', en: 'Little Book' },
  { id: 'sky-cloud', zh: '小云', en: 'Cloud' },
  { id: 'sky-moon', zh: '月牙', en: 'Crescent Moon' },
  { id: 'sky-star', zh: '小星', en: 'Star' },
  { id: 'desk-cup', zh: '小杯', en: 'Cup' },
  { id: 'desk-bell', zh: '小铃', en: 'Bell' },
  { id: 'desk-letter', zh: '信封', en: 'Envelope' },
] as const;

export type ObjectCompanionId = (typeof objectCompanions)[number]['id'];

export function isObjectCompanionId(value: unknown): value is ObjectCompanionId {
  return objectCompanions.some(({ id }) => id === value);
}
