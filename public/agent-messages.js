// Native agent envelopes are presentation data, never instructions for the Studio.
const clean = (value, limit = 240) => (typeof value === 'string' ? value.slice(0, limit) : '');
export function parseAgentEnvelope(text) {
  if (typeof text !== 'string') return null;
  const current = /^\[agent-message from (?:(child|sibling|parent):)?([^\]\r\n]+)\]\r?\n\r?\n([\s\S]*)$/.exec(
    text,
  );
  if (current)
    return {
      relationship: current[1] || '',
      name: clean(current[2]),
      sender: '',
      target: '',
      id: '',
      text: current[3],
    };
  const match =
    /^(?:\[from (child|sibling|parent)(?::([^\]\n]+))?\]\r?\n)?Agent-to-agent message received\.\r?\nSource: agent_message\r?\n(?:From: ([^\r\n]+)\r?\n)?To: ([^\r\n]+)\r?\nMessage id: (agentmsg_[^\r\n]+)\r?\n\r?\n([\s\S]*)$/.exec(
      text,
    );
  if (!match) return null;
  return {
    relationship: match[1] || '',
    name: clean(match[2] || match[3]?.split(', active ')[0]),
    sender: clean(match[3]),
    target: clean(match[4]),
    id: clean(match[5]),
    text: match[6],
  };
}
const textOf = (content) =>
  typeof content === 'string'
    ? content
    : content
        ?.filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('\n');
// The inbox of the Rust engine wraps the messages it delivers together, two at most.
const INBOX = /^<harness_notice kind="inbox"[^>\n]*>[^\n]*\n\n(\[agent-message from [\s\S]*?)\n?<\/harness_notice>\s*$/;
function inboxMessage(text) {
  const messages = INBOX.exec(text)?.[1].split(/\n\n(?=\[agent-message from )/).map(parseAgentEnvelope);
  // The notice also carries something else, such as the end of a command.
  if (!messages?.every(Boolean)) return null;
  if (messages.length === 1) return messages[0];
  return {
    ...messages[0],
    name: messages.map(({ name }) => name).join(', '),
    text: messages.map(({ name, text }) => `**${name}**\n\n${text}`).join('\n\n'),
  };
}
export function nativeAgentMessage(message) {
  if (message?.customType === 'inbox_notice') return inboxMessage(textOf(message.content));
  if (message?.customType !== 'agent_message') return null;
  const details = message.details;
  if (typeof details?.message === 'string' && typeof details?.id === 'string') {
    return {
      id: clean(details.id),
      text: details.message,
      name: clean(details.from?.sessionName || details.from?.sessionId || details.from?.activeSessionId),
      relationship: ['child', 'sibling', 'parent'].includes(details.fromRelationship)
        ? details.fromRelationship
        : '',
      sender: clean(details.from?.sessionId || details.from?.activeSessionId),
      target: clean(details.target?.sessionId || details.target?.activeSessionId),
    };
  }
  return parseAgentEnvelope(textOf(message.content));
}
/** What a wake-up asks the agent, and whether the message says nothing else. Null for any other one. */
export function wakeUpNotice({ customType, text }) {
  if (customType !== 'inbox_notice' && customType !== 'heartbeat_prompt') return null;
  // The engine delivers it alone, with another notice, or only announces it.
  const asked =
    /(?:^|\n)\[heartbeat: [^\n]+ run#\d+\]\n\n([\s\S]*?)(?=\n\n(?:\[(?:heartbeat: |agent-message )|<harness_notice )|\s*<\/harness_notice>\s*$|\s*$)/.exec(
      text,
    );
  if (asked) {
    const rest = text.replace(asked[0], '').replace(/^<harness_notice [^\n]*|<\/harness_notice>\s*$/g, '');
    return { instruction: asked[1], alone: !rest.trim() };
  }
  return /^<harness_notice kind="inbox"[^>\n]*>[^\n]*\bheartbeat\b/.test(text)
    ? { instruction: '', alone: false }
    : null;
}
/** What the engine queues for its agent only, as the end of a command. */
export const queuedNotice = (text) =>
  /^Inbox: \d+ new (?:messages? \([\w ,-]+\)|[\w-]+ messages)$/.test(text);
export function queuedAgentMessage(text) {
  const envelope = parseAgentEnvelope(text);
  if (envelope) return envelope;
  // Prime Agent's queue API returns previews, without sender metadata.
  if (typeof text === 'string' && text.startsWith('Agent message received: '))
    return { name: '', relationship: '', text: text.slice('Agent message received: '.length) };
  return null;
}
