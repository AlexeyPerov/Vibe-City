# Security

Vibe City is a static, client-side game with no backend and no accounts. The dev server's save
middleware is meant for local use only: don't expose `npm run dev` to a network.

If you find a security problem, for example in how save files are imported, please report it privately
through GitHub's [private vulnerability reporting](https://github.com/AlexeyPerov/Vibe-City/security/advisories/new)
rather than in a public issue.
