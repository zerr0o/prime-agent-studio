// Shared by the page, the server and the engine extension. A selection is 'all'
// or the list of visible skills ([] = none). undefined means "not chosen": all
// for a main agent, same as the parent for a subagent.
export const SKILLS_FLAG = 'studio-skills';
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export const validSkills = (value) =>
  value === 'all' ||
  (Array.isArray(value) &&
    value.length <= 200 &&
    new Set(value).size === value.length &&
    value.every((name) => typeof name === 'string' && NAME.test(name)));

const canonical = (value) => (Array.isArray(value) ? [...value].sort().join() : value || '');
export const sameSkills = (a, b) => Array.isArray(a) === Array.isArray(b) && canonical(a) === canonical(b);

export const encodeSkills = (value) => (value === 'all' ? 'all' : `only:${value.join()}`);
export function decodeSkills(flag) {
  if (typeof flag !== 'string') return undefined;
  const value = flag.startsWith('only:') ? flag.slice(5).split(',').filter(Boolean) : flag;
  return validSkills(value) ? value : undefined;
}

// Prompt cost of one skill entry: its XML block at the measured ~2.5 characters
// per token, rounded because the exact count depends on the model.
export const skillTokens = ({ name = '', description = '', path = '' }) =>
  Math.round((130 + name.length + description.length + path.length) / 25) * 10;
