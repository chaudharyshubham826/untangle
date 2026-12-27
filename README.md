# Untangle

Write down scattered thoughts; get back a few clear things to act on.

A personal app: a static page with no server and no dependencies. It needs:

- a **private GitHub repository** for `data.json`, set as `REPO` in `app.js`
- a **GitHub key** limited to that repository, with Contents: Read and write
- a **Claude API key**, used when you press Untangle

Keys stay in the browser they were entered in. This repository holds code only: never commit data or keys.

`index.html` is the page, `app.js` is everything it does.
