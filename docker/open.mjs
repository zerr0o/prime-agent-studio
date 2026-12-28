// xdg-open: what a command finds here when it opens a page for its user, for example to connect to an account. The page
// appears in the browser of the conversation, where the user goes on. "localhost" is the same for both, so the command
// also gets the answer that it waits for there.
const [url] = process.argv.slice(2);
const [port, token] = (process.env.PRIME_STUDIO_TOOLS || '').split(':');
const refuse = (message) => {
  console.error(message);
  process.exit(1);
};
if (!/^https?:\/\//i.test(url)) refuse('The browser of Studio only opens web addresses. Serve a file on localhost to show it.');
if (!token) refuse('Only a command of a conversation can open the browser of Studio.');
const { error } = await fetch(`http://127.0.0.1:${port}`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ session: process.env.RLM_SESSION_ID, tool: 'browser_show', arguments: { url } }),
}).then(
  (answer) => answer.json(),
  ({ message }) => ({ error: message }),
);
if (error) refuse(error);
console.error('Opened in the browser next to the conversation, where the user can go on.');
