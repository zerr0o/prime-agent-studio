---
name: prime-studio
description: Reach the Prime Agent Studio application from Python - ask the user a question with choices, read and update the project Roadmap, search earlier conversations of the project, drive the browser of the conversation or the Windows desktop when the user turned them on. Use it when a decision belongs to the user, when the work follows the Roadmap, or when an earlier decision may help. Studio also gives sub-agents the model and thinking level that the user chose - never pass `model` or `thinking` to `rlm.spawn` unless the user named one for this task.
---

# Prime Agent Studio

The module is `prime_studio`, already imported. Its functions are async and take keyword arguments.

```python
print(await prime_studio.help())  # every function available to this session, with its arguments
print(await prime_studio.roadmap_read(target="overview"))
```

Only the main agent can question the user.
