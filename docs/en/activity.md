# Activity

[Français](../activity.md) · **English** · [← Back to the README](../../README.md)

The **Activity** tab shows what your agents have running and when they will wake up, in all your conversations. Those of the open conversation come first.

A conversation with a running command or a scheduled wake-up says so under its message field, next to the context, for example “1 command running · Wakes in 4 min”. When space is short, the command comes before the wake-up. Press it to open the tab. You also find it in the **Session** tab, and in the **…** menu of a tab group, under **Add Tab**. On the Canvas, it is a window linked to its conversation. On a small screen, it opens over the conversation.

## Commands

An agent can start a command and keep working: a development server, a build, long tests. It shows here after three seconds.

- **Unfold**: press the command to read the whole of it, with the last 200 lines of its live output. Addresses are links, handy to open a local server.
- **Stop**: ends the command, not the agent. The agent is told and can go on.
- As long as a command runs, the conversation stays open and says “Waiting for a command to end”. The agent goes on with the result. Stopping the agent also stops its commands.

## Wake-ups

An agent can schedule a wake-up to come back to a task by itself. Ask for it, for example: “Check the deployment every 10 minutes and fix what fails.”

At the given time, Studio opens the conversation again and the agent goes on with its instruction. A **Wake-up** line marks that start in the conversation, and a clock in the sidebar points out the conversations that have a wake-up. The tab shows the instruction, how often it comes, the next wake-up and how many times it has already happened. Press the instruction to read the whole of it.

- **Pause** and **Resume**: a paused wake-up stays so until you resume it, also after a restart.
- **Delete**: in the **…** menu of the wake-up.
- Stopping the agent during a wake-up pauses the wake-ups of that conversation. So does archiving the conversation or removing its project.

### Good to know

- Wake-ups happen as long as Studio runs on the PC, even with its window closed. One that was missed, with the PC off or asleep, happens once when Studio is back.
- Each wake-up is a full turn: the agent reads its conversation again and uses your subscription or your tokens. A long interval and a short conversation cost less.
- After a failure, such as a usage limit, the next wake-up waits two minutes at least, then longer each time, up to an hour. The tab shows the reason.
- A conversation that wakes often notifies you once an hour at most. It always notifies you of the first failure, and when its agent deletes its wake-ups.
- For a precise time, such as “every day at 9”, the engine counts in universal time (UTC). The hour therefore moves by one when daylight saving time starts or ends.
- The wake-ups of a sub-agent end with the turn of the main agent.
