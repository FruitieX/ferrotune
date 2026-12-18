import type { SmartPlaylistConditionApi } from "@/lib/api/generated/SmartPlaylistConditionApi";
import type { FilterCondition } from "@/components/common/advanced-filter-builder";

export function editorConditions(
  conditions: SmartPlaylistConditionApi[],
  generateId: () => string,
): FilterCondition[] {
  return conditions.map((c) => ({
    id: generateId(),
    field: c.field,
    operator: c.operator,
    value: Array.isArray(c.value)
      ? (c.value as string[])
      : typeof c.value === "object"
        ? String(c.value)
        : c.value,
  }));
}

export function apiConditions(
  conditions: FilterCondition[],
): SmartPlaylistConditionApi[] {
  return conditions.map(({ field, operator, value }) => ({
    field,
    operator,
    value,
  }));
}
