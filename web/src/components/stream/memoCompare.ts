function equalValue(
  left: unknown,
  right: unknown,
  seen: WeakMap<object, WeakSet<object>>
): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== 'object' || left === null || typeof right !== 'object' || right === null) {
    return false;
  }
  if (left instanceof Date || right instanceof Date) {
    return left instanceof Date && right instanceof Date && left.getTime() === right.getTime();
  }

  const matched = seen.get(left);
  if (matched?.has(right)) return true;
  if (matched) matched.add(right);
  else seen.set(left, new WeakSet([right]));

  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!equalValue(left[index], right[index], seen)) return false;
    }
    return true;
  }

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord);
  const rightKeys = Object.keys(rightRecord);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.prototype.hasOwnProperty.call(rightRecord, key)) return false;
    if (!equalValue(leftRecord[key], rightRecord[key], seen)) return false;
  }
  return true;
}

export function structurallyEqual(left: unknown, right: unknown): boolean {
  return equalValue(left, right, new WeakMap());
}
