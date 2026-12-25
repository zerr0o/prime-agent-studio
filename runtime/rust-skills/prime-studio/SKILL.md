---
name: prime-studio
description: Reach the Prime Agent Studio application from Python - ask the user a question with choices, read and update the project Roadmap, search earlier conversations of the project. Use it when a decision belongs to the user, when the work follows the Roadmap, or when an earlier decision may help.
---

# Prime Agent Studio

The module is `prime_studio`. Its functions are async and take keyword arguments.

```python
print(await prime_studio.help())  # every function available to this session, with its arguments
print(await prime_studio.roadmap_read(target="overview"))
```

A sub-agent has to import it first: `import prime_studio`. Only the main agent can question the user.
