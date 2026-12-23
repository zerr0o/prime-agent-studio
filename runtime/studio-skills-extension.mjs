import { join } from 'node:path';
import { SKILLS_FLAG, decodeSkills, validSkills } from '../public/skill-selection.js';
import { skillPolicyFor } from './subagent-policy.mjs';

// Hides unselected skills from the model. They stay loaded, so /skill:name still
// works, and the engine's own skills are never hidden.
export const SKILLS_ENTRY = 'studio.skills';
const BLOCK = /  <skill>\n    <name>([^<]*)<\/name>\n[\s\S]*?    <location>([^<]*)<\/location>\n  <\/skill>\n/g;
const ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' };
const unescapeXml = (text) => text.replace(/&(?:lt|gt|quot|apos|amp);/g, (entity) => ENTITIES[entity]);

// Chosen once, before the first answer, then read from the session: a later
// change would rewrite the cached prompt.
export function resolveSkills(pi, ctx) {
  const branch = ctx.sessionManager.getBranch();
  const saved = branch.findLast((entry) => entry.type === 'custom' && entry.customType === SKILLS_ENTRY);
  if (saved) return validSkills(saved.data?.skills) ? saved.data.skills : 'all';
  if (branch.some((entry) => entry.type === 'message' && entry.message?.role === 'assistant')) return 'all';
  const skills = skillsAt(pi, ctx, ctx.sessionManager.getHeader()?.rlmDepth ?? 0);
  if (skills !== 'all') pi.appendEntry(SKILLS_ENTRY, { skills });
  return skills;
}
// Subagents inherit the launch flag of their main session.
const skillsAt = (pi, ctx, depth) =>
  (depth > 0 ? skillPolicyFor(ctx.cwd, depth) : undefined) ?? decodeSkills(pi.getFlag(SKILLS_FLAG)) ?? 'all';

export default function studioSkills(pi) {
  pi.registerFlag(SKILLS_FLAG, { type: 'string', description: 'Skills listed in the prompt: all, or only:a,b.' });
  const packageDir = process.env.PRIME_STUDIO_SESSION_PACKAGE;
  const builtinRoot = packageDir && join(packageDir, 'dist', 'skills').toLowerCase();
  pi.on('before_agent_start', (event, ctx) => {
    if (!builtinRoot) return undefined;
    const own = resolveSkills(pi, ctx);
    const children = skillsAt(pi, ctx, (ctx.sessionManager.getHeader()?.rlmDepth ?? 0) + 1);
    const hiddenFromChildren = [];
    let systemPrompt = event.systemPrompt.replace(BLOCK, (block, name, location) => {
      if (unescapeXml(location).toLowerCase().startsWith(builtinRoot)) return block;
      if (own !== 'all' && !own.includes(name)) return '';
      if (children !== 'all' && !children.includes(name)) hiddenFromChildren.push(name);
      return block;
    });
    if (hiddenFromChildren.length)
      systemPrompt +=
        '\n\nYour sub-agents do not see every skill listed above. ' +
        'When a delegated task needs one, give the path of its SKILL.md in the task prompt.';
    return systemPrompt === event.systemPrompt ? undefined : { systemPrompt };
  });
}
