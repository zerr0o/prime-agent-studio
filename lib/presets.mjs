import { validPolicy } from '../runtime/subagent-policy.mjs';

const level = (value) => validPolicy(value) && !Object.hasOwn(value, 'roles');
export function validPresets(value) {
  return Array.isArray(value) && value.length <= 4 && value.every((p) => p &&
    Object.keys(p).every((key) => ['name', 'main', 'level2', 'level3'].includes(key)) &&
    typeof p.name === 'string' && p.name === p.name.trim() && p.name.length > 0 && p.name.length <= 60 &&
    !/[\x00-\x1f\x7f]/.test(p.name) && level(p.main) && level(p.level2) && level(p.level3));
}
