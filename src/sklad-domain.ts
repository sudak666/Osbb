import type { PublicTableRow } from './database.types.ts';
import { isLowStock } from './sklad-purchasing.ts';
import { itemPriceValue } from './sklad-pricing.ts';

export type InventoryItem = Pick<PublicTableRow<'inventory_items'>,
    | 'id'
    | 'name'
    | 'category'
    | 'quantity'
    | 'unit'
    | 'min_quantity'
    | 'is_internal'
    | 'price_unit'
    | 'price_source'
>;

export interface InventoryFilterOptions {
    query?: string;
    category?: string;
    hideInternal?: boolean;
    onlyInternal?: boolean;
}

export type StockFilter = '' | 'all' | 'zero' | 'low' | 'ok' | 'running-low' | 'out-of-stock';
export type ValueStockFilter = 'all' | 'positive' | 'low' | 'zero' | 'normal';
export type InternalFilter = 'all' | 'balance' | 'internal';
export type PriceFilter = 'all' | 'priced' | 'unpriced';

export interface SkladItemFilterOptions extends InventoryFilterOptions {
    stock?: StockFilter;
    inStockOnly?: boolean;
}

export interface InventoryValueFilterOptions {
    category?: string;
    stock?: ValueStockFilter;
    internal?: InternalFilter;
    price?: PriceFilter;
}

export interface InventoryHeaderStats {
    availableItems: number;
    totalUnits: number;
    estimatedValue: number;
}

export interface InventoryStats {
    totalItems: number;
    externalItems: number;
    internalItems: number;
    lowStockItems: number;
    totalQuantity: number;
    estimatedValue: number;
    categories: string[];
}

export function normalizeSearchText(value: unknown): string {
    return String(value ?? '')
        .toLocaleLowerCase('uk-UA')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

export function valuesMatchSearch(values: unknown[], query: string): boolean {
    const normalizedQuery = normalizeSearchText(query);
    if (!normalizedQuery) return true;
    const searchableText = normalizeSearchText(values.filter(Boolean).join(' '));
    return normalizedQuery.split(' ').every((part) => searchableText.includes(part));
}

export function isInternalItem(item: Pick<InventoryItem, 'is_internal'>): boolean {
    return item.is_internal === true;
}

export function isLowStockItem(item: Pick<InventoryItem, 'quantity' | 'min_quantity' | 'is_internal'>): boolean {
    if (isInternalItem(item)) return false;
    if (item.min_quantity === null || item.min_quantity === undefined) return false;
    return item.quantity <= item.min_quantity;
}

export function estimatedItemValue(item: Pick<InventoryItem, 'quantity' | 'price_unit'>): number {
    const quantity = Number(item.quantity);
    const price = Number(item.price_unit ?? 0);
    if (!Number.isFinite(quantity) || !Number.isFinite(price) || quantity <= 0 || price <= 0) return 0;
    return Math.round(quantity * price * 100) / 100;
}

export function sortItemsByCategoryName<T extends Pick<InventoryItem, 'category' | 'name'>>(items: readonly T[]): T[] {
    return [...items].sort((a, b) => {
        const categoryCompare = normalizeSearchText(a.category || '').localeCompare(normalizeSearchText(b.category || ''), 'uk-UA');
        if (categoryCompare !== 0) return categoryCompare;
        return normalizeSearchText(a.name).localeCompare(normalizeSearchText(b.name), 'uk-UA');
    });
}

export function filterSkladItems<T extends InventoryItem>(
    items: readonly T[],
    options: SkladItemFilterOptions = {},
): T[] {
    return items.filter((item) => {
        const quantity = Number(item.quantity);
        if (options.category && item.category !== options.category) return false;
        if (options.stock === 'running-low' && !(quantity > 0 && isLowStock(item))) return false;
        if (options.stock === 'out-of-stock' && (quantity > 0 || isInternalItem(item))) return false;
        if (options.stock === 'zero' && quantity !== 0) return false;
        if (options.stock === 'low' && !(quantity > 0 && quantity <= 3)) return false;
        if (options.stock === 'ok' && quantity <= 3) return false;
        if (options.inStockOnly && quantity <= 0) return false;
        if (options.hideInternal && isInternalItem(item)) return false;
        if (!options.hideInternal && options.onlyInternal && !isInternalItem(item)) return false;
        return valuesMatchSearch([item.name, item.category, item.unit, item.price_source], options.query || '');
    });
}

export function filterInventoryByValue<T extends InventoryItem>(
    items: readonly T[],
    options: InventoryValueFilterOptions = {},
): T[] {
    return items.filter((item) => {
        const quantity = Number(item.quantity || 0);
        if (options.category && item.category !== options.category) return false;
        if (options.internal === 'balance' && isInternalItem(item)) return false;
        if (options.internal === 'internal' && !isInternalItem(item)) return false;
        if (options.stock === 'positive' && quantity <= 0) return false;
        if (options.stock === 'low' && quantity > 3) return false;
        if (options.stock === 'zero' && quantity !== 0) return false;
        if (options.stock === 'normal' && quantity <= 3) return false;
        if (options.price === 'priced' && itemPriceValue(item) === 0) return false;
        if (options.price === 'unpriced' && itemPriceValue(item) > 0) return false;
        return true;
    });
}

export function calculateInventoryHeaderStats(items: readonly InventoryItem[]): InventoryHeaderStats {
    return items.reduce<InventoryHeaderStats>((stats, item) => {
        const quantity = Math.max(0, Number(item.quantity) || 0);
        if (quantity > 0) stats.availableItems += 1;
        stats.totalUnits += quantity;
        stats.estimatedValue += quantity * itemPriceValue(item);
        return stats;
    }, { availableItems: 0, totalUnits: 0, estimatedValue: 0 });
}


export const ITEM_NAME_MAX_LENGTH = 160;
export const ITEM_UNIT_MAX_LENGTH = 24;
export const NUMERIC_UNIT_MESSAGE = 'Одиниця — це слово, напр. «шт» або «уп.», а не число';

/** Одиниця — це слово («шт», «уп.»), а не число: «5» в цьому полі — типова помилка введення. */
export function isNumericUnit(unit: unknown): boolean {
    return /^\d+([.,]\d+)?$/.test(String(unit ?? '').trim());
}

/**
 * Спільна перевірка назви, категорії й одиниці товару — однакова для «Додати товар»
 * і «Редагувати товар». Повертає текст помилки для користувача або null.
 */
export function validateItemFields(
    fields: { name: string; category: string; unit: string },
    categories: Readonly<Record<string, unknown>>,
): string | null {
    if (!fields.name) return 'Введіть назву товару';
    if (fields.name.length > ITEM_NAME_MAX_LENGTH) return `Назва задовга — максимум ${ITEM_NAME_MAX_LENGTH} символів`;
    if (!Object.prototype.hasOwnProperty.call(categories, fields.category)) return 'Оберіть категорію зі списку';
    if (fields.unit.length > ITEM_UNIT_MAX_LENGTH) return `Одиниця задовга — максимум ${ITEM_UNIT_MAX_LENGTH} символи`;
    if (isNumericUnit(fields.unit)) return NUMERIC_UNIT_MESSAGE;
    return null;
}
