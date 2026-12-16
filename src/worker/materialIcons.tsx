// Pictures for the items a workshop keeps in stock. Lucide has no salt, jar or pouch, so those three are drawn here
// in the same 24-pixel, 2-pixel-stroke style.
import { Box, Package2, Sprout, Tag, Wheat, createLucideIcon, type LucideIcon } from 'lucide-react';
import type { MaterialItem } from '../lib/materials';

const SaltShaker = createLucideIcon('SaltShaker', [
  ['path', { d: 'M8 10a4 4 0 0 1 8 0', key: 'cap' }],
  ['path', { d: 'M7 10h10l-1.2 10.2a2 2 0 0 1-2 1.8h-3.6a2 2 0 0 1-2-1.8z', key: 'body' }],
  ['path', { d: 'M11 6.5h.01M13 6.5h.01M12 4.5h.01', key: 'holes' }],
]);
const EmptyJar = createLucideIcon('EmptyJar', [
  ['rect', { x: '8', y: '2', width: '8', height: '4', rx: '1', key: 'lid' }],
  ['path', { d: 'M7 6h10a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z', key: 'body' }],
]);
const Pouch = createLucideIcon('Pouch', [
  ['path', { d: 'M7 3h10l1 4v12a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V7z', key: 'body' }],
  ['path', { d: 'M6 7h12', key: 'seal' }],
]);

const byKey: Record<string, LucideIcon> = { bulgur: Wheat, salt: SaltShaker, jars: EmptyJar, bags: Pouch, labels: Tag };
const byKind: Record<MaterialItem['kind'], LucideIcon> = { ingredient: Sprout, container: Box, supply: Package2 };

export const materialIcon = (item: MaterialItem): LucideIcon => byKey[item.key] ?? byKind[item.kind];
